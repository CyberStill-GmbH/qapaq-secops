# Colas de trabajo (docs/11-cache-y-colas.md, "Mapa de colas y tareas"):
# - SQS estándar, UNA COLA POR TAREA, cada una con su DLQ (maxReceiveCount = 5) y redrive
#   permitido solo desde su cola de origen. Cifrado SSE-SQS (sin costo KMS) y TLS obligatorio.
# - Mensajes solo con referencias (outboxId, sourceId, ventana); nunca raw, PII ni secretos.
# - EventBridge Scheduler ENCOLA (no invoca la Lambda): cada disparo es un mensaje y hereda
#   reintentos, DLQ y visibilidad. La ventana flexible actúa como jitter.
# - Un único Lambda worker consume todas las colas con ReportBatchItemFailures; el mensaje
#   lleva "task" y el atributo QueueName. SQS es at-least-once: el lease con fencing y el
#   outbox en Aurora siguen siendo la autoridad de idempotencia.
# - Ankay NO usa SQS: va por Step Functions Standard (respond.tf).
# - Ingesta cloud-native: GuardDuty / Security Hub (bus default) y qapaq.wazuh (bus propio)
#   → EventBridge → cola "ingest".

resource "aws_cloudwatch_event_bus" "security" {
  name = "${local.name}-security"
}

locals {
  # schedule = null → solo productores de aplicación (API) o EventBridge.
  # max_concurrency: mínimo 2 en un event source mapping; donde docs/11 pide "1 por fuente"
  # se usa 2 y el lease con fencing en Aurora serializa.
  work_queues = {
    ingest = {
      purpose         = "Ingesta push y cloud-native (EventBridge, endpoint ingest/wazuh)"
      max_concurrency = var.worker_max_concurrency
      batch_size      = 10
      age_alarm_s     = 900
      schedule        = null
    }
    ingestion = {
      purpose         = "Pull por fuente; clave ingest:{source}:{ventana}, lease con fencing"
      max_concurrency = 2
      batch_size      = 1
      age_alarm_s     = 1800
      schedule = {
        expression = var.queue_schedules.ingestion
        window_min = 2
        input      = { task = "ingestion-poll" }
      }
    }
    notifications = {
      purpose         = "Teams/push/correo tras el commit del outbox; dedupe por idempotencyKey"
      max_concurrency = var.worker_max_concurrency
      batch_size      = 10
      age_alarm_s     = 900
      schedule = {
        # Reconciliador: reencola del outbox lo pendiente > 30 s.
        expression = var.queue_schedules.outbox_reconcile
        window_min = 0
        input      = { task = "outbox-reconcile" }
      }
    }
    directory-sync = {
      purpose         = "Sync del grupo SOC por Graph; invalida padrón y dispara revocaciones"
      max_concurrency = 2
      batch_size      = 1
      age_alarm_s     = 3600
      schedule = {
        expression = var.queue_schedules.directory_sync
        window_min = 2
        input      = { task = "directory-sync" }
      }
    }
    history-restore = {
      purpose         = "Restauración warm/cold aprobada; clave = hash de índices"
      max_concurrency = 2
      batch_size      = 1
      age_alarm_s     = 3600
      schedule        = null
    }
  }

  scheduled_queues = { for k, q in local.work_queues : k => q if q.schedule != null }

  # SQS solo admite en los valores de etiqueta letras, dígitos, espacios y _ . : / = + - @.
  sqs_purpose_tag = { for k, q in local.work_queues : k => trimspace(replace(q.purpose, "/[^\\p{L}\\p{N}\\s_.:/=+@-]/", " ")) }
}

resource "aws_sqs_queue" "dlq" {
  for_each = local.work_queues

  name                      = "${local.name}-${each.key}-dlq"
  sqs_managed_sse_enabled   = true
  message_retention_seconds = 1209600
  tags                      = { Purpose = "DLQ: ${local.sqs_purpose_tag[each.key]}" }
}

resource "aws_sqs_queue" "work" {
  for_each = local.work_queues

  name                       = "${local.name}-${each.key}"
  sqs_managed_sse_enabled    = true
  message_retention_seconds  = 1209600
  visibility_timeout_seconds = local.lambda_timeout.worker * 6
  receive_wait_time_seconds  = 20

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq[each.key].arn
    maxReceiveCount     = 5
  })

  tags = { Purpose = local.sqs_purpose_tag[each.key] }
}

resource "aws_sqs_queue_redrive_allow_policy" "dlq" {
  for_each = local.work_queues

  queue_url = aws_sqs_queue.dlq[each.key].id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.work[each.key].arn]
  })
}

# ---------------------------------------------------------------------------
# Reglas EventBridge → cola ingest
# ---------------------------------------------------------------------------
locals {
  ingest_rules = {
    guardduty = {
      bus     = "default"
      pattern = { source = ["aws.guardduty"], "detail-type" = ["GuardDuty Finding"] }
    }
    securityhub = {
      bus = "default"
      pattern = {
        source        = ["aws.securityhub"]
        "detail-type" = ["Security Hub Findings - Imported"]
        detail        = { findings = { Severity = { Label = ["HIGH", "CRITICAL"] } } }
      }
    }
    wazuh = {
      bus     = aws_cloudwatch_event_bus.security.name
      pattern = { source = ["qapaq.wazuh"] }
    }
  }
}

resource "aws_cloudwatch_event_rule" "ingest" {
  for_each = local.ingest_rules

  name           = "${local.name}-ingest-${each.key}"
  description    = "Enruta ${each.key} a la cola de ingesta"
  event_bus_name = each.value.bus
  event_pattern  = jsonencode(each.value.pattern)
}

resource "aws_cloudwatch_event_target" "ingest" {
  for_each = local.ingest_rules

  rule           = aws_cloudwatch_event_rule.ingest[each.key].name
  event_bus_name = each.value.bus
  arn            = aws_sqs_queue.work["ingest"].arn

  retry_policy {
    maximum_event_age_in_seconds = 86400
    maximum_retry_attempts       = 185
  }
}

# ---------------------------------------------------------------------------
# Políticas de cola: TLS obligatorio; EventBridge solo en ingest; Scheduler por su rol IAM.
# ---------------------------------------------------------------------------
data "aws_iam_policy_document" "work_queue" {
  for_each = local.work_queues

  dynamic "statement" {
    for_each = each.key == "ingest" ? [1] : []
    content {
      sid       = "EventBridgeSend"
      actions   = ["sqs:SendMessage"]
      resources = [aws_sqs_queue.work[each.key].arn]

      principals {
        type        = "Service"
        identifiers = ["events.amazonaws.com"]
      }

      condition {
        test     = "ArnEquals"
        variable = "aws:SourceArn"
        values   = [for r in aws_cloudwatch_event_rule.ingest : r.arn]
      }
    }
  }

  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["sqs:*"]
    resources = [aws_sqs_queue.work[each.key].arn]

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

resource "aws_sqs_queue_policy" "work" {
  for_each = local.work_queues

  queue_url = aws_sqs_queue.work[each.key].id
  policy    = data.aws_iam_policy_document.work_queue[each.key].json
}

resource "aws_lambda_event_source_mapping" "worker" {
  for_each = local.work_queues

  event_source_arn                   = aws_sqs_queue.work[each.key].arn
  function_name                      = module.lambda_worker.arn
  batch_size                         = each.value.batch_size
  maximum_batching_window_in_seconds = each.value.batch_size > 1 ? 5 : 0
  function_response_types            = ["ReportBatchItemFailures"]

  scaling_config {
    maximum_concurrency = each.value.max_concurrency
  }
}

# ---------------------------------------------------------------------------
# EventBridge Scheduler: encola tareas periódicas
# ---------------------------------------------------------------------------
data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "${local.name}-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

resource "aws_iam_role_policy" "scheduler" {
  name = "enqueue-and-invoke"
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "EnqueueScheduledTasks"
        Effect   = "Allow"
        Action   = "sqs:SendMessage"
        Resource = [for k in keys(local.scheduled_queues) : aws_sqs_queue.work[k].arn]
      },
      {
        Sid      = "InvokeAgentOnboarding"
        Effect   = "Allow"
        Action   = "lambda:InvokeFunction"
        Resource = [module.lambda_agent_onboarding.arn]
      },
    ]
  })
}

resource "aws_scheduler_schedule_group" "main" {
  name = local.name
}

resource "aws_scheduler_schedule" "queue" {
  for_each = local.scheduled_queues

  name                         = "${local.name}-${each.key}"
  group_name                   = aws_scheduler_schedule_group.main.name
  schedule_expression          = each.value.schedule.expression
  schedule_expression_timezone = "UTC"
  state                        = var.enable_queue_schedules ? "ENABLED" : "DISABLED"

  flexible_time_window {
    mode                      = each.value.schedule.window_min > 0 ? "FLEXIBLE" : "OFF"
    maximum_window_in_minutes = each.value.schedule.window_min > 0 ? each.value.schedule.window_min : null
  }

  target {
    arn      = aws_sqs_queue.work[each.key].arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode(merge({ source = "qapaq.scheduler", version = 1 }, each.value.schedule.input))

    retry_policy {
      maximum_retry_attempts       = 2
      maximum_event_age_in_seconds = 600
    }
  }
}
