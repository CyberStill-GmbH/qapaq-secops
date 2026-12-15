import { configurationError } from '../configuration.errors.js';
import type { EnvironmentInput } from '../configuration.types.js';
import { CONFIGURATION_LIMITS } from '../limits.js';
import type { ConfigurationProfile } from '../profiles/index.js';

export const KNOWN_QAPAQ_VARIABLES = new Set([
  'QAPAQ_PROFILE',
  'QAPAQ_PROCESS_ROLE',
  'QAPAQ_API_HOST',
  'QAPAQ_API_PORT',
  'QAPAQ_POSTGRES_HOST',
  'QAPAQ_POSTGRES_PORT',
  'QAPAQ_POSTGRES_DATABASE',
  'QAPAQ_POSTGRES_USERNAME',
  'QAPAQ_POSTGRES_PASSWORD_REF',
  'QAPAQ_POSTGRES_TLS',
  'QAPAQ_POSTGRES_CONNECTION_TIMEOUT',
  'QAPAQ_POSTGRES_STATEMENT_TIMEOUT',
  'QAPAQ_POSTGRES_POOL_MIN',
  'QAPAQ_POSTGRES_POOL_MAX',
  'QAPAQ_REDIS_HOST',
  'QAPAQ_REDIS_PORT',
  'QAPAQ_REDIS_USERNAME',
  'QAPAQ_REDIS_PASSWORD',
  'QAPAQ_REDIS_PASSWORD_REF',
  'QAPAQ_REDIS_DATABASE',
  'QAPAQ_REDIS_TLS',
  'QAPAQ_REDIS_CONNECTION_TIMEOUT',
  'QAPAQ_REDIS_COMMAND_TIMEOUT',
  'QAPAQ_REDIS_RETRY_LIMIT',
  'QAPAQ_MINIO_ENDPOINT',
  'QAPAQ_MINIO_PORT',
  'QAPAQ_MINIO_REGION',
  'QAPAQ_MINIO_RAW_BUCKET',
  'QAPAQ_MINIO_ACCESS_KEY_REF',
  'QAPAQ_MINIO_SECRET_KEY_REF',
  'QAPAQ_MINIO_TLS',
  'QAPAQ_MINIO_CONNECTION_TIMEOUT',
  'QAPAQ_MINIO_REQUEST_TIMEOUT',
  'QAPAQ_MINIO_RETRY_LIMIT',
  'QAPAQ_WAZUH_GATEWAY_BASE_URL',
  'QAPAQ_WAZUH_GATEWAY_ACCESS_TOKEN_REF',
  'QAPAQ_WAZUH_GATEWAY_ACCESS_TOKEN',
  'QAPAQ_WAZUH_PUSH_SECRET',
  'QAPAQ_WAZUH_GATEWAY_AUTH',
  'QAPAQ_WAZUH_REQUEST_TIMEOUT',
  'QAPAQ_WAZUH_RETRY_LIMIT',
  'QAPAQ_WAZUH_PAGE_SIZE',
  'QAPAQ_WAZUH_MAX_PAGE_SIZE',
  'QAPAQ_WAZUH_DATASET',
  'QAPAQ_WAZUH_CURSOR_SECRET_REF',
  'QAPAQ_WAZUH_CURSOR_TTL',
  'QAPAQ_WAZUH_MAX_RESPONSE_BYTES',
  'QAPAQ_CORRELATOR_SERVICE_TOKEN_REF',
  'QAPAQ_CORRELATOR_SERVICE_TOKEN',
  'QAPAQ_CORRELATOR_URL',
  'QAPAQ_CORRELATOR_READ_TOKEN_REF',
  'QAPAQ_CORRELATOR_READ_TOKEN',
  'QAPAQ_SECRET_PROVIDER_TYPE',
  'QAPAQ_SECRET_PROVIDER_TIMEOUT',
  'QAPAQ_SECRET_PROVIDER_ENDPOINT',
  'QAPAQ_SECRET_FINGERPRINT_KEY_REF',
  'QAPAQ_ACCESS_IDENTITY_MODE',
  'QAPAQ_ACCESS_ALLOWED_CIDRS',
  'QAPAQ_ACCESS_TRUSTED_PROXY_CIDRS',
  'QAPAQ_ENTRA_TENANT_ID',
  'QAPAQ_ENTRA_CLIENT_ID',
  'QAPAQ_ENTRA_CLIENT_SECRET',
  'QAPAQ_ENTRA_CLIENT_SECRET_REF',
  'QAPAQ_ENTRA_AUTHORITY',
  'QAPAQ_ENTRA_REDIRECT_URI',
  'QAPAQ_ENTRA_ALLOWED_REDIRECT_URIS',
  'QAPAQ_ENTRA_SCOPES',
  'QAPAQ_MVP_ROLE_BINDING_OID',
  'QAPAQ_MVP_ROLE_BINDING_ROLE',
  'QAPAQ_MVP_ROLE_BINDING_EXPIRES_AT',
  'QAPAQ_DEMO_MFA_EXCEPTION_UNTIL',
  // MFA relajado temporal para Entra real (apps/api secops-runtime, máximo 90 días).
  'QAPAQ_ENTRA_MFA_RELAXED_UNTIL',
  'QAPAQ_DEMO_ADMIN_LOGIN_ENABLED',
  'QAPAQ_DEMO_ADMIN_LOGIN_UNTIL',
  'QAPAQ_DEMO_ADMIN_USERNAME',
  'QAPAQ_DEMO_ADMIN_PASSWORD_HASH',
  'QAPAQ_DEMO_ADMIN_PASSWORD_HASH_REF',
  'QAPAQ_DEMO_ACCOUNTS',
  'QAPAQ_DEMO_ACCOUNTS_REF',
  'QAPAQ_DEMO_LOGIN_WITH_ENTRA',
  'QAPAQ_CONSOLE_BASE_URL',
  'QAPAQ_TEAMS_WORKFLOW_URL_REF',
  'QAPAQ_DETECTION_PRIVILEGED_IDENTITIES',
  'QAPAQ_DETECTION_BREAK_GLASS_IDENTITIES',
  'QAPAQ_DETECTION_CRITICAL_ASSETS',
  'QAPAQ_DETECTION_INTERNET_FACING_ASSETS',
  'QAPAQ_DETECTION_KNOWN_BENIGN_RULES',
  'QAPAQ_SOC_CLOSURE_REASON_REQUIRED',
  'QAPAQ_SOC_CASE_FIELD_REVEAL',
  'QAPAQ_SOC_GROUPING_ENABLED',
  'QAPAQ_SOC_GROUPING_WINDOW_HOURS',
  'QAPAQ_SOC_GROUPING_MAX_SPAN_DAYS',
  'QAPAQ_SOC_GROUPING_MAX_ALERTS',
  'QAPAQ_SOC_LEARNING_APPROVERS',
  'QAPAQ_LEARNING_ENABLED',
  'QAPAQ_LEARNING_MAX_MODE',
  'QAPAQ_LEARNING_ACTIVE_RULES',
  'QAPAQ_LEARNING_KILL_SWITCH',
  'QAPAQ_LEARNING_KILLED_RULES',
  'QAPAQ_LEARNING_NEVER_SUPPRESS_RULES',
  'QAPAQ_LEARNING_SAMPLING_KEY',
  'QAPAQ_LEARNING_SAMPLING_KEY_ID',
  'QAPAQ_LEARNING_SAMPLING_KEY_ISSUED_AT',
  'QAPAQ_LEARNING_SAMPLING_PERCENT',
  'QAPAQ_LEARNING_HOURLY_CAP',
  'QAPAQ_LEARNING_DAILY_CAP',
  'QAPAQ_LEARNING_FORCED_REVIEW_AFTER',
  'QAPAQ_LEARNING_CHANGE_CALENDAR_ACK_UNTIL',
  'QAPAQ_LEARNING_REFRESH_MINUTES',
  'QAPAQ_LEARNING_PROMOTION_REF',
  'QAPAQ_SOC_PERSISTENCE',
  'QAPAQ_POSTGRES_PASSWORD',
  'QAPAQ_ENTITY_REF_KEY',
  'QAPAQ_ENTITY_REF_KEY_REF',
  'QAPAQ_INGESTION_SOURCE',
  'QAPAQ_INGESTION_SOURCE_ID',
  'QAPAQ_INGESTION_GATEWAY_SCOPE',
  'QAPAQ_INGESTION_INTERVAL',
  'QAPAQ_INGESTION_INITIAL_LOOKBACK_MINUTES',
  'QAPAQ_ROLE_BINDINGS',
  'QAPAQ_GROUP_OWNER_OIDS',
  'QAPAQ_ADMIN_GROUP_IDS',
  'QAPAQ_ACCESS_APPROVER_OIDS',
  'QAPAQ_SECURITY_APPROVER_OIDS',
  'QAPAQ_DIRECTORY_SYNC',
  'QAPAQ_DIRECTORY_GROUP_ID',
  'QAPAQ_DIRECTORY_GROUP_NAME',
  'QAPAQ_DIRECTORY_SYNC_INTERVAL_MINUTES',
  // Registro de Microsoft 365: `graph` lee las aplicaciones del tenant; `off` (defecto) no.
  'QAPAQ_M365_REGISTRY_SYNC',
  'QAPAQ_TEAMS_WORKFLOW_URL',
  'QAPAQ_ALERT_MAIL_SENDER',
  'QAPAQ_DLP_AUTO_UPDATE',
  'QAPAQ_DLP_AUTO_UPDATE_PERCENT',
  // Retiradas en 2026-12 con la integración de Cloudflare. Nadie las lee: se toleran para que un
  // `api.env` ya desplegado que aún las tenga no impida arrancar la API.
  'QAPAQ_ALLOWLIST_FEED_TOKEN',
  'QAPAQ_CLOUDFLARE_RESPONSE_TOKEN',
  'QAPAQ_CLOUDFLARE_RESPONSE_TOKEN_REF',
  'QAPAQ_CLOUDFLARE_ACCOUNT_ID',
  'QAPAQ_CLOUDFLARE_AUTO_BLOCK_LIST_ID',
  'QAPAQ_CLOUDFLARE_NIGHT_BLOCK_LIST_ID',
  'QAPAQ_CLOUDFLARE_EXCLUSION_LIST_ID',
  'QAPAQ_CLOUDFLARE_WAF_ZONE_ID',
  'QAPAQ_CLOUDFLARE_WAF_RULE_ID',
  'QAPAQ_CLOUDFLARE_NIGHT_CONTAINMENT_ENABLED',
  'QAPAQ_VAPID_PRIVATE_KEY',
  'QAPAQ_VAPID_PRIVATE_KEY_REF',
  // Qapaqzito (asistente IA); validación en assistant.schema.ts (la lista se repite literal: el
  // despliegue AWS la busca con grep antes de activar el asistente).
  'QAPAQ_ASSISTANT_GOVERNED',
  'QAPAQ_QAPAQZITO_ENABLED',
  'QAPAQ_QAPAQZITO_PROVIDER',
  'QAPAQ_QAPAQZITO_MODEL',
  'QAPAQ_QAPAQZITO_EFFORT',
  'QAPAQ_QAPAQZITO_REDACT_PII',
  'QAPAQ_QAPAQZITO_API_KEY',
  'QAPAQ_QAPAQZITO_TIMEOUT_MS',
  'QAPAQ_QAPAQZITO_RATE_LIMIT',
  'QAPAQ_QAPAQZITO_HISTORY_ENABLED',
  'QAPAQ_QAPAQZITO_RETENTION_DAYS',
  // Informes de Qapaqzito (servicio qapaq-reports); validación en assistant.schema.ts.
  'QAPAQ_REPORTS_URL',
  'QAPAQ_REPORTS_TOKEN',
  // Analista IA (docs/27); validación en assistant.schema.ts. Apagado por defecto; reutiliza el
  // proveedor y las credenciales de Qapaqzito. Lista literal por la misma razón que la de Qapaqzito.
  'QAPAQ_ANALYST_ENABLED',
  'QAPAQ_ANALYST_ECONOMY_MODEL',
  'QAPAQ_ANALYST_ADVANCED_MODEL',
  'QAPAQ_ANALYST_DAILY_CEILING_USD',
  'QAPAQ_ANALYST_RATE_CARD',
  'QAPAQ_ANALYST_CONCURRENCY',
  'QAPAQ_ANALYST_BACKLOG_SWEEP',
  // Reputación de IP (AbuseIPDB) para el Analista IA y Qapaqzito; secreto. Sin ella, apagada.
  'QAPAQ_ABUSEIPDB_API_KEY',
  'QAPAQ_VIRUSTOTAL_API_KEY',
  // Política de ruido de avisos (configuration-loader › loadNotificationPolicy). Sin estas
  // entradas, definir cualquiera tumbaba el arranque con CONFIG_VALUE_INVALID.
  'QAPAQ_NOTIFY_QUIET_P1_MINUTES',
  'QAPAQ_NOTIFY_QUIET_P2_MINUTES',
  'QAPAQ_NOTIFY_STALE_MINUTES',
  'QAPAQ_NOTIFY_MAX_PER_HOUR',
  'QAPAQ_NOTIFY_DIGEST_MINUTES',
  'QAPAQ_NOTIFY_TIME_ZONE',
]);

export function rejectUnknownQapaqVariables(
  environment: EnvironmentInput,
  profile?: ConfigurationProfile,
): void {
  const unknown = Object.keys(environment)
    .filter((key) => key.startsWith('QAPAQ_') && !KNOWN_QAPAQ_VARIABLES.has(key))
    .sort();
  if (unknown[0]) throw configurationError('CONFIG_VALUE_INVALID', unknown[0], profile?.name);
}

export function readValue(
  environment: EnvironmentInput,
  profile: ConfigurationProfile,
  name: string,
): string | undefined {
  const value = environment[name] ?? profile.defaults[name];
  return value === undefined ? undefined : value;
}

export function requireString(
  environment: EnvironmentInput,
  profile: ConfigurationProfile,
  name: string,
): string {
  const value = readValue(environment, profile, name);
  if (value === undefined || value.trim() === '')
    throw configurationError('CONFIG_REQUIRED_VALUE_MISSING', name, profile.name);
  const hasControlCharacter = [...value].some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint < 32 || codePoint === 127);
  });
  if (value !== value.trim() || hasControlCharacter)
    throw configurationError('CONFIG_VALUE_INVALID', name, profile.name);
  return value;
}

export function optionalString(
  environment: EnvironmentInput,
  profile: ConfigurationProfile,
  name: string,
): string | undefined {
  const value = readValue(environment, profile, name);
  if (value === undefined || value === '') return undefined;
  return requireString(environment, profile, name);
}

export function parseBoolean(
  environment: EnvironmentInput,
  profile: ConfigurationProfile,
  name: string,
): boolean {
  const value = requireString(environment, profile, name);
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw configurationError('CONFIG_VALUE_INVALID', name, profile.name);
}

export function parseInteger(
  environment: EnvironmentInput,
  profile: ConfigurationProfile,
  name: string,
  minimum: number,
  maximum: number,
): number {
  const value = requireString(environment, profile, name);
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value))
    throw configurationError('CONFIG_LIMIT_INVALID', name, profile.name);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw configurationError('CONFIG_LIMIT_INVALID', name, profile.name, { minimum, maximum });
  }
  return parsed;
}

export function parsePort(
  environment: EnvironmentInput,
  profile: ConfigurationProfile,
  name: string,
): number {
  return parseInteger(
    environment,
    profile,
    name,
    CONFIGURATION_LIMITS.portMinimum,
    CONFIGURATION_LIMITS.portMaximum,
  );
}

export function parseDuration(
  environment: EnvironmentInput,
  profile: ConfigurationProfile,
  name: string,
): number {
  const value = requireString(environment, profile, name);
  const match = /^([1-9][0-9]*)(ms|s|m)$/u.exec(value);
  if (!match) throw configurationError('CONFIG_DURATION_INVALID', name, profile.name);
  const amount = Number(match[1]);
  const multiplier = match[2] === 'm' ? 60_000 : match[2] === 's' ? 1_000 : 1;
  const milliseconds = amount * multiplier;
  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds < CONFIGURATION_LIMITS.durationMinimumMs ||
    milliseconds > CONFIGURATION_LIMITS.durationMaximumMs
  ) {
    throw configurationError('CONFIG_DURATION_INVALID', name, profile.name, {
      minimumMs: CONFIGURATION_LIMITS.durationMinimumMs,
      maximumMs: CONFIGURATION_LIMITS.durationMaximumMs,
    });
  }
  return milliseconds;
}
