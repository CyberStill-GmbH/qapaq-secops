# 28 · AWS WAF y Route 53: zonas, cobertura y detección de inyecciones y escaneos

> Estado (2026-12-04). Evaluación hecha **desde el código** (Terraform y workflows): las credenciales AWS de la
> estación del operador fallan con `SignatureDoesNotMatch`, así que nada de esto se contrastó contra la cuenta. Cada
> afirmación lleva su origen; lo que hay que confirmar en vivo está en [§5](#5-qué-confirmar-en-vivo).
> Leyenda: **verificado** · **sin verificar** · **por verificar** · **propuesto** ([README](README.md)).

El fork de referencia (B89) vigila inyecciones y escaneos con el WAF y los logs HTTP de **Cloudflare** (Logpush →
Wazuh, reglas OWASP 102000–102019, sondeo de rutas sensibles 101516/101517, oleadas 101513/101740 y contención
nocturna B15). QAPAQ no publica su SOC por Cloudflare sino por **AWS WAF delante del ALB**. Este documento evalúa qué
hay y describe el equivalente AWS implementado.

## 1. Zonas DNS (Route 53)

| Zona | Dónde | Registros de QAPAQ | Estado |
| --- | --- | --- | --- |
| `jappi.net.pe` (`Z05007552H8995NQT8Q7C`) | Cuenta 170817959217; NS en el registrador `.pe` ([dev.tfvars](../infra/aws-poweruser/environments/dev.tfvars), #287) | `app.jappi.net.pe` A alias → ALB; `agents.app.jappi.net.pe` A → EIP del nodo; CNAME de validación de ACM ([main.tf](../infra/aws-poweruser/main.tf), [public.tf](../infra/aws-poweruser/public.tf)) | **En uso** (sin verificar en vivo). La zona NO la crea Terraform: se pasa por `route53_zone_id` |
| `secops.qapaq.pe` | Creada por el workflow manual [aws-qapaq-dns-zone.yml](../.github/workflows/aws-qapaq-dns-zone.yml) (#253) para el stack serverless | Ninguno (en `infra/aws-serverless` dev `route53_zone_name = ""`) | **Por verificar**: si existe y si Optical IP publicó los NS |
| `soc.qapaq.pe` | DNS externo (Optical IP), modo `route53_zone_id = ""` (#286) | Publicados a mano | Reemplazado por `app.jappi.net.pe` (#287) |
| `qapaq.pe`, `api.qapaq.pe` | Stack legado [infra/aws](../infra/aws/README.md) | — | Histórico; no describe la cuenta actual |

**Query logging de Route 53: no se activa.** En zonas públicas los logs solo van a CloudWatch Logs de us-east-1
(0,50 USD/GB más una resource policy), registran la IP del **resolver** y no la del cliente, y la zona tiene un puñado
de registros: el valor de detección (enumeración de subdominios) es bajo frente al costo y al ruido. Lo que sí importa
—cambios en la zona, la delegación y DNSSEC— ya llega por CloudTrail ([§4.3](#43-cambios-del-perímetro-por-cloudtrail)).

## 2. Qué hay detrás del WAF

| Servicio | Web ACL | Reglas | Logging | Origen |
| --- | --- | --- | --- | --- |
| **ALB** `qapaq-soc-dev-alb` (consola del SOC, `app.jappi.net.pe`) | `qapaq-soc-dev-alb`, REGIONAL us-east-2 | `AWSManagedRulesAmazonIpReputationList` (1), `AWSManagedRulesKnownBadInputsRuleSet` (2), `AWSManagedRulesCommonRuleSet` (3, `SizeRestrictions_BODY` en COUNT por el dashboard), `rate-limit-per-ip` 2000/5 min → block (10); métricas y muestras activadas | **Ninguno** en el código (gap G0). Access logs del ALB a S3, 90 días, no ingeridos | [public.tf](../infra/aws-poweruser/public.tf) |
| CloudFront (stack serverless) | `<name>-edge`, CLOUDFRONT | Common, KnownBadInputs, IpReputation, 1000/5 min | Ninguno | [edge.tf](../infra/aws-serverless/edge.tf); `enable_waf = false` en dev y el stack **no está desplegado** (requiere IAM) |
| API Gateway HTTP API | — (las HTTP API no admiten WAF; se protegen detrás de CloudFront con cabecera de origen) | — | Access logs a CloudWatch | [api.tf](../infra/aws-serverless/api.tf) |
| Agentes Wazuh (`agents.app.jappi.net.pe`, TCP 1514/1515) | — (no es HTTP; va directo a la EIP) | SG abierto por decisión del dueño (2026-11-03) | — | [AGENTS.md](../infra/aws-poweruser/AGENTS.md) |

### Brechas

| ID | Brecha | Qué se hizo |
| --- | --- | --- |
| G0 | El WAF no registra peticiones: solo métricas y muestras de 3 h. Sin logs no hay detección de inyecciones ni escaneos | **Implementado** (`enable_waf_logs`, §4.1) |
| G1 | No hay `AWSManagedRulesSQLiRuleSet`: el Core rule set no cubre SQLi, así que una inyección SQL **pasa** el WAF | Se detecta en el log (102206); **propuesto** añadir el grupo (primero en COUNT): 200 WCU, ~1 USD/mes + 0,60 USD/millón de peticiones. Decisión del dueño |
| G2 | Sin Linux/Unix rule set ni Anonymous IP list | Propuesto; el patrón LFI/RCE del log cubre lo básico |
| G3 | Los cambios de WAFv2 regional no llegaban a la cola (ninguna categoría de EventBridge incluía `wafv2`) | **Implementado**: categoría `waf` en [aws-monitoring.tf](../infra/aws-poweruser/aws-monitoring.tf). Route 53 ya llegaba por el centinela de us-east-1 |
| G4 | No había forma de contener una IP en el WAF | **Implementado con compuerta**: IP set opcional + playbook de Ankay con aprobación (§4.4) |
| G5 | CloudFront/WAF del stack serverless sin logging | Pendiente hasta que ese stack se despliegue (los logs de un WAF CLOUDFRONT van a us-east-1) |

## 3. Equivalencias con la referencia (Cloudflare → AWS)

| Referencia (Cloudflare) | QAPAQ (AWS) |
| --- | --- |
| Logpush `http_requests` → receptor → Wazuh | Logs del WAF → S3 `aws-waf-logs-*` → SQS → poller `aws-waf` del nodo → Wazuh |
| OWASP 102000–102019 sobre el log HTTP | `aws-waf/attack-signals` 102200–102212: clase por etiqueta del WAF **o** por patrón (mismos patrones OWASP) |
| Sondeo de rutas sensibles 101516 / escaneo 101517 (15 en 2 min) | 102208 / 102221 (15 en 2 min) |
| IP insistente 101513 (20 en 5 min) · oleada 101740 (50 IPs en 10 min) | 102224 · 102226 |
| — | Campaña 102220 (5 en 10 min), límite de tasa 102225, nocturnas 102222/102223 |
| Auditoría (WAF/DNS cambiados) | `aws/waf-dns-changes` 102240–102248 (CloudTrail) |
| Contención nocturna automática (B15, regla 101517) | Playbook `qapaq.waf-ip-containment` disparado por 102222, **siempre con aprobación** y no desplegado |
| Escáneres autorizados `*-authorized-scanners` | `qapaq-authorized-scanners` (ya existía) → 102212 |

## 4. Implementación

### 4.1 Logs del WAF (Terraform, `enable_waf_logs`)

[waf-logging.tf](../infra/aws-poweruser/waf-logging.tf), apagado por defecto y dependiente de `enable_aws_events`:

```text
Web ACL qapaq-soc-dev-alb → S3 aws-waf-logs-qapaq-soc-dev-<cuenta> (Authorization y Cookie redactadas, SSE-S3,
  solo TLS, 90 días) → s3:ObjectCreated → SQS qapaq-soc-dev-waf-logs (SSE-SQS, DLQ tras 5 recepciones)
  → poller aws-waf (rol del nodo: sqs:Receive/Delete sobre esa cola y s3:GetObject solo en AWSLogs/<cuenta>/WAFLogs/)
  → /var/ossec/logs/qapaq-collectors/aws/aws-waf.jsonl → reglas 102200–102229
```

- **Por qué S3 + SQS y no CloudWatch Logs:** la entrega de logs a S3 cuesta la mitad por GB que a CloudWatch Logs
  (precios de logs «vended», por verificar en la calculadora) y reutiliza el patrón del monitoreo de cuenta (#285):
  extracción saliente desde el nodo, sin dominio público, sin Lambda ni Firehose y sin roles de servicio nuevos. Leer
  CloudWatch Logs exigiría un cursor sobre `FilterLogEvents` (pierde eventos tardíos) o una suscripción con rol.
- **Por qué no el módulo AWS de Wazuh:** necesita credenciales amplias en el manager; el repositorio ya lo descartó en
  [wazuh/aws-events](../wazuh/aws-events/README.md).
- Se registra todo (también ALLOW): el sondeo de rutas sensibles y la SQLi que no bloquea ninguna regla solo se ven en
  peticiones permitidas. El **poller** descarta lo permitido sin etiqueta, regla contada ni patrón antes de Wazuh
  (`QAPAQ_AWS_WAF_FORWARD=all` lo reenvía todo para depurar).
- Costo estimado: < 2 USD/mes con el tráfico de la consola (1–3 GB/mes de logs; SQS en la capa gratuita).
- PowerUser: no crea roles. Añade una política en línea al rol del nodo que ya crea `aws-monitoring.tf`
  (`iam:PutRolePolicy`, igual que hoy) y la configuración de logging (`wafv2:PutLoggingConfiguration`,
  `logs:CreateLogDelivery`). **Por verificar** que el rol de despliegue tenga ambos.
- Opcional `enable_waf_ip_blocklist`: IP set `qapaq-soc-dev-waf-blocklist` vacío y regla de bloqueo de prioridad 0
  (Terraform ignora las direcciones para no deshacer una contención vigente).

### 4.2 Poller y normalización

`wazuh/aws-events/receiver/waf-s3-poller.mjs` reutiliza la firma SigV4, las credenciales IMDSv2 y el cliente SQS del
poller de eventos (sin dependencias npm), descarga y descomprime cada `.log.gz` (topes de tamaño), escribe y **después**
borra el mensaje, y deduplica por mensaje y por objeto. `waf-logs-core.mjs` produce campos planos `awswaf.*`:
`action`, `outcome` (blocked/challenged/counted/allowed), `terminating_rule`, `managed_rule`, `labels`,
`attack_class` (rce, sqli, ssrf, lfi, xss, sensitive_path, scanner, rate_limit, ip_reputation, bad_input, size, other),
`class_origin` (waf/pattern), `client_ip`, `country`, `host`, `uri`, `args`, `user_agent`, `ja3`/`ja4` y la hora
del evento en Lima (`lima_time`, `night` en [20:00, 08:00)). No copia cabeceras ni cuerpos. Servicio `aws-waf` en
[compose.qapaq.yaml](../infra/aws-poweruser/host/compose.qapaq.yaml) (perfil `aws-waf`); `deploy-host.sh` lo arranca
solo si `host/aws-waf.env` trae la cola. El `<localfile>` lo instala `install-aws-events.sh`.

### 4.3 Reglas (detección como código)

| Caso de uso | Reglas | Qué detecta |
| --- | --- | --- |
| [aws-waf/attack-signals](../detections/aws-waf/attack-signals/metadata.yaml) | 102200–102212 | SQLi, XSS, LFI/traversal, RCE (Log4Shell, comandos), SSRF bloqueados (2); un ataque que pasó el WAF (5); herramienta de escaneo, ruta sensible, mala reputación, límite de tasa, otros bloqueos (2); escáner autorizado (2) |
| [aws-waf/scan-waves](../detections/aws-waf/scan-waves/metadata.yaml) | 102220–102226 | Campaña de una IP (8), escaneo de rutas (10), **escaneo nocturno (12, disparador de contención)**, campaña nocturna (10), IP insistente (10), límite de tasa (8), oleada distribuida (8) |
| [aws/waf-dns-changes](../detections/aws/waf-dns-changes/metadata.yaml) | 102240–102248 | WAF quitado o sin logging (12), cambios del WAF (8), Route 53: zona borrada, DNSSEC apagado, dominio movido (12), NS/DS (10), registros (7), otras escrituras (6); degradación para principales de confianza |

<a id="43-cambios-del-perímetro-por-cloudtrail"></a>Los cambios del perímetro llegan por el pipeline existente
(CloudTrail → EventBridge → SQS): WAFv2 regional por la nueva categoría `waf`; Route 53, Route 53 Domains y el WAF de
CloudFront se emiten en us-east-1 y ya llegaban por el centinela. Casos de prueba generados con el mismo código del
receptor (`node wazuh/aws-events/tests/make-waf-cases.mjs`). Las alertas aparecen en el panel **QAPAQ · AWS** del
dashboard sin cambios (filtro `rule.groups:aws and data.qapaq.vendor:aws`). Runbook:
[oleada-waf-aws](detection-engineering/runbooks/oleada-waf-aws.md).

### 4.4 Contención (autorizada con compuerta, no desplegada)

[qapaq-contencion-waf-ip-aprobada.json](../ankay/playbooks/qapaq-contencion-waf-ip-aprobada.json)
(`qapaq.waf-ip-containment`): valida una IP pública /32 y las exclusiones, lee el IP set (`GetIPSet`), pide aprobación
al Líder SOC (SoD) y solo con `qapaq_contencion_habilitada = true` hace `UpdateIPSet`; un `LockToken` caducado falla
cerrado sin reintento. A diferencia de la referencia, **nunca bloquea sin un humano**. Requisitos antes de activarlo:
decisión del dueño en [10](10-decisiones.md), `enable_waf_ip_blocklist = true`, una identidad AWS para Shuffle
limitada a `wafv2:GetIPSet`/`UpdateIPSet` sobre ese IP set (hoy no existe) y listas de exclusión completas. El retiro
al vencer (1–4 h) es manual por el runbook.

## 5. Qué confirmar en vivo

Con credenciales válidas del rol SOC (solo lectura):

```bash
aws wafv2 list-web-acls --scope REGIONAL --region us-east-2
aws wafv2 get-logging-configuration --resource-arn <arn de qapaq-soc-dev-alb> --region us-east-2   # se espera WAFNonexistentItemException
aws wafv2 list-resources-for-web-acl --web-acl-arn <arn> --resource-type APPLICATION_LOAD_BALANCER --region us-east-2
aws wafv2 list-web-acls --scope CLOUDFRONT --region us-east-1                                        # se espera vacío
aws route53 list-hosted-zones
aws route53 list-resource-record-sets --hosted-zone-id Z05007552H8995NQT8Q7C
aws events list-rules --name-prefix qapaq-soc-dev-aws- --region us-east-2
```

- Que la Web ACL del código es la que está asociada al ALB y que nadie activó logging por consola.
- Si `secops.qapaq.pe` existe y si su delegación está activa.
- Que el rol de despliegue puede `iam:PutRolePolicy` (ya lo usa `aws-monitoring.tf`), `wafv2:PutLoggingConfiguration`
  y `logs:CreateLogDelivery`.
- Con el primer `.log.gz` real: nombres de etiquetas y de reglas de los grupos gestionados (la clasificación usa
  patrones tolerantes a mayúsculas) y volumen diario para ajustar el filtro del poller.

## 6. Aprobaciones del dueño

| Cambio | Efecto | Estado |
| --- | --- | --- |
| `enable_waf_logs = true` y apply | Bucket, cola, logging de la Web ACL, política del rol del nodo y categoría `waf` (esta última aplica con `enable_aws_events`) | Pendiente; plan sin aplicar |
| Añadir `AWSManagedRulesSQLiRuleSet` (G1) | Cambia el comportamiento del WAF (empezar en COUNT) | Propuesto |
| `enable_waf_ip_blocklist = true` | Regla de bloqueo vacía en la Web ACL | Pendiente |
| Contención `qapaq.waf-ip-containment` | Decisión en docs/10 + identidad AWS limitada para Shuffle | Autorizado-con-compuerta, no desplegado |
