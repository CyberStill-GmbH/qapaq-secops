# Runbook · Vulnerabilidad expuesta

Alcance: Wazuh Vulnerability Detection (`wazuh-states-vulnerabilities-*`, dashboard «QAPAQ · Gestión de
vulnerabilidades»), su priorización KEV/EPSS (102160–102179) y recursos de AWS abiertos a Internet
(`rule.groups:qapaq_exposure`).

## Triage en 10 minutos

1. **¿Expuesta a Internet?** Equipo declarado en `exposure.agents` o recurso con regla `qapaq_exposure` → P1 crítica,
   P2 alta. Si no está declarado, confirmar con el dueño si el servicio se publica.
2. **¿Explotable?** CVE en CISA KEV o EPSS alto → sube un nivel de prioridad.
3. **¿En uso?** Paquete instalado sin servicio que lo exponga → P3.
4. **¿Hay ataque en curso?** Caza **H07**: tráfico con detección permitido por Cato (101573) o ataques al edge hacia
   el mismo equipo en las últimas 24 h.

## Contención

- Cerrar la exposición (grupo de seguridad, regla de firewall en Cato) con cambio aprobado.
- Si hay indicios de explotación: tratar como incidente de acceso inicial (T1190) y revisar logs del servicio.

## Remediación y SLA objetivo de parcheo [propuesto, N8]

| Caso | Objetivo |
| --- | --- |
| Crítica expuesta con explotación conocida (KEV) | 72 h (o cierre de la exposición en 24 h) |
| Crítica no expuesta / alta expuesta | 15 días |
| Alta no expuesta | 30 días |
| Media/baja | Ciclo normal de actualizaciones |

Priorizar por `vulnerability.score.base`, número de agentes y paquetes del kernel o servicios expuestos (sshd,
nginx, docker). Panel «paquetes a parchar primero».

## Consultas

```text
rule.groups:qapaq_exposure
vulnerability.severity:(Critical or High)          (índice wazuh-states-vulnerabilities-*)
```
