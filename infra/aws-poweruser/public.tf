# Acceso público: ALB internet-facing con ACM (TLS 1.3/1.2) y WAFv2 delante del edge nginx del
# nodo. Sin IAM: el ALB usa el service-linked role de ELB ya existente; los access logs se
# entregan con una bucket policy al servicio de logs de ELB (no requieren rol).

resource "aws_subnet" "public_b" {
  vpc_id                  = aws_vpc.this.id
  cidr_block              = cidrsubnet(var.vpc_cidr, 2, 1)
  availability_zone       = data.aws_availability_zones.available.names[1]
  map_public_ip_on_launch = false
  tags                    = { Name = "${var.name}-public-b" }
}

resource "aws_route_table_association" "public_b" {
  subnet_id      = aws_subnet.public_b.id
  route_table_id = aws_route_table.public.id
}

# --- Certificado -------------------------------------------------------------
# DNS del dominio: en Route 53 de esta cuenta (route53_zone_id) o externo (route53_zone_id = ""),
# p. ej. qapaq.pe en Optical IP. En modo externo Terraform no crea registros: el output
# dns_records_for_parent_zone lista lo que hay que crear (CNAME del sitio, A de agentes y CNAME de
# validación de ACM). Mientras tls_self_signed = true el ALB sirve un certificado autofirmado;
# con los registros publicados se pasa a false y el ALB usa el certificado público de ACM.

locals {
  route53_dns = var.route53_zone_id != ""
}

resource "aws_acm_certificate" "soc" {
  domain_name       = var.domain_name
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "acm_validation" {
  for_each = local.route53_dns ? {
    for o in aws_acm_certificate.soc.domain_validation_options : o.domain_name => o
  } : {}
  zone_id         = var.route53_zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "soc" {
  count                   = var.tls_self_signed ? 0 : 1
  certificate_arn         = aws_acm_certificate.soc.arn
  validation_record_fqdns = local.route53_dns ? [for r in aws_route53_record.acm_validation : r.fqdn] : null
}

resource "tls_private_key" "self_signed" {
  count     = var.tls_self_signed ? 1 : 0
  algorithm = "RSA"
  rsa_bits  = 2048
}

resource "tls_self_signed_cert" "soc" {
  count                 = var.tls_self_signed ? 1 : 0
  private_key_pem       = tls_private_key.self_signed[0].private_key_pem
  dns_names             = [var.domain_name]
  validity_period_hours = 2160
  allowed_uses          = ["key_encipherment", "digital_signature", "server_auth"]
  subject {
    common_name  = var.domain_name
    organization = "QAPAQ SecOps"
  }
}

resource "aws_acm_certificate" "self_signed" {
  count            = var.tls_self_signed ? 1 : 0
  private_key      = tls_private_key.self_signed[0].private_key_pem
  certificate_body = tls_self_signed_cert.soc[0].cert_pem
  lifecycle {
    create_before_destroy = true
  }
}

locals {
  alb_certificate_arn = var.tls_self_signed ? aws_acm_certificate.self_signed[0].arn : aws_acm_certificate_validation.soc[0].certificate_arn
}

# --- Grupos de seguridad -------------------------------------------------------

resource "aws_security_group" "alb" {
  name        = "${var.name}-alb"
  description = "QAPAQ SecOps public ALB"
  vpc_id      = aws_vpc.this.id
  tags        = { Name = "${var.name}-alb" }
}

resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  security_group_id = aws_security_group.alb.id
  description       = "HTTPS publico"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "alb_http" {
  security_group_id = aws_security_group.alb.id
  description       = "HTTP publico (solo redireccion a HTTPS)"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "alb_to_node" {
  security_group_id            = aws_security_group.alb.id
  description                  = "ALB hacia el edge del nodo"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.soc.id
}

resource "aws_vpc_security_group_ingress_rule" "node_from_alb" {
  security_group_id            = aws_security_group.soc.id
  description                  = "HTTPS solo desde el ALB"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.alb.id
}

# --- Access logs (SSE-S3: los access logs del ALB no admiten SSE-KMS) ------------

resource "aws_s3_bucket" "alb_logs" {
  bucket        = "${var.name}-alb-logs-${data.aws_caller_identity.current.account_id}"
  force_destroy = false
}

resource "aws_s3_bucket_public_access_block" "alb_logs" {
  bucket                  = aws_s3_bucket.alb_logs.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "alb_logs" {
  bucket = aws_s3_bucket.alb_logs.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

# AWS limita los logs de Application Load Balancer a SSE-S3; SSE-KMS haría fallar la entrega.
# Revalidar si ELB amplía sus opciones de cifrado antes de esta fecha.
#trivy:ignore:AVD-AWS-0132:exp:2027-01-03
resource "aws_s3_bucket_server_side_encryption_configuration" "alb_logs" {
  bucket = aws_s3_bucket.alb_logs.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "alb_logs" {
  bucket = aws_s3_bucket.alb_logs.id
  rule {
    id     = "expire"
    status = "Enabled"
    filter {}
    expiration {
      days = 90
    }
  }
}

data "aws_iam_policy_document" "alb_logs" {
  statement {
    sid       = "ElbLogDelivery"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.alb_logs.arn}/alb/AWSLogs/${data.aws_caller_identity.current.account_id}/*"]
    principals {
      type        = "Service"
      identifiers = ["logdelivery.elasticloadbalancing.amazonaws.com"]
    }
  }
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.alb_logs.arn, "${aws_s3_bucket.alb_logs.arn}/*"]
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

resource "aws_s3_bucket_policy" "alb_logs" {
  bucket     = aws_s3_bucket.alb_logs.id
  policy     = data.aws_iam_policy_document.alb_logs.json
  depends_on = [aws_s3_bucket_public_access_block.alb_logs]
}

# --- ALB ---------------------------------------------------------------------

# El servicio debe aceptar analistas por Internet; ACM/TLS y WAF protegen este edge público.
# Revalidar el diseño de acceso antes de esta fecha.
#trivy:ignore:AVD-AWS-0053:exp:2027-01-03
resource "aws_lb" "soc" {
  name                       = "${var.name}-alb"
  load_balancer_type         = "application"
  internal                   = false
  security_groups            = [aws_security_group.alb.id]
  subnets                    = [aws_subnet.public.id, aws_subnet.public_b.id]
  drop_invalid_header_fields = true
  idle_timeout               = 120

  access_logs {
    bucket  = aws_s3_bucket.alb_logs.id
    prefix  = "alb"
    enabled = true
  }

  depends_on = [aws_s3_bucket_policy.alb_logs]
}

resource "aws_lb_target_group" "edge" {
  name        = "${var.name}-edge"
  port        = 443
  protocol    = "HTTPS"
  vpc_id      = aws_vpc.this.id
  target_type = "instance"

  health_check {
    protocol            = "HTTPS"
    path                = "/health/live"
    matcher             = "200"
    interval            = 30
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_target_group_attachment" "edge" {
  target_group_arn = aws_lb_target_group.edge.arn
  target_id        = aws_instance.soc.id
  port             = 443
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.soc.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = local.alb_certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.edge.arn
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.soc.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"
    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

# --- ACME HTTP-01 ------------------------------------------------------------
# Let's Encrypt valida por http://<host>/.well-known/acme-challenge/. Ese único prefijo se reenvía
# al puerto 80 del nodo (nginx temporal qapaq-acme en la primera emisión; el edge en renovaciones);
# todo lo demás sigue redirigiendo a HTTPS. Sin esto la primera emisión nunca puede completarse,
# porque el target HTTPS no está sano hasta tener certificado.

resource "aws_lb_target_group" "acme" {
  name        = "${var.name}-acme"
  port        = 80
  protocol    = "HTTP"
  vpc_id      = aws_vpc.this.id
  target_type = "instance"

  health_check {
    protocol = "HTTP"
    path     = "/.well-known/acme-challenge/"
    matcher  = "200-404"
  }
}

resource "aws_lb_target_group_attachment" "acme" {
  target_group_arn = aws_lb_target_group.acme.arn
  target_id        = aws_instance.soc.id
  port             = 80
}

resource "aws_lb_listener_rule" "acme" {
  listener_arn = aws_lb_listener.http.arn
  priority     = 10

  condition {
    path_pattern {
      values = ["/.well-known/acme-challenge/*"]
    }
  }

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.acme.arn
  }
}

resource "aws_vpc_security_group_egress_rule" "alb_to_node_acme" {
  security_group_id            = aws_security_group.alb.id
  description                  = "ALB hacia el nodo: solo desafio ACME HTTP-01"
  ip_protocol                  = "tcp"
  from_port                    = 80
  to_port                      = 80
  referenced_security_group_id = aws_security_group.soc.id
}

resource "aws_vpc_security_group_ingress_rule" "node_acme_from_alb" {
  security_group_id            = aws_security_group.soc.id
  description                  = "HTTP 80 solo desde el ALB (desafio ACME)"
  ip_protocol                  = "tcp"
  from_port                    = 80
  to_port                      = 80
  referenced_security_group_id = aws_security_group.alb.id
}

# --- WAFv2 -------------------------------------------------------------------

resource "aws_wafv2_web_acl" "soc" {
  name  = "${var.name}-alb"
  scope = "REGIONAL"

  default_action {
    allow {}
  }

  # Contención aprobada (waf-logging.tf, docs/28): IP set vacío por defecto; solo con enable_waf_ip_blocklist.
  dynamic "rule" {
    for_each = var.enable_waf_ip_blocklist ? [aws_wafv2_ip_set.blocklist[0].arn] : []
    content {
      name     = "qapaq-contained-ips"
      priority = 0
      action {
        block {}
      }
      statement {
        ip_set_reference_statement {
          arn = rule.value
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "qapaq-contained-ips"
        sampled_requests_enabled   = true
      }
    }
  }

  dynamic "rule" {
    for_each = {
      AWSManagedRulesAmazonIpReputationList = 1
      AWSManagedRulesKnownBadInputsRuleSet  = 2
      AWSManagedRulesCommonRuleSet          = 3
    }
    content {
      name     = rule.key
      priority = rule.value
      override_action {
        none {}
      }
      statement {
        managed_rule_group_statement {
          vendor_name = "AWS"
          name        = rule.key
          # El dashboard sube cuerpos grandes (saved objects, reglas): solo esa regla en conteo.
          dynamic "rule_action_override" {
            for_each = rule.key == "AWSManagedRulesCommonRuleSet" ? ["SizeRestrictions_BODY"] : []
            content {
              name = rule_action_override.value
              action_to_use {
                count {}
              }
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = rule.key
        sampled_requests_enabled   = true
      }
    }
  }

  rule {
    name     = "rate-limit-per-ip"
    priority = 10
    action {
      block {}
    }
    statement {
      # 2000/5 min bloqueaba (403) a la oficina: la consola sondea y varios analistas comparten
      # una IP pública. 10 000/5 min sigue cortando inundaciones (2026-11-18).
      rate_based_statement {
        limit              = 10000
        aggregate_key_type = "IP"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "rate-limit-per-ip"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.name}-alb"
    sampled_requests_enabled   = true
  }
}

resource "aws_wafv2_web_acl_association" "soc" {
  resource_arn = aws_lb.soc.arn
  web_acl_arn  = aws_wafv2_web_acl.soc.arn
}
