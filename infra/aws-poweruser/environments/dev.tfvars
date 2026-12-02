allowed_admin_cidrs = ["38.250.148.109/32", "38.250.148.107/32", "168.181.8.186/32"]
agent_cidrs         = ["0.0.0.0/0"] # puertos 1514/1515 solo para agentes Wazuh (aprobado por el dueño, 2026-11-03)
ssh_public_key      = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMCGw4WUA8A+emnG64bpq2Gu2Q5n9M+BxKNgt1Bbvnks qapaq-soc-dev"
domain_name         = "app.jappi.net.pe"
route53_zone_id     = "Z0865473RDUFXSD2G9KN"  # zona delegada desde jappi.net.pe (cuenta QAPAQ 046372463234)
monthly_budget_usd  = 150                     # ~125-130 USD/mes (EC2 r6a.large, ALB, WAF, EBS, EIP, KMS)
instance_type       = "r6a.large"             # x86 16 GB: mínimo de diseño (antes r7i.xlarge, ~193 USD/mes solo cómputo)
node_ami_id         = "ami-0a1fce5f484b85f05" # restaurada de snap-0f0ce46b70ab851a8 (nodo retirado 2026-12-02): datos, secretos y contenedores
