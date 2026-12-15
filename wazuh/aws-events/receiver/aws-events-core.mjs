// QAPAQ SecOps · núcleo compartido del monitoreo de la cuenta AWS → JSONL para Wazuh.
//
// Normaliza eventos de EventBridge a UNA línea JSON por evento (campos planos qapaq.* / aws.*) que
// Wazuh lee como <localfile log_format="json"> (/var/ossec/logs/qapaq-collectors/aws/aws-events.jsonl)
// y evalúan las reglas 101600-101699 (wazuh/aws-events/rules). Lo usa sqs-poller.mjs.
import fs from 'node:fs';
import path from 'node:path';

const MAX_LINE_BYTES = 60000; // OS_MAXSTR de Wazuh es 65536: margen para la etiqueta y el prefijo.

export function log(level, msg, extra = {}) {
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra })}\n`);
}

// ------------------------------------------------------------------ normalización

const trunc = (value, max) => {
  if (value === undefined || value === null) return undefined;
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.length > max ? `${s.slice(0, max)}…[truncado ${s.length - max}]` : s;
};

const compact = (obj) => {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '') delete obj[k];
    else if (typeof v === 'object' && !Array.isArray(v)) {
      compact(v);
      if (Object.keys(v).length === 0) delete obj[k];
    }
  }
  return obj;
};

const API_TYPES = new Set(['AWS API Call via CloudTrail']);
const SIGNIN_TYPES = new Set(['AWS Console Sign In via CloudTrail', 'AWS Console Signin via CloudTrail']);
const OPEN_WORLD_RE = /0\.0\.0\.0\/0|::\/0/;

export function guardDutyLabel(sev) {
  const n = Number(sev);
  if (!Number.isFinite(n)) return 'UNKNOWN';
  if (n >= 9) return 'CRITICAL';
  if (n >= 7) return 'HIGH';
  if (n >= 4) return 'MEDIUM';
  return 'LOW';
}

function principalOf(ui = {}) {
  if (ui.type === 'Root') return 'root';
  if (ui.userName) return ui.userName;
  const issuer = ui.sessionContext?.sessionIssuer?.userName;
  const session = typeof ui.arn === 'string' ? ui.arn.split('/').at(-1) : undefined;
  if (issuer && session) return `${issuer}/${session}`;
  return ui.principalId ?? ui.invokedBy ?? ui.type;
}

function cloudTrailFields(d) {
  const ui = d.userIdentity ?? {};
  const rp = d.requestParameters;
  return {
    event_name: d.eventName,
    event_source: d.eventSource,
    event_type: d.eventType,
    event_category: d.eventCategory,
    read_only: d.readOnly === undefined ? undefined : String(d.readOnly),
    user_type: ui.type,
    principal: principalOf(ui),
    principal_arn: ui.arn,
    principal_account: ui.accountId,
    access_key_id: ui.accessKeyId,
    invoked_by: ui.invokedBy,
    session_mfa: ui.sessionContext?.attributes?.mfaAuthenticated,
    source_ip: d.sourceIPAddress,
    user_agent: trunc(d.userAgent, 256),
    error_code: d.errorCode,
    error_message: trunc(d.errorMessage, 512),
    console_login: d.responseElements?.ConsoleLogin,
    mfa_used: d.additionalEventData?.MFAUsed,
    recipient_account: d.recipientAccountId,
    open_to_world: rp && OPEN_WORLD_RE.test(JSON.stringify(rp)) ? 'true' : undefined,
    request_parameters: trunc(rp, 8192),
    response_elements: trunc(d.responseElements, 4096),
    additional_event_data: trunc(d.additionalEventData, 2048),
  };
}

function guardDutyFinding(d) {
  return {
    id: d.id,
    type: d.type,
    title: trunc(d.title, 512),
    description: trunc(d.description, 1024),
    severity: d.severity === undefined ? undefined : String(d.severity),
    severity_label: guardDutyLabel(d.severity),
    resource_type: d.resource?.resourceType,
    instance_id: d.resource?.instanceDetails?.instanceId,
    access_key_user: d.resource?.accessKeyDetails?.userName,
    action_type: d.service?.action?.actionType,
    count: d.service?.count === undefined ? undefined : String(d.service.count),
    product: 'GuardDuty',
  };
}

function securityHubFinding(f) {
  const res = Array.isArray(f.Resources) ? f.Resources[0] : undefined;
  return {
    id: f.Id,
    title: trunc(f.Title, 512),
    description: trunc(f.Description, 1024),
    severity_label: f.Severity?.Label ?? 'UNKNOWN',
    severity: f.Severity?.Normalized === undefined ? undefined : String(f.Severity.Normalized),
    product: f.ProductName,
    generator: trunc(f.GeneratorId, 256),
    type: Array.isArray(f.Types) ? f.Types.join(',') : undefined,
    resource_type: res?.Type,
    resource_id: trunc(res?.Id, 512),
    compliance_status: f.Compliance?.Status,
    workflow_status: f.Workflow?.Status,
  };
}

// Devuelve una o más líneas (objetos) por evento EventBridge.
// meta: { messageId (MessageId de SQS), queue (nombre de la cola), receivedAt (ISO) }.
export function normalize(event, meta = {}) {
  const base = (eventType) => ({
    qapaq: {
      vendor: 'aws',
      source: 'eventbridge',
      event_type: eventType,
      collected_at: meta.receivedAt ?? new Date().toISOString(),
      sqs_message_id: meta.messageId,
      sqs_queue: meta.queue,
    },
    aws: {
      account: event?.account,
      region: event?.region,
      detail_type: event?.['detail-type'],
      source: event?.source,
      event_id: event?.id,
      time: event?.time,
    },
  });
  if (!event || typeof event !== 'object') {
    const rec = base('other');
    rec.aws.raw = trunc(String(event), 8192);
    return [compact(rec)];
  }
  const d = event.detail ?? {};
  const dt = event['detail-type'];
  if (API_TYPES.has(dt) || SIGNIN_TYPES.has(dt)) {
    const rec = base(SIGNIN_TYPES.has(dt) ? 'console_signin' : 'cloudtrail_api');
    Object.assign(rec.aws, cloudTrailFields(d));
    if (Array.isArray(event.resources) && event.resources.length) rec.aws.resources = event.resources.slice(0, 20);
    return [fit(compact(rec))];
  }
  if (event.source === 'aws.guardduty' && dt === 'GuardDuty Finding') {
    const rec = base('guardduty_finding');
    rec.aws.finding = guardDutyFinding(d);
    return [fit(compact(rec))];
  }
  if (event.source === 'aws.securityhub' && Array.isArray(d.findings)) {
    return d.findings.slice(0, 100).map((f) => {
      const rec = base('securityhub_finding');
      rec.aws.finding = securityHubFinding(f ?? {});
      return fit(compact(rec));
    });
  }
  const rec = base('other');
  rec.aws.detail = trunc(d, 8192);
  return [fit(compact(rec))];
}

// Garantiza que la línea entra en el límite de Wazuh recortando los campos voluminosos.
export function fit(rec) {
  if (Buffer.byteLength(JSON.stringify(rec)) <= MAX_LINE_BYTES) return rec;
  for (const key of ['request_parameters', 'response_elements', 'additional_event_data', 'detail', 'raw']) {
    if (rec.aws[key] !== undefined) rec.aws[key] = trunc(rec.aws[key], 1024);
  }
  rec.aws.truncated = 'true';
  if (Buffer.byteLength(JSON.stringify(rec)) > MAX_LINE_BYTES && rec.aws.finding) {
    rec.aws.finding.description = trunc(rec.aws.finding.description, 256);
  }
  return rec;
}

// ------------------------------------------------------------------ salida y dedupe

export class JsonlSink {
  constructor(file, maxBytes = 100 * 1024 * 1024) {
    this.file = file;
    this.maxBytes = maxBytes;
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  write(records) {
    try {
      if (fs.statSync(this.file).size > this.maxBytes) fs.renameSync(this.file, `${this.file}.1`);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    fs.appendFileSync(this.file, records.map((r) => `${JSON.stringify(r)}\n`).join(''), { mode: 0o640 });
  }
}

export class Dedupe {
  constructor(max = 50000) {
    this.max = max;
    this.seen = new Set();
  }
  has(id) {
    return this.seen.has(id);
  }
  add(id) {
    this.seen.add(id);
    if (this.seen.size > this.max) this.seen.delete(this.seen.values().next().value);
  }
}
