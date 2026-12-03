# Microsoft 365 → Wazuh como código

> **Nota (legado):** las menciones a Azure describen el perfil heredado de la base de código original, archivado en
> [`docs/archive/azure`](../../docs/archive/azure/README.md). QAPAQ SecOps opera solo en AWS ([02](../../docs/02-arquitectura.md)); lo técnico
> que sigue aquí vale como referencia del perfil heredado, no como runbook vigente.

Estado: reglas y script **verificados contra Wazuh 4.14.7 real** (`wazuh-logtest`, 48/48
casos; `apply-office365.sh` idempotente sobre el manager). Azure ahora incluye el script,
plantilla y reglas en el bundle de primer arranque; la validación de producción todavía
requiere ejecutar `wazuh-logtest` con 4.14.8 y confirmar lectura real del tenant autorizado
(ADR-024). En Azure, el secreto se entrega como archivo materializado desde Key Vault por
Managed Identity. Desde el corte a Azure el script solo acepta fuentes `file:`: el bundle no
lleva rutas hacia AWS y el bootstrap del SIEM rechaza cualquier llamada a ese proveedor. Los
workflows heredados de AWS (`initialize-wazuh.yml`, `configure-wazuh-office365.yml`) ya no
aplican M365 con este script.

Este directorio versiona lo que antes se configuraba a mano en el manager: el módulo
`office365`, las reglas locales que convierten actividad de Microsoft 365 en alertas con
valor de detección y la lista de cuentas de emergencia.

## Contenido

| Archivo                         | Qué es                                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `ossec-office365.xml.tmpl`      | Bloque `<office365>` con marcadores `QAPAQ:office365`. El secreto se lee de un archivo, nunca de `ossec.conf`.      |
| `rules/qapaq_office365_rules.xml` | Reglas locales 100502–100530 (rango reservado 100500–100549).                                                     |
| `lists/qapaq-break-glass.example` | Formato de la lista CDB de cuentas break-glass. En Azure se provisiona por ambiente desde Key Vault como secreto. |
| `apply-office365.sh`            | Aplica todo de forma idempotente: respalda, valida con `wazuh-analysisd -t`, restaura si falla y reinicia.        |
| `office365_state.py`            | Siembra el estado del módulo (último escaneo) para el backfill opcional de historia.                              |
| `tests/`                        | Casos sintéticos para `wazuh-logtest` y su runner.                                                                |

El bundle `.github/workflows/azure-siem-release-bundle.yml` incluye estos archivos fijados
por SHA-256 y `wazuh/azure-release/install.sh` ejecuta el modo `apply` durante el primer
arranque. El client secret y la lista break-glass se leen desde archivos locales creados por
el bootstrap con la identidad administrada de la VM. El modo `render` sigue disponible para
validar la plantilla sin tocar el manager.

## Por qué reglas locales

El ruleset oficial (`0755-office365_rules.xml`) registra casi toda la actividad con nivel 3
a 6 por tipo de registro. Sirve para buscar, pero no separa el compromiso de cuenta de la
operación normal. Las reglas locales elevan solo operaciones con valor de detección y les
asignan un grupo `qapaq_<táctica>`, que la correlación de QAPAQ
(`modules/detection/src/correlation.ts`) usa para reconocer la cadena "acceso → impacto"
sobre el mismo usuario.

| ID     | Nivel | Detección                                                         | MITRE                | Grupo QAPAQ                  |
| ------ | ----- | ----------------------------------------------------------------- | -------------------- | -------------------------- |
| 100502 | 3     | Login fallido (marca, base de frecuencia)                         | —                    | `qapaq_credential_access`    |
| 100506 | 3     | Login exitoso (marca)                                             | —                    | `qapaq_initial_access`       |
| 100503 | 10    | Fuerza bruta: 10 fallos del mismo usuario en 5 min                | T1110.001            | `qapaq_credential_access`    |
| 100504 | 12    | Password spray: 15 usuarios distintos desde la misma IP en 10 min | T1110.003            | `qapaq_credential_access`    |
| 100505 | 13    | Login exitoso tras fuerza bruta sobre la misma cuenta             | T1110, T1078.004     | `qapaq_initial_access`       |
| 100510 | 12    | Regla de bandeja que reenvía, redirige, borra u oculta correo     | T1564.008, T1114.003 | `qapaq_persistence`          |
| 100511 | 8     | `UpdateInboxRules` desde cliente                                  | T1564.008            | `qapaq_persistence`          |
| 100512 | 12    | Reenvío SMTP de buzón                                             | T1114.003            | `qapaq_persistence`          |
| 100513 | 10    | Permiso SendAs                                                    | T1098.002            | `qapaq_persistence`          |
| 100514 | 11    | Regla de transporte nueva o modificada                            | T1114.003            | `qapaq_exfiltration`         |
| 100515 | 7     | Enlace anónimo en SharePoint/OneDrive                             | T1567                | `qapaq_exfiltration`         |
| 100520 | 13    | Alta en rol privilegiado de Entra                                 | T1098.003            | `qapaq_privilege_escalation` |
| 100521 | 9     | Alta en cualquier otro rol                                        | T1098.003            | `qapaq_privilege_escalation` |
| 100522 | 10    | Consentimiento OAuth o permisos a una aplicación                  | T1528                | `qapaq_persistence`          |
| 100523 | 10    | Credenciales nuevas en una app o service principal                | T1098.001            | `qapaq_persistence`          |
| 100524 | 14    | Cambio de dominio o federación                                    | T1484.002            | `qapaq_defense_evasion`      |
| 100525 | 10    | Cambio de políticas de Entra (incluye Conditional Access)         | T1556.009            | `qapaq_defense_evasion`      |
| 100526 | 8     | Cambio de métodos MFA                                             | T1556.006            | `qapaq_persistence`          |
| 100527 | 14    | Auditoría unificada desactivada                                   | T1562.008            | `qapaq_defense_evasion`      |
| 100528 | 12    | Auditoría de buzón desactivada o eximida                          | T1562.008            | `qapaq_defense_evasion`      |
| 100529 | 12    | Exportación de eDiscovery                                         | T1114                | `qapaq_exfiltration`         |
| 100530 | 14    | Cualquier login de una cuenta break-glass (lista CDB)             | T1078.004            | `qapaq_initial_access`       |

Hallazgo de la prueba real que fija un diseño: a igual nivel, Wazuh desciende por la regla
oficial que se cargó primero. Por eso las marcas de login (nivel 3) cuelgan también de 91545
y 91540. Subirles el nivel habría convertido cada login en una alerta de severidad media.

Pendiente de evidencia del proveedor (investigación C-4 con Microsoft Learn): 100520,
100521, 100523, 100525 y 100529 llevan el grupo `qapaq_pending_provider_evidence`.
Microsoft documenta esas actividades como etiquetas de la consola de Entra (por ejemplo,
`Update Conditional Access policy` o las variantes PIM `Add eligible member to role in PIM
completed (permanent)`), no como el `Operation` exacto del registro de la Management
Activity API. Las regex aceptan ambas formas sin distinguir mayúsculas; se declaran
funcionales solo con un registro real redactado como fixture. Los casos 44–48 de
`tests/logtest-cases.jsonl` cubren las variantes: 48/48 en logtest 4.14.7 (2026-10-12).

## Requisitos en Microsoft 365

- App de Entra dedicada (distinta del login de QAPAQ) con **Application permission
  `ActivityFeed.Read`** en Office 365 Management APIs y consentimiento de administrador.
  `ActivityFeed.ReadDlp` solo si se activa DLP.
- Unified Audit Log habilitado y auditoría de buzones activa.
- Salida HTTPS del manager a `login.microsoftonline.com` y `manage.office.com`.

## Aplicar

1. Cargar el client secret con un canal administrativo aprobado en Azure Key Vault. Si se usa
   la lista break-glass, cargar sus UPN como otro secreto de Key Vault. La Managed Identity
   SIEM recibe lectura solo en los nombres de secreto asignados a `wazuh_secret_names`.
2. Configurar `siem_host.office365` con tenant ID, client ID, tipo de API y DLP; guardar solo
   nombres de secretos en `wazuh_secret_names`, incluyendo `office365-client-secret`.
3. Generar un plan Terraform remoto y revisar cambios/costos antes de aplicar. El primer
   arranque materializa secretos localmente y aplica plantilla/reglas con respaldo y rollback.
4. Tras el despliegue, confirmar que `wazuh-modulesd:office365` inició y validar ingesta real
   mediante un evento de prueba del tenant autorizado. El build/plan no demuestra ingestión.

Uso manual en un manager:

```bash
QAPAQ_O365_TENANT_ID=<guid> QAPAQ_O365_CLIENT_ID=<guid> \
QAPAQ_O365_SECRET_SOURCE=file:/etc/qapaq-secrets/office365-client-secret \
QAPAQ_BREAK_GLASS_SOURCE=file:/etc/qapaq-secrets/break-glass-identities \
sudo -E bash apply-office365.sh
```

La lista CDB distingue mayúsculas: las claves deben coincidir con el `UserId` que registra
Microsoft.

## Probar las reglas contra Wazuh real

```bash
docker run -d --rm --name qapaq-wazuh wazuh/wazuh-manager:4.14.7
# Una vez iniciado: aplicar con la lista de ejemplo y un secreto sintético
docker cp wazuh/office365 qapaq-wazuh:/tmp/qapaq-office365
docker exec qapaq-wazuh sh -c 'ln -sf /var/ossec/framework/python/bin/python3 /usr/local/bin/python3; printf secreto-sintetico > /tmp/o365-secret'
docker exec -e QAPAQ_O365_TENANT_ID=00000000-0000-4000-8000-000000000001 \
  -e QAPAQ_O365_CLIENT_ID=00000000-0000-4000-8000-000000000002 \
  -e QAPAQ_O365_SECRET_SOURCE=file:/tmp/o365-secret \
  -e QAPAQ_BREAK_GLASS_SOURCE=file:/tmp/qapaq-office365/lists/qapaq-break-glass.example \
  qapaq-wazuh bash /tmp/qapaq-office365/apply-office365.sh
bash wazuh/office365/tests/run-logtest.sh qapaq-wazuh
```

`tests/architecture/wazuh-office365-rules.spec.ts` verifica sin Wazuh el rango de IDs, MITRE,
los grupos reconocidos por la correlación, los padres de cada regla y que los casos sean
sintéticos.

## QAPAQ AWS (Docker) y permisos verificados

`apply-office365-docker.sh` aplica este directorio dentro del contenedor `qapaq-wazuh.manager-1`
con `TENANT_ID`/`CLIENT_ID`/`CLIENT_SECRET` (archivos `/opt/qapaq/secrets/collectors/entra-*`) y
persiste `ossec.conf` en el montaje del host. `check_entra_app.py` informa los roles del token
(sin secretos). Estado 2026-11-04 de la app "Soc Interno": `manage.office.com` emite token **sin
roles** y `subscriptions/list` responde 401 `AF10001` → falta **ActivityFeed.Read** (Office 365
Management APIs, aplicación, consentimiento de administrador). Graph tiene
`SecurityEvents.Read.All` (API heredada `/security/alerts`), pero el módulo `ms-graph`
(`security/alerts_v2`, `security/incidents`) necesita `SecurityAlert.Read.All` y
`SecurityIncident.Read.All`, que faltan.

## Historia (backfill) y continuidad

La plantilla usa `only_future_events=no` y `curl_max_size=10M`. El módulo `office365` de Wazuh
guarda, por tenant y suscripción, el último escaneo en
`/var/ossec/var/wodles/office365-<tenant>-<suscripción>` (8 bytes, `time_t`). Con `no`, tras un
reinicio continúa desde ese punto; pero **sin archivo de estado arranca "desde ahora"**, así que
borrar el estado no trae historia. Para traerla, `apply-office365.sh` acepta
`QAPAQ_O365_BACKFILL_SINCE=<epoch>` y escribe ese instante como último escaneo justo antes del
reinicio (`office365_state.py`, con respaldo y restauración si el reinicio falla).

`apply-office365-docker.sh` lo expone como `QAPAQ_O365_BACKFILL=1`: siembra desde hace 7 días
menos 2 h y deja la marca `/opt/qapaq/state/office365-backfill-<tenant>.done`, de modo que las
siguientes ejecuciones no repiten el backfill ni duplican alertas. `QAPAQ_O365_BACKFILL=force`
lo repite a propósito. La operación `integrations` de `aws-poweruser-node-ops.yml` lo activa.

Límites: la Management Activity API solo retiene el contenido **unos 7 días**; lo anterior no se
puede recuperar por esta vía (usar la búsqueda del Unified Audit Log en Purview). Además solo
devuelve contenido de suscripciones que ya estaban activas en ese período. `/var/ossec/var/wodles`
no es un volumen persistente en wazuh-docker: si se recrea el contenedor, el módulo vuelve a
arrancar "desde ahora" y la marca del host impide un segundo backfill (usar `force` si hace falta).
Verificar tras aplicar con `grep office365 /var/ossec/logs/ossec.log` en el manager.
