# AWS → Wazuh QAPAQ (EventBridge → SQS → long polling)

Monitoreo de la propia cuenta AWS desde el nodo PowerUser. El módulo AWS de Wazuh (que lee S3/CloudWatch
con credenciales amplias) no se usa. En su lugar, EventBridge deja los eventos en una cola SQS y el nodo
los **saca** con long polling saliente: no hace falta dominio público, certificado válido ni ruta en el edge.

```
CloudTrail (trail de organización, ya existente)
  → EventBridge, bus default (solo eventos de escritura)
      · región principal: reglas por categoría (limitadas a eventos de esa región)
      · otras 16 regiones (centinelas; us-east-1 incluye IAM/Organizations/sign-in): toda escritura/login
        → bus default de la región principal (rol IAM events:PutEvents) → regla «forwarded»
  → cola SQS <name>-aws-events (SSE-SQS, 4 días, DLQ tras 5 recepciones, solo TLS;
    política: events.amazonaws.com + aws:SourceArn de las reglas de la región principal)
  → poller aws-events (contenedor node, sin puertos; rol de instancia vía IMDSv2, hop limit 2)
  → /var/ossec/logs/qapaq-collectors/aws/aws-events.jsonl (<localfile log_format="json">)
  → reglas 101600–101699 → wazuh-alerts-* → dashboard «QAPAQ · AWS»
```

| Pieza                     | Dónde                                                                                                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Terraform                 | `infra/aws-poweruser/aws-monitoring.tf` (cola + DLQ, reglas, rol del nodo, rol de reenvío), `modules/aws-events-sentinel` (regla regional → bus principal) |
| Poller                    | `receiver/sqs-poller.mjs` + `receiver/aws-events-core.mjs` (normalización, JSONL, dedupe); pruebas `node --test wazuh/aws-events/receiver/*.test.mjs`      |
| Servicio                  | `infra/aws-poweruser/host/compose.qapaq.yaml` (`aws-events`), `host/aws-events.env` (`QAPAQ_AWS_SQS_QUEUE_URL`)                                            |
| Reglas y logtest          | `rules/qapaq_aws_rules.xml`, `tests/make-cases.mjs` → `aws-cases.jsonl`, `tests/run-aws-logtest.sh`                                                        |
| Instalación en el manager | `sudo bash wazuh/aws-events/install-aws-events.sh` (crea el directorio de salida, reglas, `<localfile>`, `wazuh-analysisd -t`, reinicia solo el manager)   |
| Dashboard                 | `wazuh/dashboard/saved-objects/build_aws_dashboard.py` → `qapaq-aws.ndjson`                                                                                |

## Poller

- `ReceiveMessage` con `WaitTimeSeconds=20` y `MaxNumberOfMessages=10`: latencia de segundos, ~130 000
  solicitudes/mes en reposo. Verifica `MD5OfBody`.
- Escribe el lote en el JSONL y **después** borra (`DeleteMessageBatch`). Si la escritura falla, devuelve los
  mensajes a la cola (`ChangeMessageVisibilityBatch`, 15 s); tras 5 recepciones SQS los pasa a la DLQ (14 días).
- Dedupe por `MessageId` y por id del evento EventBridge (un evento root + IAM coincide con dos reglas →
  dos mensajes); los duplicados se borran sin escribir.
- Credenciales: rol de instancia `<name>-node` por IMDSv2 (token PUT, renovación 5 min antes de expirar);
  firma SigV4 propia, sin dependencias npm. Solo `sqs:ReceiveMessage`, `DeleteMessage`,
  `ChangeMessageVisibility` y `GetQueueAttributes` sobre la cola.
- Salud: el healthcheck exige un ciclo de long polling completado en los últimos 2 minutos
  (`/tmp/aws-events.heartbeat`); errores con backoff exponencial hasta 60 s.
- Normaliza a campos planos `aws.*` (`event_name`, `event_source`, `user_type`, `principal`, `source_ip`,
  `console_login`, `mfa_used`, `open_to_world`, …) y deja `request_parameters` / `response_elements` como texto
  recortado: el decodificador JSON de Wazuh limita campos y la línea a 64 KB. `qapaq.sqs_message_id` y
  `qapaq.sqs_queue` identifican el origen.
- Sin secretos en archivos; nunca registra el contenido de los mensajes ni las credenciales.

## Reglas (101600–101699)

| Nivel | Regla                                                                                                                                                                                                                                                                                                                                                                |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13    | 101605 login de consola root · 101620 CloudTrail StopLogging/DeleteTrail · 101664/101673 hallazgo crítico                                                                                                                                                                                                                                                            |
| 12    | 101606 API de root · 101612 cómputo/VPC en región no habitual · 101615 manipulación del pipeline QAPAQ · 101622–101624 GuardDuty/Security Hub/Config deshabilitados · 101632 admin concedido · 101636 Organizations/SCP · 101657 KMS ScheduleKeyDeletion · 101663/101672 hallazgo alto                                                                               |
| 10    | 101608 fuerza bruta (5 fallos/5 min por IP) · 101611 actividad en región no habitual · 101621 CloudTrail modificado · 101625 Access Analyzer · 101631 IAM alto riesgo · 101634 permission sets · 101635 Organizations · 101641 SG abierto a Internet · 101644 flow logs borrados · 101645 snapshot/AMI compartido · 101651/101652 S3 público · 101656 KMS DisableKey |
| 8     | 101609 login IAM sin MFA · 101630 IAM · 101633 Identity Center · 101640 SG · 101642 NACL · 101643 rutas/gateways · 101650 S3 · 101655 KMS política · hallazgos medios                                                                                                                                                                                                |
| 3–6   | 101601/101602/101610 actividad, 101607 login fallido (5), 101613 servicio AWS en otra región (4), 101616 cambio del pipeline (6), 101646 EC2 RunInstances                                                                                                                                                                                                            |

`bash wazuh/aws-events/tests/run-aws-logtest.sh qapaq-wazuh.manager-1` → 53/53 casos.

## Despliegue PowerUser y push de alertas

`infra/aws-poweruser/scripts/deploy-host.sh` espera que Manager esté arriba, instala el localfile y
las reglas con `install-aws-events.sh`, valida/reinicia el Manager y recién después arranca el servicio
Compose `aws-events` (poller SQS). El instalador mantiene copia de `ossec.conf`, revierte config/reglas si falla la
validación o el reinicio y persiste el archivo host con reemplazo atómico. Si falla cualquier gate,
el despliegue se detiene antes del edge; la cola SQS retiene los eventos 4 días. El flujo no se ha
ejecutado aquí contra un host AWS.

El fast path `custom-qapaq` sigue separado del despliegue normal. Tras aprobar el canario y sincronizar
el HMAC, el operador debe ejecutar explícitamente `activate-wazuh-push.sh`; hace backup, valida con
`wazuh-analysisd -t` y `wazuh-integratord -t`, reinicia Manager y revierte si falla. No forma parte de
`deploy-host.sh`.

Filtro de salida: nivel mínimo 3 y grupos `qapaq_provider,office365`. Wazuh 4.14.8 comprueba nivel y
grupo como condiciones sucesivas (AND); los nombres dentro de `<group>` son alternativas (OR). Los
roots de reglas AWS QAPAQ ya heredan `qapaq_provider`; el root de reglas QAPAQ M365 lo incorpora. El grupo
`office365` añade las alertas base oficiales de M365 3–6, evitando reenviar reglas Wazuh ajenas a esos
providers. Contrato contrastado con el [manual de integración externo de Wazuh](https://documentation.wazuh.com/current/user-manual/manager/integration-with-external-apis.html)
y el [código del integrator fijado a v4.14.8](https://github.com/wazuh/wazuh/blob/v4.14.8/src/os_integrator/integrator.c#L187-L226).

### Gate de latencia y volumen

Objetivo propuesto, todavía no medido: p95 desde el `aws.time` del evento hasta la recepción durable
de su hint en la inbox QAPAQ ≤10 segundos bajo 10 mensajes/segundo sostenidos durante 10 minutos en un
entorno de canario autorizado, sin pérdidas en el conjunto sintético y con duplicados identificados.
Separar además el p95 de visibilidad en Indexer para distinguir entrega SQS + long polling, lectura JSONL,
decodificación y escritura de Wazuh. Ejecutar 53/53 reglas de `wazuh-logtest`, tests del poller,
tests estáticos de orden/config y después medir el canario con timestamps/IDs correlables antes de
activar `custom-qapaq`.

Riesgo de volumen: `office365` también incluye los eventos base de M365 de nivel 3–6; al habilitar
push puede elevar mucho la tasa y `integratord` lanza el script por alerta. El emisor es best-effort,
no reintenta, y la API aplica límites de entrada; ante picos, errores o duplicados, el pull de Indexer
continúa siendo la reconciliación obligatoria. No declarar p95 ni completitud a partir de tests
sintéticos o del hecho de arrancar los servicios.

## Logs del WAF (S3 → SQS → poller aws-waf)

Segundo consumidor con el mismo patrón: `receiver/waf-s3-poller.mjs` + `receiver/waf-logs-core.mjs` leen las
notificaciones S3 de la cola `<name>-waf-logs`, descargan los `.log.gz` del WAF del ALB y escriben
`qapaq-collectors/aws/aws-waf.jsonl` (el `<localfile>` lo instala `install-aws-events.sh`). Reglas 102200–102229 en
`detections/aws-waf`; casos con `node wazuh/aws-events/tests/make-waf-cases.mjs`. Diseño, costos y aprobaciones:
[docs/28](../../docs/28-aws-waf-y-dns.md).

## Límites

- Sin eventos de lectura (Get/List/Describe) ni eventos de datos (S3 GetObject…): exigirían el estado
  `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS` o un trail con selectores de datos (no se piden).
- Sin VPC Flow Logs, S3 access logs ni CloudWatch Logs: el rol del nodo solo consume la cola.
- Identity Center vive en la cuenta de administración: sus cambios no llegan a esta cuenta.
- GuardDuty y Security Hub están apagados: las reglas de hallazgos quedan listas pero sin datos (solo se
  envían a la cola los hallazgos de la región principal).
- us-east-1 se trata como región habitual (allí se emiten IAM/Organizations/sign-in), así que la regla 101611
  no marca actividad regional en us-east-1.
- Con hop limit 2, cualquier contenedor del nodo puede leer las credenciales del rol; por eso el rol solo
  tiene permisos de consumo sobre esta cola.
