#!/usr/bin/env node
// QAPAQ SecOps · poller SQS → JSONL para Wazuh (monitoreo de la cuenta AWS).
//
// CloudTrail → EventBridge (reglas por categoría en la región principal + reenvío de las demás regiones
// al bus default de la principal) → cola SQS (SSE-SQS, DLQ) → este servicio, que hace long polling
// SALIENTE (sin puerto, dominio ni certificado públicos) con el rol de instancia del nodo (IMDSv2).
// Cada evento queda como UNA línea JSON en el volumen de logs del manager
// (/var/ossec/logs/qapaq-collectors/aws/aws-events.jsonl), declarado como <localfile log_format="json">.
//
// Controles:
//   - QAPAQ_AWS_SQS_QUEUE_URL debe ser https://sqs.<región>.amazonaws.com/<cuenta>/<nombre>.
//   - Credenciales: variables AWS_* si existen (pruebas locales); si no, rol de instancia por IMDSv2
//     (token PUT; renovadas 5 min antes de expirar). Firma SigV4 propia: sin dependencias npm.
//   - ReceiveMessage con WaitTimeSeconds=20 y MaxNumberOfMessages=10; MD5OfBody verificado.
//   - Borra (DeleteMessageBatch) SOLO después de escribir el JSONL; si la escritura falla, devuelve los
//     mensajes a la cola (ChangeMessageVisibility) y tras 5 recepciones SQS los pasa a la DLQ.
//   - Dedupe por MessageId y por id del evento EventBridge (un evento puede coincidir con varias reglas).
//   - Nunca registra el contenido de los mensajes ni las credenciales.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Dedupe, JsonlSink, log, normalize } from './aws-events-core.mjs';

const QUEUE_URL_RE =
  /^https:\/\/sqs\.([a-z]{2}(?:-[a-z]+)+-\d)\.amazonaws\.com\/(\d{12})\/([A-Za-z0-9_-]{1,80})$/;
const IMDS = 'http://169.254.169.254';

export function parseQueueUrl(raw) {
  const m = QUEUE_URL_RE.exec(String(raw ?? '').trim());
  if (!m)
    throw new Error(
      'QAPAQ_AWS_SQS_QUEUE_URL inválida (https://sqs.<región>.amazonaws.com/<cuenta>/<cola>)',
    );
  return {
    url: m[0],
    region: m[1],
    account: m[2],
    name: m[3],
    endpoint: `https://sqs.${m[1]}.amazonaws.com/`,
  };
}

// ------------------------------------------------------------------ SigV4

const sha256 = (data) => crypto.createHash('sha256').update(data, 'utf8').digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data, 'utf8').digest();
const rfc3986 = (s) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export function amzDate(date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

// Devuelve las cabeceras firmadas (incluye host, x-amz-date, x-amz-security-token y authorization).
export function signV4({
  method,
  url,
  headers = {},
  body = '',
  credentials,
  region,
  service,
  date = new Date(),
}) {
  const u = new URL(url);
  const stamp = amzDate(date);
  const day = stamp.slice(0, 8);
  const h = {};
  for (const [k, v] of Object.entries(headers)) h[k.toLowerCase()] = String(v);
  h.host = u.host;
  h['x-amz-date'] = stamp;
  if (credentials.sessionToken) h['x-amz-security-token'] = credentials.sessionToken;
  const names = Object.keys(h).sort();
  const canonicalHeaders = names.map((n) => `${n}:${h[n].trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const query = [...u.searchParams]
    .map(([k, v]) => [rfc3986(k), rfc3986(v)])
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonicalRequest = [
    method,
    u.pathname || '/',
    query,
    canonicalHeaders,
    signedHeaders,
    sha256(body),
  ].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonicalRequest)].join('\n');
  const key = hmac(
    hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region), service),
    'aws4_request',
  );
  const signature = crypto.createHmac('sha256', key).update(toSign, 'utf8').digest('hex');
  h.authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return h;
}

// ------------------------------------------------------------------ credenciales

export function makeCredentialProvider({
  env = process.env,
  fetchImpl = fetch,
  now = () => Date.now(),
  imds = IMDS,
} = {}) {
  if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
    const creds = {
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      sessionToken: env.AWS_SESSION_TOKEN || undefined,
    };
    return async () => creds;
  }
  let cached = null;
  return async function imdsCredentials() {
    if (cached && cached.expiresAt - now() > 5 * 60 * 1000) return cached.creds;
    const opts = (extra) => ({ redirect: 'error', signal: AbortSignal.timeout(3000), ...extra });
    const tokenRes = await fetchImpl(
      `${imds}/latest/api/token`,
      opts({ method: 'PUT', headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '21600' } }),
    );
    if (!tokenRes.ok) throw new Error(`IMDSv2 token HTTP ${tokenRes.status}`);
    const token = await tokenRes.text();
    const auth = { headers: { 'x-aws-ec2-metadata-token': token } };
    const listRes = await fetchImpl(
      `${imds}/latest/meta-data/iam/security-credentials/`,
      opts(auth),
    );
    if (!listRes.ok) throw new Error(`IMDS sin rol de instancia (HTTP ${listRes.status})`);
    const role = (await listRes.text()).split('\n')[0].trim();
    if (!/^[\w+=,.@-]{1,128}$/.test(role)) throw new Error('IMDS: nombre de rol inválido');
    const credRes = await fetchImpl(
      `${imds}/latest/meta-data/iam/security-credentials/${role}`,
      opts(auth),
    );
    if (!credRes.ok) throw new Error(`IMDS credenciales HTTP ${credRes.status}`);
    const c = await credRes.json();
    if (c.Code && c.Code !== 'Success') throw new Error(`IMDS credenciales: ${c.Code}`);
    const creds = {
      accessKeyId: c.AccessKeyId,
      secretAccessKey: c.SecretAccessKey,
      sessionToken: c.Token,
    };
    if (!creds.accessKeyId || !creds.secretAccessKey)
      throw new Error('IMDS credenciales incompletas');
    const expiresAt = Date.parse(c.Expiration);
    cached = { creds, expiresAt: Number.isFinite(expiresAt) ? expiresAt : now() + 10 * 60 * 1000 };
    return creds;
  };
}

// ------------------------------------------------------------------ cliente SQS (protocolo JSON)

export class SqsError extends Error {
  constructor(action, status, type, message) {
    super(`SQS ${action}: HTTP ${status} ${type ?? ''} ${message ?? ''}`.trim());
    Object.assign(this, { action, status, type });
  }
}

export function makeSqsClient({ queue, credentials, fetchImpl = fetch, now = () => Date.now() }) {
  return async function call(action, params = {}, { timeoutMs = 10000, signal } = {}) {
    const body = JSON.stringify({ QueueUrl: queue.url, ...params });
    const headers = signV4({
      method: 'POST',
      url: queue.endpoint,
      headers: {
        'content-type': 'application/x-amz-json-1.0',
        'x-amz-target': `AmazonSQS.${action}`,
      },
      body,
      credentials: await credentials(),
      region: queue.region,
      service: 'sqs',
      date: new Date(now()),
    });
    delete headers.host; // fetch la pone desde la URL (la misma que se firmó)
    const signals = [AbortSignal.timeout(timeoutMs), signal].filter(Boolean);
    const res = await fetchImpl(queue.endpoint, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.any(signals),
    });
    const text = await res.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    if (!res.ok) throw new SqsError(action, res.status, json.__type, json.message ?? json.Message);
    return json;
  };
}

// ------------------------------------------------------------------ procesamiento

// Convierte un lote de mensajes SQS en líneas JSONL, las escribe y devuelve qué borrar.
// Exportada para las pruebas (mapeo mensaje → JSONL sin red).
export function processMessages(messages, { sink, dedupe, queue, now = () => Date.now() }) {
  const records = [];
  const done = []; // { Id, ReceiptHandle } a borrar tras escribir
  const keys = [];
  const batchSeen = new Set();
  const stats = { written: 0, records: 0, duplicates: 0, corrupt: 0 };
  const receivedAt = new Date(now()).toISOString();
  messages.forEach((m, i) => {
    const entry = { Id: String(i), ReceiptHandle: m.ReceiptHandle };
    if (typeof m.MessageId !== 'string' || typeof m.Body !== 'string') {
      stats.corrupt += 1;
      return; // sin borrar: tras 5 recepciones va a la DLQ
    }
    if (
      m.MD5OfBody &&
      crypto.createHash('md5').update(m.Body, 'utf8').digest('hex') !== m.MD5OfBody
    ) {
      stats.corrupt += 1;
      return;
    }
    let event;
    try {
      event = JSON.parse(m.Body);
    } catch {
      event = m.Body;
    }
    const eventKey =
      typeof event === 'object' && typeof event?.id === 'string' ? `evt:${event.id}` : null;
    if (
      dedupe.has(m.MessageId) ||
      (eventKey && (dedupe.has(eventKey) || batchSeen.has(eventKey)))
    ) {
      stats.duplicates += 1;
      keys.push(m.MessageId);
      done.push(entry);
      return;
    }
    if (eventKey) batchSeen.add(eventKey);
    const recs = normalize(event, { messageId: m.MessageId, queue: queue.name, receivedAt });
    records.push(...recs);
    keys.push(m.MessageId);
    if (eventKey) keys.push(eventKey);
    done.push(entry);
    stats.written += 1;
    stats.records += recs.length;
  });
  if (records.length) sink.write(records); // si lanza, nada se borra ni se marca como visto
  for (const k of keys) dedupe.add(k);
  return { done, stats };
}

export async function pollOnce({ sqs, sink, dedupe, queue, signal, now = () => Date.now() }) {
  const res = await sqs(
    'ReceiveMessage',
    {
      MaxNumberOfMessages: 10,
      WaitTimeSeconds: 20,
      MessageSystemAttributeNames: ['ApproximateReceiveCount', 'SentTimestamp'],
    },
    { timeoutMs: 30000, signal },
  );
  const messages = Array.isArray(res.Messages) ? res.Messages : [];
  if (!messages.length) return { received: 0 };
  let result;
  try {
    result = processMessages(messages, { sink, dedupe, queue, now });
  } catch (err) {
    log('error', 'no se pudo escribir el JSONL; los mensajes vuelven a la cola', {
      error: err.message,
      messages: messages.length,
    });
    await sqs('ChangeMessageVisibilityBatch', {
      Entries: messages.map((m, i) => ({
        Id: String(i),
        ReceiptHandle: m.ReceiptHandle,
        VisibilityTimeout: 15,
      })),
    }).catch((e) => log('warn', 'ChangeMessageVisibilityBatch falló', { error: e.message }));
    throw err;
  }
  if (result.done.length) {
    const del = await sqs('DeleteMessageBatch', { Entries: result.done });
    if (Array.isArray(del.Failed) && del.Failed.length) {
      // Reaparecerán tras el timeout de visibilidad y el dedupe los descartará.
      log('warn', 'mensajes no borrados', { failed: del.Failed.length, code: del.Failed[0]?.Code });
    }
  }
  if (result.stats.written || result.stats.corrupt)
    log('info', 'lote', { received: messages.length, ...result.stats });
  return { received: messages.length, ...result.stats };
}

// ------------------------------------------------------------------ latido de salud

export const HEARTBEAT_VERSION = '2026.12.04';

/**
 * Latido periódico del poller (docs/20 «Salud por fuente»): mismo esquema que
 * `wazuh/provider-ingestion/common/qapaq_collector.heartbeat_event`, en el mismo JSONL que los
 * eventos, así su llegada prueba poller → logcollector → analysisd → indexer aunque AWS no haya
 * enviado nada. `auth` es `ok` si algún ReceiveMessage firmado respondió en el tramo y `error` si
 * todos fallaron. Sin URL de la cola, credenciales ni cuerpos.
 */
export function heartbeatRecord(totals, previous, { startedAt, now, runId }) {
  const items = totals.records - (previous?.records ?? 0);
  const polls = totals.polls - (previous?.polls ?? 0);
  const errors = totals.errors - (previous?.errors ?? 0);
  const outcome = polls > 0 ? 'ok' : errors > 0 ? 'error' : 'ok';
  return {
    qapaq: {
      vendor: 'aws',
      source: 'eventbridge',
      event_type: 'source_heartbeat',
      collected_at: now,
      heartbeat: {
        schema: 1,
        source_id: 'aws',
        run_id: runId,
        started_at: startedAt,
        finished_at: now,
        outcome,
        auth: polls > 0 ? 'ok' : errors > 0 ? 'error' : 'unknown',
        http_status_class: 'none',
        items_fetched: Math.max(0, items),
        cursor_advanced: items > 0,
        collector_version: HEARTBEAT_VERSION,
        polls,
        poll_errors: errors,
        ...(totals.lastMessageAt ? { last_message_at: totals.lastMessageAt } : {}),
      },
    },
  };
}

const runIdOf = (now) =>
  `aws-${now.replace(/[-:]/g, '').slice(0, 15)}Z-${crypto.randomBytes(3).toString('hex')}`;

// ------------------------------------------------------------------ arranque

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });

export async function run({
  sqs,
  sink,
  dedupe,
  queue,
  heartbeat,
  signal,
  heartbeatMs = 300000,
  now = () => Date.now(),
}) {
  try {
    const attrs = await sqs('GetQueueAttributes', {
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    });
    log('info', 'cola accesible', { queue: queue.name, region: queue.region, ...attrs.Attributes });
  } catch (err) {
    log('warn', 'GetQueueAttributes falló (se reintenta en el bucle)', { error: err.message });
  }
  let backoff = 1000;
  const totals = { polls: 0, errors: 0, records: 0, lastMessageAt: null };
  let previous = { ...totals };
  let startedAt = new Date(now()).toISOString();
  let nextBeat = now() + heartbeatMs;
  const beat = () => {
    if (now() < nextBeat) return;
    const at = new Date(now()).toISOString();
    try {
      sink.write([heartbeatRecord(totals, previous, { startedAt, now: at, runId: runIdOf(at) })]);
      previous = { ...totals };
      startedAt = at;
    } catch (err) {
      log('error', 'no se pudo escribir el latido', { error: err.message });
    }
    nextBeat = now() + heartbeatMs;
  };
  while (!signal.aborted) {
    try {
      const result = await pollOnce({ sqs, sink, dedupe, queue, signal });
      totals.polls += 1;
      if (result.records) {
        totals.records += result.records;
        totals.lastMessageAt = new Date(now()).toISOString();
      }
      backoff = 1000;
      if (heartbeat) fs.writeFileSync(heartbeat, new Date().toISOString());
      beat();
    } catch (err) {
      if (signal.aborted) break;
      totals.errors += 1;
      beat();
      log('error', 'error de sondeo', { error: err.message, retry_ms: backoff });
      await sleep(backoff, signal);
      backoff = Math.min(backoff * 2, 60000);
    }
  }
}

function main() {
  const queue = parseQueueUrl(process.env.QAPAQ_AWS_SQS_QUEUE_URL);
  const sink = new JsonlSink(
    process.env.QAPAQ_AWS_EVENTS_FILE ?? '/out/aws-events.jsonl',
    Number(process.env.QAPAQ_AWS_EVENTS_MAX_BYTES ?? 100 * 1024 * 1024),
  );
  const sqs = makeSqsClient({ queue, credentials: makeCredentialProvider() });
  const ctrl = new AbortController();
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => ctrl.abort());
  log('info', 'iniciando long polling', { queue: queue.name, region: queue.region });
  const heartbeatMs = Math.max(60, Number(process.env.QAPAQ_AWS_HEARTBEAT_SECONDS ?? 300)) * 1000;
  run({
    sqs,
    sink,
    dedupe: new Dedupe(),
    queue,
    heartbeat: process.env.QAPAQ_HEARTBEAT_FILE ?? '/tmp/aws-events.heartbeat',
    heartbeatMs,
    signal: ctrl.signal,
  })
    .then(() => process.exit(0))
    .catch((err) => {
      log('error', 'fin inesperado', { error: err.message });
      process.exit(1);
    });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
