variable "rule_name" {
  description = "Nombre de la regla de EventBridge en esta región."
  type        = string
}

variable "event_bus_arn" {
  description = "ARN del bus default de la región principal (destino del reenvío)."
  type        = string
}

variable "role_arn" {
  description = "Rol que EventBridge asume para events:PutEvents en el bus principal."
  type        = string
}
