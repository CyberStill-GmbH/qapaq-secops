# Entorno dev en la cuenta QAPAQ 170817959217 (us-east-2, Ohio) · techo de costo: 150 USD/mes.
# Estimación (us-east-2, on-demand, sin impuestos) en README → "Perfil dev ≤ 150 USD".
# alert_email llega por TF_VAR_alert_email (variable de repositorio QAPAQ_AWS_ALERT_EMAIL),
# no se versiona aquí.
project     = "qapaq"
environment = "dev"
aws_region  = "us-east-2"

allowed_admin_cidrs = ["38.250.148.109/32", "38.250.148.107/32", "168.181.8.186/32"]

# URL pública: secops.qapaq.pe. qapaq.pe vive en DNS externo (opticalip); se delega la subzona
# secops.qapaq.pe a Route 53 de esta cuenta (workflow "AWS QAPAQ DNS Zone" la crea e imprime
# los 4 NS que el administrador DNS de qapaq.pe debe añadir). Terraform emite el certificado
# ACM y el alias apex A/AAAA hacia CloudFront. El apply necesita la delegación activa para
# validar el certificado. (qapaq.com no es de QAPAQ: está en venta en un marketplace.)
route53_zone_name = "secops.qapaq.pe"
domain_name       = "secops.qapaq.pe"
agent_cidrs       = []

# --- Techo de costo -----------------------------------------------------------
monthly_budget_usd           = 150
budget_stop_wazuh_at_limit   = true  # al 100 % real: stop (no terminate) del nodo Wazuh
activate_cost_allocation_tag = false # pasar a true ~24 h después del primer apply

# --- Red: sin NAT; 4 endpoints de interfaz en 1 subred (~29 USD) ---------------
az_count                        = 2
enable_interface_endpoints      = true
interface_endpoint_subnet_count = 1
interface_endpoint_services     = ["secretsmanager", "ssm", "states", "sqs"]
enable_flow_logs                = false

# --- Controles de cuenta con costo variable: apagados en dev -------------------
enable_guardduty    = false
enable_security_hub = false
enable_cloudtrail   = false # verificar con AWS QAPAQ OIDC Verify que la cuenta 170817959217 ya tenga trail
enable_waf          = false
enable_qapaqzito    = false

# --- Aurora Serverless v2: 0 ACU con pausa, tope 1 ACU --------------------------
aurora_min_capacity             = 0
aurora_max_capacity             = 1
aurora_seconds_until_auto_pause = 300
aurora_instance_count           = 1
deletion_protection             = false

# --- Nodo Wazuh: Graviton burstable con créditos standard (costo fijo) ----------
wazuh_instance_type           = "t4g.large"
wazuh_cpu_credits             = "standard"
wazuh_root_volume_gb          = 80
wazuh_snapshot_retention_days = 7

# --- Colas (docs/11) -------------------------------------------------------------
# Schedules apagados hasta desplegar el código real del worker: con el placeholder cada
# mensaje terminaría en la DLQ y despertaría Aurora. Intervalos pensados para dejar pausar
# Aurora entre disparos.
enable_queue_schedules = false
queue_schedules = {
  ingestion        = "rate(10 minutes)"
  outbox_reconcile = "rate(10 minutes)"
  directory_sync   = "rate(15 minutes)"
}
worker_max_concurrency = 2

audit_lock_mode    = "GOVERNANCE"
audit_lock_days    = 7
log_retention_days = 14

agent_target_mode       = "tag"
hybrid_activation_limit = 0

# Despliegue de código desde GitHub Actions. El proveedor OIDC debe existir ya en la cuenta (lo usa el rol SOC).
# Prefijo con IDs inmutables del token: owner 220633794, repo 1374673243.
github_repository           = "CyberStill-GmbH/qapaq-secops"
github_oidc_subject_prefix  = "repo:CyberStill-GmbH@220633794/qapaq-secops@1374673243"
create_github_oidc_provider = false
