# Runbook · Inyecciones, escaneos y oleadas en el WAF de AWS

Alcance: `aws-waf/attack-signals` (102200–102212), `aws-waf/scan-waves` (102220–102226) y `aws/waf-dns-changes`
(102240–102248). Diseño, fuentes y límites en [28 · AWS WAF y Route 53](../../28-aws-waf-y-dns.md). Adaptado del
runbook de oleadas de Cloudflare: aquí los datos son los logs de la Web ACL `qapaq-soc-dev-alb` (ALB de
`app.jappi.net.pe`), no Logpush.

## Triage en 10 minutos

1. **¿Qué disparó?**
   - 102222 = escaneo **nocturno** de rutas sensibles (15 en 2 min, hora del evento en Lima entre 20:00 y 08:00) → P2,
     propone contención (ver abajo). 102221 = el mismo escaneo de día.
   - 102220/102223 = campaña de una IP (5 ataques en 10 min; nocturna en 102223). 102224 = una IP insistente
     (20 bloqueos en 5 min). 102225 = el límite de tasa por IP (2000/5 min) la está bloqueando.
   - 102226 = oleada distribuida (50 IPs distintas en 10 min contra un host) → P2.
   - 102240/102244 = alguien quitó el WAF o su logging, borró la zona o apagó DNSSEC → **P1** (runbook
     [CloudTrail y auditoría](cloudtrail-y-auditoria.md) en paralelo).
2. **¿Qué buscan?** `data.awswaf.attack_class` (sqli, xss, lfi, rce, ssrf, sensitive_path, scanner),
   `data.awswaf.uri`, `data.awswaf.managed_rule` y `data.awswaf.labels`. Rutas de un CVE reciente o `/login` cambian
   la prioridad.
3. **¿Pasó algo?** 102206 (nivel 5) = un ataque **pasó** el WAF (permitido o solo contado). El Core rule set no trae
   SQLi: una inyección SQL permitida es esperable hasta añadir `AWSManagedRulesSQLiRuleSet` (docs/28, brecha G1).
   Correlacionar con errores 5xx del edge nginx (`rule.groups:qapaq_edge`) y logins exitosos en la misma ventana.
4. **¿Alguien tocó los controles?** 102240–102243 (WAF) o 102244–102248 (Route 53) en la misma ventana → P1.
5. **¿Es nuestro?** IPs de `qapaq-authorized-scanners` caen en 102212 y nunca agregan; IPs de
   `qapaq-admin-ips` y monitoreo sintético deben descartarse antes de contener.

## Contención (siempre con aprobación)

- **IP única (102222, 102221, 102220, 102223, 102224):** Ankay `qapaq.waf-ip-containment`
  ([playbook](../../../ankay/playbooks/qapaq-contencion-waf-ip-aprobada.json)) valida IP pública /32, exclusiones y
  regla, lee el IP set (`GetIPSet`), pide aprobación al Líder SOC (SoD) y solo entonces hace `UpdateIPSet`. Hoy está
  **autorizado-con-compuerta, no desplegado**: requiere `enable_waf_ip_blocklist = true`, la identidad AWS limitada y
  la decisión del dueño en [docs/10](../../10-decisiones.md). Mientras tanto, el bloqueo es un cambio manual aprobado
  en la consola de WAF (mismo IP set) registrado en el incidente.
- **Vigencia:** 1 h inicial, hasta 4 h. El retiro es manual (quitar la `/32` del IP set) y se registra en el incidente.
- **Oleada distribuida (102226) o límite de tasa (102225):** no se bloquean IPs una a una; cambio aprobado de la Web
  ACL (bajar el límite de tasa, regla geográfica o por ruta, pasar a `block` una regla en `count`).
- Nunca bloquear rangos de proveedores de QAPAQ, del monitoreo ni de los agentes Wazuh sin confirmarlo.

## Investigación y cierre

Top IPs, países (`data.awswaf.country`), user agents y JA3/JA4 (`data.awswaf.ja3`) de la ventana; repetir la consulta
por JA3 para ver la misma herramienta desde otras IPs. Los `.log.gz` crudos están 90 días en
`aws-waf-logs-qapaq-soc-dev-<cuenta>` (ruta en `data.qapaq.s3_object`). Cerrar con la medida aplicada, su
vencimiento y, si un ataque pasó el WAF, la regla gestionada que falta.

## Consultas

```text
rule.id:(102220 or 102221 or 102222 or 102223 or 102224 or 102225 or 102226)
rule.groups:aws_waf and data.awswaf.client_ip:"<ip>"
rule.id:102206 and data.awswaf.attack_class:sqli
rule.groups:(qapaq_aws_waf_change or qapaq_aws_dns_change)
```
