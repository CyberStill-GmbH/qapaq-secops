# Runbooks de triage e investigación QAPAQ

Parte de [17 · Ingeniería de detección](../../17-ingenieria-de-deteccion.md). Cada runbook sigue el mismo
esquema: **alcance** (reglas), **triage en 10 minutos**, **investigación**, **contención** (siempre por Ankay
 con aprobación del Líder SOC), **recuperación**, **cierre y evidencia** y **consultas** (KQL para
Discover sobre `wazuh-alerts-*`).

| Runbook | Casos de uso | Prioridad típica |
| --- | --- | --- |
| [Ataques de credenciales](credenciales.md) | M365 fuerza bruta/spray y cadena, BEC, Kerberos, consola AWS, SSH | P1–P2 |
| [Escalada de privilegios](escalada-de-privilegios.md) | Roles de Entra y tier 0, IAM/Identity Center, grupos de AD, sudo/grupos y persistencia Linux | P1–P2 |
| [Malware y EDR](malware-edr.md) | Sophos (malware, protección deshabilitada), Outlook → proceso | P1–P2 |
| [Vulnerabilidad expuesta](vulnerabilidad-expuesta.md) | Wazuh VD priorizado con KEV/EPSS y exposición | P1–P3 |
| [Inyecciones y escaneos en el WAF de AWS](oleada-waf-aws.md) | AWS WAF 102200–102226 (OWASP, rutas sensibles, escaneo nocturno, oleadas) y cambios WAF/Route 53 102240–102248 | P1–P3 |
| [CloudTrail y auditoría](cloudtrail-y-auditoria.md) | CloudTrail/GuardDuty/Config apagados, auditoría de M365 desactivada | P1 |
| [Exfiltración desde SharePoint](exfiltracion-sharepoint.md) | SharePoint/OneDrive: descarga masiva, borrado, uso compartido externo, política, etiquetas, postura | P1–P3 |
| [DLP de endpoints](dlp-endpoint.md) | RabbitDLP/Ferrispector: coincidencias de contenido, cuarentena SHA-256 exacta, USB (101110–101116) | P1–P3 |
| [Reglas estándar de Wazuh](reglas-estandar-wazuh.md) | Office 365 (MailItemsAccessed, envíos, descargas, admin), FIM, rootcheck, paquetes, SSH, SCA | P3–P4 |

Reglas comunes a todos:

- **Evidencia primero:** antes de contener, exportar la alerta QAPAQ (id, prioridad, razones) y los documentos
  Wazuh (`_id`, índice). La auditoría QAPAQ con cadena hash registra cada transición.
- **Sin datos personales en canales abiertos:** en Teams/correo solo referencias; el detalle vive en QAPAQ (N2).
- **Nada se suprime sin registro:** un falso positivo se documenta en el incidente y se convierte en afinamiento
  (lista CDB, ventana de mantenimiento en QAPAQ o PR de la regla).
- **Cierre:** clasificación VP/FP/benigno, causa raíz, acciones y lección para el backlog de detección.
