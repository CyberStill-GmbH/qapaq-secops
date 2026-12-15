# Centinela regional (regiones SIN uso de QAPAQ; en us-east-1 además los servicios globales: IAM,
# Organizations, sign-in): cualquier llamada de escritura a la API o inicio de sesión de consola registrado
# por CloudTrail en esta región → bus default de la región principal (destino entre regiones, con el rol
# que permite events:PutEvents solo en ese bus). Allí la regla «forwarded» lo deja en la cola SQS que
# consume el nodo. Sin tema ni cola por región: una sola cola y un solo consumidor.

terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
  }
}

data "aws_region" "this" {}

resource "aws_cloudwatch_event_rule" "activity" {
  name        = var.rule_name
  description = "QAPAQ SecOps: actividad (API de escritura o login de consola) en region no habitual -> bus principal"
  event_pattern = jsonencode({
    "detail-type" = [
      "AWS API Call via CloudTrail",
      "AWS Console Sign In via CloudTrail",
      "AWS Console Signin via CloudTrail",
    ]
  })
}

resource "aws_cloudwatch_event_target" "activity" {
  rule      = aws_cloudwatch_event_rule.activity.name
  target_id = "home-bus"
  arn       = var.event_bus_arn
  role_arn  = var.role_arn
}
