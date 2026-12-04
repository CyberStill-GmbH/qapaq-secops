# Monitoreo de la propia cuenta AWS por el SOC QAPAQ: EventBridge → SQS → long polling desde el nodo.
#
#   CloudTrail (trail de organización, ya existente) → EventBridge (bus default)
#     · región principal (var.aws_region): reglas por categoría → cola SQS
#     · demás regiones habilitadas (modules/aws-events-sentinel): toda escritura/login → bus default de
#       la región principal (destino entre regiones con rol IAM events:PutEvents) → regla «forwarded» → cola
#   → cola SQS ${name}-aws-events (SSE-SQS, DLQ tras 5 recepciones, 4 días de retención, solo TLS;
#     política: events.amazonaws.com + aws:SourceArn de las reglas de la región principal)
#   → poller aws-events en el nodo (wazuh/aws-events/receiver/sqs-poller.mjs): long polling saliente
#     (WaitTimeSeconds=20) con el rol de instancia del nodo vía IMDSv2; sin dominio, certificado ni puerto público
#   → JSONL en logs del manager → Wazuh reglas 101600-101699 (wazuh/aws-events).
#
# Los eventos de servicios globales (IAM, Organizations, sign-in) se emiten en us-east-1: llegan por su
# centinela, que reenvía toda escritura a la región principal.
#
# EventBridge solo entrega eventos de escritura (las lecturas exigen el estado
# ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS y no se piden aquí). Costo: los eventos de servicios AWS en
# el bus default no cuestan; el reenvío entre regiones cuesta 1 USD/millón; SQS 0,40 USD/millón de
# solicitudes (el long polling continuo son ~130 000/mes, dentro de la capa gratuita de 1 millón).

locals {
  aws_events_queue         = "${var.name}-aws-events"
  aws_events_sentinel_rule = "${var.name}-aws-events-region-activity"
  aws_events_home_bus_arn  = "arn:aws:events:${var.aws_region}:${data.aws_caller_identity.current.account_id}:event-bus/default"
  aws_events_tags = {
    project     = "qapaq"
    environment = var.environment
    managed-by  = "terraform"
    stack       = "aws-poweruser"
  }
  aws_events_activity_types = [
    "AWS API Call via CloudTrail",
    "AWS Console Sign In via CloudTrail",
    "AWS Console Signin via CloudTrail",
  ]

  # Patrones por categoría (región principal). Todas las reglas apuntan a la misma cola.
  ct_api = ["AWS API Call via CloudTrail"]
  aws_events_patterns = {
    # Inicios de sesión de consola (éxito/fallo, MFA): IAM, root y federados.
    console-signin = {
      "detail-type" = ["AWS Console Sign In via CloudTrail", "AWS Console Signin via CloudTrail"]
    }
    # Cualquier llamada de escritura hecha por la cuenta root.
    root-activity = {
      "detail-type" = local.ct_api
      detail        = { userIdentity = { type = ["Root"] } }
    }
    # IAM, Identity Center, Organizations y Access Analyzer: toda escritura.
    identity = {
      "detail-type" = local.ct_api
      detail = {
        eventSource = [
          "iam.amazonaws.com", "sso.amazonaws.com", "sso-directory.amazonaws.com",
          "identitystore.amazonaws.com", "organizations.amazonaws.com", "access-analyzer.amazonaws.com",
        ]
      }
    }
    # Red (SG, NACL, rutas, gateways, flow logs) y EC2 sensible (lanzamientos, compartir snapshots/AMI).
    network-ec2 = {
      "detail-type" = local.ct_api
      detail = {
        eventSource = ["ec2.amazonaws.com"]
        eventName = [
          "AuthorizeSecurityGroupIngress", "AuthorizeSecurityGroupEgress", "RevokeSecurityGroupIngress",
          "RevokeSecurityGroupEgress", "CreateSecurityGroup", "DeleteSecurityGroup", "ModifySecurityGroupRules",
          "CreateNetworkAcl", "CreateNetworkAclEntry", "DeleteNetworkAcl", "DeleteNetworkAclEntry",
          "ReplaceNetworkAclEntry", "ReplaceNetworkAclAssociation",
          "CreateRoute", "DeleteRoute", "ReplaceRoute", "CreateRouteTable", "DeleteRouteTable",
          "AssociateRouteTable", "DisassociateRouteTable", "ReplaceRouteTableAssociation",
          "CreateInternetGateway", "AttachInternetGateway", "DetachInternetGateway", "DeleteInternetGateway",
          "CreateNatGateway", "DeleteNatGateway", "CreateVpcPeeringConnection", "AcceptVpcPeeringConnection",
          "CreateTransitGatewayVpcAttachment", "CreateVpnConnection", "CreateCustomerGateway",
          "CreateFlowLogs", "DeleteFlowLogs",
          "RunInstances", "ImportKeyPair", "CreateKeyPair", "ModifySnapshotAttribute", "ModifyImageAttribute",
        ]
      }
    }
    # S3: políticas, ACL, bloqueo de acceso público, cifrado, logging y replicación.
    s3-access = {
      "detail-type" = local.ct_api
      detail = {
        eventSource = ["s3.amazonaws.com"]
        eventName = [
          "PutBucketPolicy", "DeleteBucketPolicy", "PutBucketAcl", "PutBucketPublicAccessBlock",
          "DeleteBucketPublicAccessBlock", "PutAccountPublicAccessBlock", "DeleteAccountPublicAccessBlock",
          "PutBucketOwnershipControls", "DeleteBucketOwnershipControls", "PutBucketEncryption",
          "DeleteBucketEncryption", "PutBucketLogging", "PutBucketReplication", "DeleteBucketReplication",
          "PutBucketWebsite",
        ]
      }
    }
    # KMS: deshabilitar, borrar, cambiar política o rotación.
    kms = {
      "detail-type" = local.ct_api
      detail = {
        eventSource = ["kms.amazonaws.com"]
        eventName = [
          "DisableKey", "ScheduleKeyDeletion", "PutKeyPolicy", "DisableKeyRotation", "DeleteImportedKeyMaterial",
        ]
      }
    }
    # CloudTrail, GuardDuty, Security Hub y Config: toda escritura salvo la ingesta rutinaria de hallazgos.
    defense = {
      "detail-type" = local.ct_api
      detail = {
        eventSource = [
          "cloudtrail.amazonaws.com", "guardduty.amazonaws.com", "securityhub.amazonaws.com", "config.amazonaws.com",
        ]
        eventName = [{
          "anything-but" = [
            "BatchImportFindings", "BatchUpdateFindings", "BatchUpdateFindingsV2", "PutEvaluations",
            "PutAggregationAuthorization", "PutResourceConfig", "DeleteResourceConfig",
          ]
        }]
      }
    }
    # WAFv2 regional (Web ACL del ALB, IP sets, logging): toda escritura. Route 53 y el WAF de CloudFront
    # emiten en us-east-1 y ya llegan por el centinela (regla «forwarded»). Reglas: detections/aws/waf-dns-changes.
    waf = {
      "detail-type" = local.ct_api
      detail        = { eventSource = ["wafv2.amazonaws.com"] }
    }
    # Antimanipulación del propio pipeline (EventBridge, SQS; SNS por compatibilidad), sin publicaciones.
    # SendMessage/ReceiveMessage/DeleteMessage de SQS son eventos de datos: no llegan aquí.
    pipeline = {
      "detail-type" = local.ct_api
      detail = {
        eventSource = ["events.amazonaws.com", "sns.amazonaws.com", "sqs.amazonaws.com"]
        eventName   = [{ "anything-but" = ["Publish", "PublishBatch", "PutEvents"] }]
      }
    }
    # Hallazgos (se activan solos si se habilitan GuardDuty / Security Hub; hoy ambos apagados).
    guardduty-findings = {
      source        = ["aws.guardduty"]
      "detail-type" = ["GuardDuty Finding"]
    }
    securityhub-findings = {
      source        = ["aws.securityhub"]
      "detail-type" = ["Security Hub Findings - Imported"]
      detail = {
        findings = {
          Severity    = { Label = ["MEDIUM", "HIGH", "CRITICAL"] }
          RecordState = ["ACTIVE"]
          Workflow    = { Status = ["NEW", "NOTIFIED"] }
        }
      }
    }
  }

  # Reglas de la región principal: las categorías se limitan a eventos emitidos en ella (los eventos
  # reenviados por los centinelas también pasan por este bus) y «forwarded» toma todo lo reenviado.
  aws_events_home_rules = merge(
    { for k, v in local.aws_events_patterns : k => jsonencode(merge(v, { region = [var.aws_region] })) },
    {
      forwarded = jsonencode({
        source        = [{ prefix = "aws." }]
        "detail-type" = local.aws_events_activity_types
        region        = [{ "anything-but" = [var.aws_region] }]
      })
    },
  )
}

# --- Cola SQS (SSE-SQS: sin CMK) y DLQ ---------------------------------------------------------

resource "aws_sqs_queue" "aws_events_dlq" {
  count                     = var.enable_aws_events ? 1 : 0
  name                      = "${local.aws_events_queue}-dlq"
  sqs_managed_sse_enabled   = true
  message_retention_seconds = 1209600 # 14 días para revisar lo que no se pudo procesar
}

resource "aws_sqs_queue" "aws_events" {
  count                      = var.enable_aws_events ? 1 : 0
  name                       = local.aws_events_queue
  sqs_managed_sse_enabled    = true
  message_retention_seconds  = 345600 # 4 días: cubre caídas del nodo
  visibility_timeout_seconds = 60
  receive_wait_time_seconds  = 20
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.aws_events_dlq[0].arn
    maxReceiveCount     = 5
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "aws_events_dlq" {
  count     = var.enable_aws_events ? 1 : 0
  queue_url = aws_sqs_queue.aws_events_dlq[0].id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.aws_events[0].arn]
  })
}

resource "aws_cloudwatch_event_rule" "aws_events" {
  for_each      = var.enable_aws_events ? local.aws_events_home_rules : {}
  name          = "${var.name}-aws-${each.key}"
  description   = "QAPAQ SecOps: ${each.key} -> SQS ${local.aws_events_queue}"
  event_pattern = each.value
}

resource "aws_cloudwatch_event_target" "aws_events" {
  for_each  = aws_cloudwatch_event_rule.aws_events
  rule      = each.value.name
  target_id = "sqs"
  arn       = aws_sqs_queue.aws_events[0].arn
}

data "aws_iam_policy_document" "aws_events_queue" {
  count = var.enable_aws_events ? 1 : 0
  statement {
    sid       = "EventBridgeSend"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.aws_events[0].arn]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [for r in aws_cloudwatch_event_rule.aws_events : r.arn]
    }
  }
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["sqs:*"]
    resources = [aws_sqs_queue.aws_events[0].arn]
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

resource "aws_sqs_queue_policy" "aws_events" {
  count     = var.enable_aws_events ? 1 : 0
  queue_url = aws_sqs_queue.aws_events[0].id
  policy    = data.aws_iam_policy_document.aws_events_queue[0].json
}

data "aws_iam_policy_document" "aws_events_dlq" {
  count = var.enable_aws_events ? 1 : 0
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["sqs:*"]
    resources = [aws_sqs_queue.aws_events_dlq[0].arn]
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

resource "aws_sqs_queue_policy" "aws_events_dlq" {
  count     = var.enable_aws_events ? 1 : 0
  queue_url = aws_sqs_queue.aws_events_dlq[0].id
  policy    = data.aws_iam_policy_document.aws_events_dlq[0].json
}

# --- Rol del nodo: solo consumir la cola (el poller usa IMDSv2) -----------------------------------

data "aws_iam_policy_document" "node_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "node" {
  count                = var.enable_aws_events ? 1 : 0
  name                 = "${var.name}-node"
  description          = "Nodo SOC QAPAQ: consumo de la cola aws-events (long polling)"
  assume_role_policy   = data.aws_iam_policy_document.node_assume.json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "node_aws_events" {
  count = var.enable_aws_events ? 1 : 0
  statement {
    sid = "ConsumeAwsEventsQueue"
    actions = [
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:ChangeMessageVisibility",
      "sqs:GetQueueAttributes",
    ]
    resources = [aws_sqs_queue.aws_events[0].arn]
  }
}

resource "aws_iam_role_policy" "node_aws_events" {
  count  = var.enable_aws_events ? 1 : 0
  name   = "aws-events-sqs"
  role   = aws_iam_role.node[0].id
  policy = data.aws_iam_policy_document.node_aws_events[0].json
}

resource "aws_iam_instance_profile" "node" {
  count = var.enable_aws_events ? 1 : 0
  name  = "${var.name}-node"
  role  = aws_iam_role.node[0].name
}

# --- Reenvío entre regiones: rol que EventBridge asume para PutEvents en el bus principal ----------

data "aws_iam_policy_document" "aws_events_forward_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "aws_events_forward" {
  count              = var.enable_aws_events ? 1 : 0
  name               = "${var.name}-aws-events-forward"
  description        = "EventBridge: reenvio de los centinelas regionales al bus default de ${var.aws_region}"
  assume_role_policy = data.aws_iam_policy_document.aws_events_forward_assume.json
}

data "aws_iam_policy_document" "aws_events_forward" {
  statement {
    actions   = ["events:PutEvents"]
    resources = [local.aws_events_home_bus_arn]
  }
}

resource "aws_iam_role_policy" "aws_events_forward" {
  count  = var.enable_aws_events ? 1 : 0
  name   = "put-events-home-bus"
  role   = aws_iam_role.aws_events_forward[0].id
  policy = data.aws_iam_policy_document.aws_events_forward.json
}

# --- Centinelas en las demás regiones habilitadas (sin uso de QAPAQ, salvo servicios globales en us-east-1)

provider "aws" {
  alias  = "use1"
  region = "us-east-1"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_use1" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.use1 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "usw1"
  region = "us-west-1"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_usw1" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.usw1 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "usw2"
  region = "us-west-2"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_usw2" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.usw2 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "cac1"
  region = "ca-central-1"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_cac1" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.cac1 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "sae1"
  region = "sa-east-1"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_sae1" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.sae1 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "euc1"
  region = "eu-central-1"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_euc1" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.euc1 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "eun1"
  region = "eu-north-1"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_eun1" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.eun1 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "euw1"
  region = "eu-west-1"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_euw1" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.euw1 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "euw2"
  region = "eu-west-2"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_euw2" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.euw2 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "euw3"
  region = "eu-west-3"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_euw3" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.euw3 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "apne1"
  region = "ap-northeast-1"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_apne1" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.apne1 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "apne2"
  region = "ap-northeast-2"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_apne2" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.apne2 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "apne3"
  region = "ap-northeast-3"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_apne3" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.apne3 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "aps1"
  region = "ap-south-1"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_aps1" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.aps1 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "apse1"
  region = "ap-southeast-1"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_apse1" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.apse1 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

provider "aws" {
  alias  = "apse2"
  region = "ap-southeast-2"
  default_tags {
    tags = local.aws_events_tags
  }
}

module "aws_events_apse2" {
  count         = var.enable_aws_events ? 1 : 0
  source        = "./modules/aws-events-sentinel"
  providers     = { aws = aws.apse2 }
  rule_name     = local.aws_events_sentinel_rule
  event_bus_arn = local.aws_events_home_bus_arn
  role_arn      = aws_iam_role.aws_events_forward[0].arn
  depends_on    = [aws_iam_role_policy.aws_events_forward]
}

output "aws_events_queue_url" {
  value = var.enable_aws_events ? aws_sqs_queue.aws_events[0].url : null
}

output "aws_events_dlq_url" {
  value = var.enable_aws_events ? aws_sqs_queue.aws_events_dlq[0].url : null
}

# Contenido de infra/aws-poweruser/host/aws-events.env (cola que consume el poller del nodo).
output "aws_events_receiver_env" {
  value = var.enable_aws_events ? "QAPAQ_AWS_SQS_QUEUE_URL=${aws_sqs_queue.aws_events[0].url}" : null
}
