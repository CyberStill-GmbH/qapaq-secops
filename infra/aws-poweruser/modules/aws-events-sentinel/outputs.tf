output "rule_arn" {
  value = aws_cloudwatch_event_rule.activity.arn
}

output "region" {
  value = data.aws_region.this.region
}
