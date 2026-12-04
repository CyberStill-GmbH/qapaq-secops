# Sophos Central y Cato → Wazuh QAPAQ

> **Nota (legado):** las menciones a Azure describen el perfil heredado de la base de código original, archivado en
> [`docs/archive/azure`](../../docs/archive/azure/README.md). QAPAQ SecOps opera solo en AWS ([02](../../docs/02-arquitectura.md)); lo técnico
> que sigue aquí vale como referencia del perfil heredado, no como runbook vigente.

Este módulo opcional incorpora dos fuentes de entrada directamente en el overlay Wazuh, según A15. Consume APIs de solo lectura y escribe JSONL por proveedor; Wazuh las incorpora mediante `<localfile log_format="json">`. Los eventos y archivos de ingesta quedan separados por fuente, mientras el manager y sus logs internos conservan sus rutas propias.

## Estado y límites

- Los conectores quedan apagados si `provider_ingestion` no los habilita. Habilitarlos requiere una referencia Key Vault por credencial, egress HTTPS explícito y una prueba con eventos sintéticos del tenant.
- El código no lee ni presenta valores secretos durante plan/build. `wazuh_secret_names` materializa `sophos-client-id`, `sophos-client-secret` y `cato-api-key` en `/etc/qapaq-secrets`; el instalador los lee localmente. No poner valores en tfvars, variables de entorno persistentes, GitHub Actions ni logs.
- El acceso de red de Key Vault del entorno actual negó la consulta del portal; por ello este cambio no afirma que existan esos secretos, que los permisos de Sophos/Cato estén concedidos ni que el runtime Azure esté operativo.
- No se instalan reglas de severidad automática basadas en datos de prueba. Acordar primero los campos/eventos reales de cada tenant y agregar fixtures anonimizados; los playbooks deben requerir aprobación QAPAQ Core.

## Sophos Central

Se integra el SIEM Integration API oficial mediante el cliente Sophos Central SIEM Integration fijado a `v2.1.0` (`4fd97bbc7ec54e507bca9eaf4245f136cc90097d`, Apache-2.0). El `siem.py` en ese tag declara internamente `VERSION="2.0.1"`; por eso el bundle registra el tag/commit y hashes individuales en vez de confiar en la versión interna. El setup habilita events y alerts, conserva cursor del upstream y empieza con el comportamiento oficial de backfill inicial de hasta 12 horas. Sophos limita la API a una ventana de 24 horas; un apagado prolongado puede perder eventos que salgan de esa ventana. El tenant ID y la región son configuración no secreta. El secreto de cliente se conserva como archivo restringido. La fuente oficial puede variar su contrato/versión: revisar `manifest.json` antes de promover.

## Cato Networks

El collector consulta `eventsFeed` con permiso Cato `Events`. La primera consulta sin marker crea la posición actual y puede no devolver registros; después continúa secuencialmente usando el marker opaco tal como lo entrega Cato. Para eventos, escribe un checkpoint de recuperación antes del JSONL y confirma el marker después de hacer `fsync` del lote. Si se reinicia tras un append completo pero antes de confirmar el marker, reconoce el hash y el offset del lote ya persistido y no lo vuelve a anexar. Si el append quedó parcial, trunca solo hasta el offset registrado y vuelve a consultar con el marker anterior. El API conserva la cola aproximadamente tres días; una interrupción mayor puede dejar eventos fuera de la ventana. Los errores GraphQL o de una cuenta no avanzan el marker. Esto protege la escritura local del collector; la aceptación end-to-end aún debe comprobar el comportamiento de offsets del logcollector Wazuh después de reiniciar el Manager. El endpoint está fijado a `https://api.catonetworks.com/api/v1/graphql2`.

## Configuración Terraform no secreta

Dentro de `siem_host`:

```hcl
provider_ingestion = {
  sophos_enabled     = "true"
  sophos_tenant_id   = "<tenant UUID>"
  sophos_data_region = "<region asignada por Sophos>"
  cato_enabled       = "true"
  cato_account_id    = "<account ID numérico>"
}

wazuh_secret_names = {
  # Referencias de nombres ya existentes en Key Vault; nunca sus valores.
  sophos-client-id     = "<nombre del secreto>"
  sophos-client-secret = "<nombre del secreto>"
  cato-api-key         = "<nombre del secreto>"
  # Mantener además wazuh-install-files.tar.b64 y office365-client-secret.
}
```

Los valores `provider_ingestion` son no secretos y quedan en bootstrap config; cualquier otro campo se rechaza. Cuando se habilita una fuente, Terraform amplía la allowlist HTTPS solo con sus destinos (`id.sophos.com`, API Sophos regional o `api.catonetworks.com`). Revisa siempre el plan por coste/cambios de red antes de aplicar.

## Instalación y comprobación

Los timers consultan cada 60 s con jitter; el Manager supervisa JSONL de cada proveedor y etiqueta cada evento como `integration.vendor=sophos|cato`. Los archivos de estado de cursor son locales al SIEM. La aceptación exige confirmar timers activos, último éxito de API sin exponer credenciales, ingestión de fixtures sintéticos en `wazuh-alerts-*`, campos normalizados consultables y recuperación sin pérdida ni doble append al reiniciar el collector durante un lote. También debe probarse por separado que el logcollector Wazuh reanuda su offset sin duplicar esos JSONL tras reiniciar el Manager. Un bundle CI exitoso solo acredita empaquetado: no acredita conectividad ni datos reales del tenant.

## Fuentes primarias

- Sophos: [Get events](https://developer.sophos.com/reference/siem-v1/events/get-events/), [Get alerts](https://developer.sophos.com/reference/siem-v1/alerts/get-alerts/), [API guide](https://developer.sophos.com/siem/), [schemas](https://developer.sophos.com/siem-api-schemas/), [official integration](https://github.com/sophos/Sophos-Central-SIEM-Integration).
- Cato: [GraphQL API reference](https://api.catonetworks.com/documentation/) (`eventsFeed`; permission `Events`; queue marker semantics).
- Wazuh: [JSON log labels](https://documentation.wazuh.com/current/user-manual/reference/ossec-conf/localfile.html) y [command monitoring](https://documentation.wazuh.com/current/user-manual/capabilities/command-monitoring/configuration.html).

## Sophos Central y Cato en el nodo AWS (Docker)

En el nodo PowerUser no se usan `configure.py` ni los units `qapaq-{sophos,cato}-ingest` (suponen Wazuh
en el host); `install-qapaq-collectors.sh` los reemplaza siguiendo el patrón de los demás collectors y
deshabilita esos timers heredados si existen.

| Proveedor | Secretos en `services.env`                                                                                                                                                                                                                                                                       | Config resultante                                                                                                                           | Timer                                                                                                                              | JSONL / reglas                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Sophos    | `SOPHOS_ID_CLIENT`, `SOPHOS_SECRET` (obligatorios); `SOPHOS_TENANT_ID` (GUID; solo lo exigen credenciales de partner/organización); `SOPHOS_DATA_REGION` (informativo: el host regional sale de `/whoami`)                                                                                       | `etc/sophos-alerts.ini` y `etc/sophos-events.ini` (0600) para el cliente oficial `sophos/upstream/siem.py`, `SOPHOS_SIEM_HOME=state/sophos` | `qapaq-collector-sophos` 5 min (alertas y luego eventos; dos ejecuciones porque con `endpoint=all` el cliente duplica las alertas) | `sophos.jsonl` con etiqueta `qapaq.vendor=sophos`; 101550–101569 |
| Cato      | `CATO_ACCESS_KEY`/`CATO_SECRET_KEY` (la API key; si ambas, gana `CATO_SECRET_KEY`), ID numérico de cuenta (`CATO_ACCOUNT_ID`, o una de las dos claves si es numérica), `CATO_REGION` (vacío/`us` → `api.catonetworks.com`; `us1`, `jp1`… → `api.<r>.catonetworks.com`; o la URL GraphQL oficial) | `etc/cato.json` (0600) para `cato/events_feed.py`                                                                                           | `qapaq-collector-cato` 60 s                                                                                                        | `cato.jsonl`; 101570–101599                                      |

- Se activan solos con sus secretos; `QAPAQ_ENABLE_SOPHOS=false` / `QAPAQ_ENABLE_CATO=false` los apagan. Si
  falta un dato obligatorio (p. ej. la cuenta Cato), el proveedor queda apagado con un mensaje y la
  instalación continúa.
- Histórico: Sophos guarda 24 h; en la primera instalación (sin cursor) se descargan ~23 h 50 min de
  alertas y eventos (`--since`). Cato `eventsFeed` empieza en la posición actual de la cola: no hay
  histórico previo a la primera consulta.
- Desde GitHub: secretos de repositorio `QAPAQ_SOPHOS_ID_CLIENT`, `QAPAQ_SOPHOS_SECRET`,
  `QAPAQ_SOPHOS_TENANT_ID`, `QAPAQ_SOPHOS_DATA_REGION`, `QAPAQ_CATO_REGION`, `QAPAQ_CATO_ACCESS_KEY`,
  `QAPAQ_CATO_SECRET_KEY` y `QAPAQ_CATO_ACCOUNT_ID`; el operativo `integrations` de
  `aws-poweruser-node-ops.yml` los sube por stdin y ejecuta este instalador desde el commit de `main`.
- Las reglas 101550–101574 son una base monitor-only por severidad (Sophos) y por tipo/acción (Cato,
  campos `event_type`, `event_sub_type`, `action` del fieldsMap); calibrarlas con datos reales del tenant.

## Collectors en el host (QAPAQ AWS, Docker)

> Bitdefender GravityZone, Snyk y Cloudflare quedaron fuera del alcance de QAPAQ (2026-12): sus
> collectors, reglas (101400–101549, 102000–102029) y timers se retiraron. El instalador solo
> deshabilita sus timers heredados y borra sus reglas antiguas del manager.

Collectors de solo lectura con la librería común `common/qapaq_collector.py` (secretos en archivos
0600, JSONL con `fsync`, checkpoint write-ahead como Cato, errores sin cuerpo de respuesta).
Se ejecutan en el host con timers systemd y escriben dentro del volumen de logs del manager
(`/var/ossec/logs/qapaq-collectors/*.jsonl`); Wazuh los lee con `<localfile log_format="json">`.

Instalación en el host (root):

```bash
sudo bash wazuh/provider-ingestion/install-qapaq-collectors.sh
```

Secretos: `/opt/qapaq/secrets/services.env` (`TENANT_ID`, `ID_APP` o `CLIENT_ID`, `ID_OBJETO`, `CLIENT_SECRET`,
`ALERT_EMAIL_TO`, `ALERT_EMAIL_FROM`, `ALERT_INTERVAL_MIN`) se separa en archivos 0600 de
`/opt/qapaq/secrets/collectors/`: `entra-tenant-id`, `entra-client-id`,
`entra-client-secret`, `entra-app-object-id`, `alert-email-to`, `alert-email-from`, `alert-interval-min`.
`ID_APP` es el client ID de la app O365 y prevalece sobre el alias `CLIENT_ID`; `ID_OBJETO` se conserva
como identificador del objeto de Entra, pero no interviene en OAuth client credentials. El instalador
valida con `wazuh-analysisd -t` (revierte si falla), persiste `ossec.conf` en el montaje del host y
reinicia solo el manager. Estado: `systemctl list-timers 'qapaq-*'`, `journalctl -u qapaq-collector-sharepoint-audit`.

Pruebas: `python -m unittest tests/test_qapaq_collectors.py` y, con un manager 4.14.8,
`bash tests/run-collector-logtest.sh <contenedor>` (casos sintéticos `tests/collector-cases.jsonl`).
