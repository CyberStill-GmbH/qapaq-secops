# Runbook · Vulnerabilidad expuesta

Alcance: Wazuh Vulnerability Detection (`wazuh-states-vulnerabilities-*`, dashboard «QAPAQ · Gestión de
vulnerabilidades») y la priorización KEV/EPSS (`qapaq-vulnprio`, 102150–102179,
[docs/20](../../20-monitoreo-de-plataforma-y-priorizacion.md)).

## Triage en 10 minutos

1. **¿Expuesta a Internet?** Agente declarado en `QAPAQ_EXPOSED_AGENTS` → P1 crítica, P2 alta. Si no está
   declarado, confirmar con el equipo dueño si el servicio se publica a Internet (y corregir la declaración).
2. **¿Explotable?** CVE en CISA KEV o EPSS ≥ 0,5 → sube un nivel de prioridad.
3. **¿Alcanzable?** Paquete instalado pero servicio no expuesto ni en uso → P3.
4. **¿Hay ataque en curso?** Revisar logs de la aplicación, del edge y del ALB sobre el host afectado en
   las últimas 24 h.

## Contención

- Mitigación temporal (regla de AWS WAF en el ALB, cierre del puerto o deshabilitar el módulo afectado) sobre la
  ruta o servicio afectado, con cambio aprobado.
- Si hay indicios de explotación: tratar como incidente de acceso inicial (T1190) y revisar logs de la app.

## Remediación y SLA objetivo de parcheo [propuesto, N8]

| Caso | Objetivo |
| --- | --- |
| Crítica expuesta y en KEV | 72 h (o mitigación en 24 h) |
| Crítica no expuesta / alta expuesta | 15 días |
| Alta no expuesta | 30 días |
| Media/baja | Ciclo normal de parches |

Infraestructura (Wazuh VD): priorizar por KEV/EPSS, `vulnerability.score.base`, número de agentes y paquetes del
kernel o servicios expuestos (sshd, nginx, docker). Panel «paquetes a parchar primero».

## Consultas

```text
rule.groups:qapaq_vulnprio
vulnerability.severity:(Critical or High)          (índice wazuh-states-vulnerabilities-*)
```
