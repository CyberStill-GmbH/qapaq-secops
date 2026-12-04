# Logs del WAF del ALB hacia el SOC QAPAQ (docs/28-aws-waf-y-dns.md): mismo modelo de extracción saliente que
# aws-monitoring.tf, sin Lambda, Firehose ni roles de servicio nuevos.
#
#   WAFv2 (Web ACL ${name}-alb) → S3 aws-waf-logs-${name}-<cuenta> (entrega de logs «vended», archivos .log.gz
#     cada 5 min; Authorization y Cookie redactadas; SSE-S3; solo TLS; 90 días)
#   → notificación s3:ObjectCreated → cola SQS ${name}-waf-logs (SSE-SQS, DLQ tras 5 recepciones)
#   → poller aws-waf del nodo (wazuh/aws-events/receiver/waf-s3-poller.mjs): long polling, GetObject del .log.gz
#     con el rol del nodo, normaliza y filtra (solo lo bloqueado, contado, etiquetado o sospechoso)
#   → /var/ossec/logs/qapaq-collectors/aws/aws-waf.jsonl → reglas 102200-102229 (detections/aws-waf).
#
# Por qué S3 y no CloudWatch Logs: la entrega a S3 cuesta la mitad por GB (0,25 vs 0,50 USD/GB de logs
# «vended») y encaja con la cola SQS que el nodo ya consume; leer CloudWatch Logs exigiría un cursor sobre
# FilterLogEvents (eventos tardíos perdidos) o una suscripción con Lambda/Firehose (rol de servicio).
#
# Requiere enable_aws_events = true (el rol del nodo vive en aws-monitoring.tf). Costo estimado < 2 USD/mes con
# el tráfico del SOC (≈ 1-3 GB/mes de logs; SQS dentro de la capa gratuita).

variable "enable_waf_logs" {
  description = "Logs del WAF del ALB → S3 → SQS → poller aws-waf del nodo (requiere enable_aws_events)."
  type        = bool
  default     = false
}

variable "waf_logs_retention_days" {
  description = "Días que se conservan los .log.gz crudos del WAF en S3 (las alertas viven en Wazuh)."
  type        = number
  default     = 90
}

variable "enable_waf_ip_blocklist" {
  description = "Crea el IP set <name>-waf-blocklist y una regla de bloqueo (prioridad 0) en la Web ACL del ALB. Vacío no bloquea nada; solo lo llena una contención aprobada (docs/28)."
  type        = bool
  default     = false
}

locals {
  waf_logs        = var.enable_waf_logs && var.enable_aws_events
  waf_logs_bucket = "aws-waf-logs-${var.name}-${data.aws_caller_identity.current.account_id}" # el prefijo aws-waf-logs- es obligatorio
  waf_logs_queue  = "${var.name}-waf-logs"
  waf_logs_prefix = "AWSLogs/${data.aws_caller_identity.current.account_id}/WAFLogs/"
}

# --- Bucket de logs (SSE-S3: la entrega de logs del WAF a SSE-KMS exige política de clave adicional) -------

resource "aws_s3_bucket" "waf_logs" {
  count         = local.waf_logs ? 1 : 0
  bucket        = local.waf_logs_bucket
  force_destroy = false
}

resource "aws_s3_bucket_public_access_block" "waf_logs" {
  count                   = local.waf_logs ? 1 : 0
  bucket                  = aws_s3_bucket.waf_logs[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "waf_logs" {
  count  = local.waf_logs ? 1 : 0
  bucket = aws_s3_bucket.waf_logs[0].id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

# Logs operativos con campos sensibles redactados; SSE-S3 como el bucket de access logs del ALB.
# Revalidar el cifrado con CMK antes de esta fecha.
#trivy:ignore:AVD-AWS-0132:exp:2027-01-03
resource "aws_s3_bucket_server_side_encryption_configuration" "waf_logs" {
  count  = local.waf_logs ? 1 : 0
  bucket = aws_s3_bucket.waf_logs[0].id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "waf_logs" {
  count  = local.waf_logs ? 1 : 0
  bucket = aws_s3_bucket.waf_logs[0].id
  rule {
    id     = "expire"
    status = "Enabled"
    filter {}
    expiration {
      days = var.waf_logs_retention_days
    }
  }
}

# Política para la entrega de logs (delivery.logs.amazonaws.com) limitada a esta cuenta y a sus recursos de logs.
data "aws_iam_policy_document" "waf_logs_bucket" {
  count = local.waf_logs ? 1 : 0
  statement {
    sid       = "AWSLogDeliveryWrite"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.waf_logs[0].arn}/${local.waf_logs_prefix}*"]
    principals {
      type        = "Service"
      identifiers = ["delivery.logs.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:*"]
    }
  }
  statement {
    sid       = "AWSLogDeliveryAclCheck"
    actions   = ["s3:GetBucketAcl"]
    resources = [aws_s3_bucket.waf_logs[0].arn]
    principals {
      type        = "Service"
      identifiers = ["delivery.logs.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.waf_logs[0].arn, "${aws_s3_bucket.waf_logs[0].arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "waf_logs" {
  count      = local.waf_logs ? 1 : 0
  bucket     = aws_s3_bucket.waf_logs[0].id
  policy     = data.aws_iam_policy_document.waf_logs_bucket[0].json
  depends_on = [aws_s3_bucket_public_access_block.waf_logs]
}

# --- Logging de la Web ACL ----------------------------------------------------------------------------
# Se registra todo (también ALLOW): el sondeo de rutas sensibles (/.env, /.git…) y las inyecciones que las
# reglas gestionadas no cubren (no hay SQLiRuleSet) solo se ven en peticiones permitidas. El poller descarta
# lo permitido sin etiqueta ni patrón sospechoso antes de Wazuh.

resource "aws_wafv2_web_acl_logging_configuration" "soc" {
  count                   = local.waf_logs ? 1 : 0
  resource_arn            = aws_wafv2_web_acl.soc.arn
  log_destination_configs = [aws_s3_bucket.waf_logs[0].arn]

  redacted_fields {
    single_header {
      name = "authorization"
    }
  }
  redacted_fields {
    single_header {
      name = "cookie"
    }
  }

  depends_on = [aws_s3_bucket_policy.waf_logs]
}

# --- Cola SQS de notificaciones del bucket (SSE-SQS) y DLQ --------------------------------------------

resource "aws_sqs_queue" "waf_logs_dlq" {
  count                     = local.waf_logs ? 1 : 0
  name                      = "${local.waf_logs_queue}-dlq"
  sqs_managed_sse_enabled   = true
  message_retention_seconds = 1209600 # 14 días
}

resource "aws_sqs_queue" "waf_logs" {
  count                      = local.waf_logs ? 1 : 0
  name                       = local.waf_logs_queue
  sqs_managed_sse_enabled    = true
  message_retention_seconds  = 345600 # 4 días (los .log.gz siguen 90 días en S3)
  visibility_timeout_seconds = 120    # descarga + descompresión de un archivo de 5 min
  receive_wait_time_seconds  = 20
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.waf_logs_dlq[0].arn
    maxReceiveCount     = 5
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "waf_logs_dlq" {
  count     = local.waf_logs ? 1 : 0
  queue_url = aws_sqs_queue.waf_logs_dlq[0].id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.waf_logs[0].arn]
  })
}

data "aws_iam_policy_document" "waf_logs_queue" {
  count = local.waf_logs ? 1 : 0
  statement {
    sid       = "S3Notify"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.waf_logs[0].arn]
    principals {
      type        = "Service"
      identifiers = ["s3.amazonaws.com"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_s3_bucket.waf_logs[0].arn]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["sqs:*"]
    resources = [aws_sqs_queue.waf_logs[0].arn]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_sqs_queue_policy" "waf_logs" {
  count     = local.waf_logs ? 1 : 0
  queue_url = aws_sqs_queue.waf_logs[0].id
  policy    = data.aws_iam_policy_document.waf_logs_queue[0].json
}

data "aws_iam_policy_document" "waf_logs_dlq" {
  count = local.waf_logs ? 1 : 0
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["sqs:*"]
    resources = [aws_sqs_queue.waf_logs_dlq[0].arn]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_sqs_queue_policy" "waf_logs_dlq" {
  count     = local.waf_logs ? 1 : 0
  queue_url = aws_sqs_queue.waf_logs_dlq[0].id
  policy    = data.aws_iam_policy_document.waf_logs_dlq[0].json
}

# S3 valida la política de la cola al crear la notificación: depende de ella.
resource "aws_s3_bucket_notification" "waf_logs" {
  count  = local.waf_logs ? 1 : 0
  bucket = aws_s3_bucket.waf_logs[0].id
  queue {
    queue_arn     = aws_sqs_queue.waf_logs[0].arn
    events        = ["s3:ObjectCreated:*"]
    filter_prefix = local.waf_logs_prefix
  }
  depends_on = [aws_sqs_queue_policy.waf_logs]
}

# --- Rol del nodo: consumir la cola y leer SOLO los objetos de logs del WAF ------------------------------

data "aws_iam_policy_document" "node_waf_logs" {
  count = local.waf_logs ? 1 : 0
  statement {
    sid = "ConsumeWafLogsQueue"
    actions = [
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:ChangeMessageVisibility",
      "sqs:GetQueueAttributes",
    ]
    resources = [aws_sqs_queue.waf_logs[0].arn]
  }
  statement {
    sid       = "ReadWafLogObjects"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.waf_logs[0].arn}/${local.waf_logs_prefix}*"]
  }
}

resource "aws_iam_role_policy" "node_waf_logs" {
  count  = local.waf_logs ? 1 : 0
  name   = "waf-logs-s3-sqs"
  role   = aws_iam_role.node[0].id
  policy = data.aws_iam_policy_document.node_waf_logs[0].json
}

# --- IP set de contención (opcional, vacío por defecto) ---------------------------------------------------
# Lo llena solo el playbook de Ankay «qapaq.waf-ip-containment» tras aprobación humana (docs/28). Terraform
# ignora sus direcciones para no deshacer una contención vigente en el siguiente apply.

resource "aws_wafv2_ip_set" "blocklist" {
  count              = var.enable_waf_ip_blocklist ? 1 : 0
  name               = "${var.name}-waf-blocklist"
  description        = "QAPAQ SecOps: IPs contenidas tras aprobacion del Lider SOC (Ankay)"
  scope              = "REGIONAL"
  ip_address_version = "IPV4"
  addresses          = []

  lifecycle {
    ignore_changes = [addresses]
  }
}

output "waf_logs_bucket" {
  value = local.waf_logs ? aws_s3_bucket.waf_logs[0].id : null
}

output "waf_logs_dlq_url" {
  value = local.waf_logs ? aws_sqs_queue.waf_logs_dlq[0].url : null
}

# Contenido de infra/aws-poweruser/host/aws-waf.env (cola que consume el poller aws-waf del nodo).
output "aws_waf_receiver_env" {
  value = local.waf_logs ? "QAPAQ_AWS_WAF_SQS_QUEUE_URL=${aws_sqs_queue.waf_logs[0].url}\nQAPAQ_AWS_WAF_BUCKET=${aws_s3_bucket.waf_logs[0].id}" : null
}

output "waf_ip_blocklist_arn" {
  value = var.enable_waf_ip_blocklist ? aws_wafv2_ip_set.blocklist[0].arn : null
}
