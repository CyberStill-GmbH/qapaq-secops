# Pruebas offline (sin credenciales AWS): planifican el stack con proveedores simulados para
# detectar errores de expresiones, conteos y validaciones de variables.
#   terraform init -backend=false && terraform test

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-east-1a", "us-east-1b", "us-east-1c"] }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
  mock_data "aws_region" {
    defaults = { region = "us-east-1" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_data "aws_ssm_parameter" {
    defaults = { insecure_value = "ami-0123456789abcdef0" }
  }
  mock_resource "aws_rds_cluster" {
    defaults = {
      master_user_secret  = [{ secret_arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:rds-abc", kms_key_id = "k", secret_status = "active" }]
      cluster_resource_id = "cluster-ABC"
    }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
}

mock_provider "random" {}
mock_provider "time" {}
mock_provider "archive" {}

variables {
  environment         = "dev"
  allowed_admin_cidrs = ["203.0.113.10/32"]
}

run "dev_minimo" {
  command = plan

  assert {
    condition     = length(aws_vpc_endpoint.interface) == 4
    error_message = "Se esperaban 4 endpoints de interfaz sin Qapaqzito."
  }

  assert {
    condition     = length(aws_wafv2_web_acl.edge) == 1
    error_message = "WAF debe crearse por defecto."
  }
}

run "prod_completo" {
  command = plan

  variables {
    environment             = "prod"
    enable_qapaqzito        = true
    enable_security_hub     = true
    enable_flow_logs        = true
    hybrid_activation_limit = 10
    agent_target_mode       = "all"
    github_repository       = "org/qapaq-secops"
    aurora_min_capacity     = 0.5
    aurora_instance_count   = 2
  }

  assert {
    condition     = local.qapaqzito_model_id == "anthropic.claude-opus-5-5"
    error_message = "Con Bedrock el modelo debe llevar el prefijo anthropic."
  }

  assert {
    condition     = contains(keys(aws_vpc_endpoint.interface), "bedrock-runtime")
    error_message = "Con Qapaqzito en Bedrock debe existir el endpoint bedrock-runtime."
  }

  assert {
    condition     = local.deletion_protection
    error_message = "prod debe forzar deletion_protection."
  }

  assert {
    condition     = length(aws_ssm_activation.agents) == 1 && length(aws_ssm_association.install_agent_hybrid) == 1
    error_message = "Debe crearse la activación híbrida y su asociación."
  }
}

run "rechaza_cidr_abierto" {
  command = plan

  variables {
    allowed_admin_cidrs = ["0.0.0.0/0"]
  }

  expect_failures = [var.allowed_admin_cidrs]
}

run "anthropic_sin_salida_avisa" {
  command = plan

  variables {
    enable_qapaqzito   = true
    qapaqzito_provider = "anthropic"
  }

  expect_failures = [check.qapaqzito_network_path]
}

run "dev_techo_150_y_colas_docs11" {
  command = plan

  variables {
    monthly_budget_usd         = 150
    budget_stop_wazuh_at_limit = true
    wazuh_instance_type        = "t4g.large"
    wazuh_cpu_credits          = "standard"
    enable_queue_schedules     = false
    github_repository          = "CyberStill-GmbH/qapaq-secops"
    github_oidc_subject_prefix = "repo:CyberStill-GmbH@220633794/qapaq-secops@1374673243"
  }

  assert {
    condition     = length(aws_sqs_queue.work) == 5 && length(aws_sqs_queue.dlq) == 5
    error_message = "docs/11: una cola por tarea (5), cada una con DLQ."
  }

  assert {
    condition     = alltrue([for s in aws_scheduler_schedule.queue : s.state == "DISABLED"]) && length(aws_scheduler_schedule.queue) == 3
    error_message = "Tres schedules que encolan, apagados mientras el worker sea placeholder."
  }

  assert {
    condition     = !contains(keys(aws_vpc_endpoint.interface), "kms")
    error_message = "El endpoint kms no es necesario y cuesta ~7 USD/mes."
  }

  assert {
    condition     = length(aws_budgets_budget_action.stop_wazuh) == 1 && aws_budgets_budget.monthly[0].limit_amount == "150"
    error_message = "Techo de 150 USD con acción de stop del nodo Wazuh."
  }

  assert {
    condition     = aws_instance.wazuh.credit_specification[0].cpu_credits == "standard"
    error_message = "t4g en modo standard para costo fijo."
  }
}
