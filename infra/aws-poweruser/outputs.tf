output "instance_id" {
  value = aws_instance.soc.id
}

output "public_ip" {
  value = aws_eip.soc.public_ip
}

output "url" {
  value = "https://${var.domain_name}"
}

output "ssh_command" {
  value = "ssh -i <clave-privada> ubuntu@${aws_eip.soc.public_ip}"
}

output "evidence_bucket" {
  value = aws_s3_bucket.evidence.bucket
}

output "kms_key_arn" {
  value = aws_kms_key.data.arn
}

# Registros a crear en el DNS del dominio padre cuando route53_zone_id = "" (DNS externo).
output "dns_records_for_parent_zone" {
  value = local.route53_dns ? [] : concat(
    ["${var.domain_name}. 300 IN CNAME ${aws_lb.soc.dns_name}."],
    ["agents.${var.domain_name}. 300 IN A ${aws_eip.soc.public_ip}"],
    [for o in aws_acm_certificate.soc.domain_validation_options : "${o.resource_record_name} 300 IN ${o.resource_record_type} ${o.resource_record_value}"],
  )
}
