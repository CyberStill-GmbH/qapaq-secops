allowed_admin_cidrs = ["38.250.148.109/32", "38.250.148.107/32", "168.181.8.186/32"]
agent_cidrs         = ["0.0.0.0/0"] # puertos 1514/1515 solo para agentes Wazuh (aprobado por el dueño, 2026-11-03)
ssh_public_key      = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMCGw4WUA8A+emnG64bpq2Gu2Q5n9M+BxKNgt1Bbvnks qapaq-soc-dev"
aws_region          = "us-east-2" # cuenta 170817959217, Ohio
domain_name         = "soc.qapaq.pe"
route53_zone_id     = "Z01622152F4Q37L26LZ05" # soc.qapaq.pe en 170817959217; delegación NS pendiente en qapaq.pe
monthly_budget_usd  = 150                     # ~125-130 USD/mes (EC2 r6a.large, ALB, WAF, EBS, EIP, KMS)
instance_type       = "r6a.large"             # x86 16 GB: mínimo de diseño (antes r7i.xlarge, ~193 USD/mes solo cómputo)
node_ami_id         = ""                      # Ubuntu 24.04 oficial (SSM); la AMI restaurada era de la cuenta anterior
tls_self_signed     = true                    # pasar a false cuando soc.qapaq.pe esté delegada (certificado ACM público)
enable_aws_events   = false                   # true = monitoreo de cuenta EventBridge -> SQS -> long polling del nodo (aws-monitoring.tf)
