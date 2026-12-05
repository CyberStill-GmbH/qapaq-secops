# ankay/playbooks · Playbooks exportables de Ankay

Diseño, prerrequisitos y estado: [docs/detection-engineering/04](../../docs/detection-engineering/04-playbooks-ankay.md).

| Archivo                                    | Qué hace                                                                                             | Efectos       | Aprobación               |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------- | ------------------------ |
| `qapaq-triage-enriquecimiento.json`        | Valida y deduplica la alerta, lee la prioridad QAPAQ y el agente, deja nota y avisa por correo QAPAQ | Nota y correo | No (solo lectura)        |
| `qapaq-contencion-identidad-aprobada.json` | Revoca sesiones y deshabilita la cuenta de Entra                                                     | Alto          | Líder SOC + step-up, SoD |
| `qapaq-contencion-endpoint-aprobada.json`  | `firewall-drop` 600 s en el agente Linux                                                             | Medio         | Líder SOC, SoD           |
| `qapaq-contencion-waf-ip-aprobada.json`    | Añade la IP /32 de un escaneo (102222) al IP set de bloqueo del WAF de AWS                           | Medio         | Líder SOC, SoD           |

**Requieren aprobación de QAPAQ antes de importarlos.** La contención trae `qapaq_contencion_habilitada = false`
y una compuerta que exige aprobador distinto del solicitante; los webhooks se exportan detenidos y las
credenciales son referencias a autenticaciones del almacén cifrado, nunca valores. Prueba de contrato:

```bash
node --test ankay/playbooks/playbooks.test.mjs
```

## Importación en el nodo

`import_playbooks.py` los importa en la organización del administrador de Shuffle, que es la misma en la que
el puente SSO registra a los usuarios. Es idempotente y deja los webhooks detenidos. Importados en
`dev.security.qapaq.pe` el 2026-11-30, con la contención apagada (`qapaq_contencion_habilitada=false`).
