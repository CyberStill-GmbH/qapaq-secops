#!/usr/bin/env node
// QAPAQ SecOps · poller de logs de AWS WAF: SQS (notificaciones S3) → GetObject → JSONL para Wazuh.
//
// WAFv2 entrega cada ~5 min un .log.gz en el bucket aws-waf-logs-<name>-<cuenta>; S3 avisa a la cola
// <name>-waf-logs y este servicio hace long polling SALIENTE (sin puerto, dominio ni certificado públicos) con el
// rol de instancia del nodo (IMDSv2), descarga el objeto, lo descomprime y escribe una línea JSON por petición
// marcada (waf-logs-core.mjs) en /var/ossec/logs/qapaq-collectors/aws/aws-waf.jsonl (<localfile log_format="json">).
// Terraform: infra/aws-poweruser/waf-logging.tf · reglas: detections/aws-waf · diseño: docs/28-aws-waf-y-dns.md.
//
// Controles:
//   - QAPAQ_AWS_WAF_SQS_QUEUE_URL (https://sqs.<región>.amazonaws.com/<cuenta>/<cola>) y QAPAQ_AWS_WAF_BUCKET
//     (opcional; si está, solo se leen objetos de ese bucket). Siempre se exige el prefijo aws-waf-logs-.
//   - Reutiliza la firma SigV4, las credenciales IMDSv2 y el cliente SQS del poller aws-events (sin dependencias npm).
//   - Borra el mensaje SOLO después de escribir el JSONL; si la descarga o la escritura fallan, el mensaje vuelve a la
//     cola y tras 5 recepciones SQS lo pasa a la DLQ (el objeto sigue en S3).
//   - Dedupe por MessageId y por bucket/clave/etag (S3 puede notificar dos veces).
//   - Tope de tamaño comprimido y descomprimido; nunca registra el contenido de los logs ni las credenciales.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { Dedupe, JsonlSink, log } from './aws-events-core.mjs';
import { makeCredentialProvider, makeSqsClient, parseQueueUrl, signV4 } from './sqs-poller.mjs';
import { parseWafLogFile } from './waf-logs-core.mjs';

const BUCKET_RE = /^aws-waf-logs-[a-z0-9][a-z0-9.-]{0,48}$/;
const EMPTY_SHA256 = crypto.createHash('sha256').update('').digest('hex');
const s3Path = (key) =>
  key
    .split('/')
    .map((seg) =>
      encodeURIComponent(seg).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join('/');

export class S3Error extends Error {
  constructor(status, key) {
    super(`S3 GetObject: HTTP ${status} (${key.length > 80 ? `…${key.slice(-80)}` : key})`);
    this.status = status;
  }
}

// Cliente mínimo de GetObject (virtual-hosted style) con la misma firma SigV4 del poller SQS.
export function makeS3Getter({
  region,
  credentials,
  fetchImpl = fetch,
  now = () => Date.now(),
  maxBytes = 64 * 1024 * 1024,
}) {
  return async function getObject(bucket, key, { timeoutMs = 60000 } = {}) {
    const url = `https://${bucket}.s3.${region}.amazonaws.com/${s3Path(key)}`;
    const headers = signV4({
      method: 'GET',
      url,
      headers: { 'x-amz-content-sha256': EMPTY_SHA256 },
      body: '',
      credentials: await credentials(),
      region,
      service: 's3',
      date: new Date(now()),
    });
    delete headers.host;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new S3Error(res.status, key);
    const declared = Number(res.headers?.get?.('content-length') ?? 0);
    if (declared > maxBytes) throw new Error(`objeto demasiado grande (${declared} bytes)`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`objeto demasiado grande (${buf.length} bytes)`);
    return buf;
  };
}

export function gunzipLimited(buf, maxBytes = 512 * 1024 * 1024) {
  const isGzip = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  return (isGzip ? zlib.gunzipSync(buf, { maxOutputLength: maxBytes }) : buf).toString('utf8');
}

// Extrae los objetos creados de una notificación S3. Devuelve [] para s3:TestEvent y para mensajes ajenos.
export function s3ObjectsFromMessage(body, { expectedBucket } = {}) {
  let event;
  try {
    event = JSON.parse(body);
  } catch {
    throw new Error('mensaje SQS no es JSON');
  }
  if (event?.Event === 's3:TestEvent') return [];
  const out = [];
  for (const r of Array.isArray(event?.Records) ? event.Records : []) {
    if (r?.eventSource !== 'aws:s3' || !String(r?.eventName ?? '').startsWith('ObjectCreated:'))
      continue;
    const bucket = r.s3?.bucket?.name;
    const rawKey = r.s3?.object?.key;
    if (typeof bucket !== 'string' || typeof rawKey !== 'string') continue;
    if (!BUCKET_RE.test(bucket) || (expectedBucket && bucket !== expectedBucket)) {
      throw new Error('bucket no autorizado en la notificación');
    }
    const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    if (!key.startsWith('AWSLogs/') || key.includes('..'))
      throw new Error('clave fuera del prefijo AWSLogs/');
    out.push({
      bucket,
      key,
      region: r.awsRegion,
      etag: r.s3.object.eTag ?? '',
      size: Number(r.s3.object.size ?? 0),
    });
  }
  return out;
}

// Procesa un lote de mensajes. Exportada para las pruebas (sin red: getObject y sink inyectados).
export async function processWafMessages(
  messages,
  { getObject, sink, dedupe, queue, expectedBucket, forward = 'flagged', now = () => Date.now() },
) {
  const done = [];
  const failed = [];
  const stats = {
    objects: 0,
    lines: 0,
    forwarded: 0,
    dropped: 0,
    invalid: 0,
    duplicates: 0,
    errors: 0,
  };
  const receivedAt = new Date(now()).toISOString();
  for (const [i, m] of messages.entries()) {
    const entry = { Id: String(i), ReceiptHandle: m.ReceiptHandle };
    if (typeof m.MessageId !== 'string' || typeof m.Body !== 'string') {
      stats.errors += 1;
      failed.push(entry);
      continue;
    }
    if (
      m.MD5OfBody &&
      crypto.createHash('md5').update(m.Body, 'utf8').digest('hex') !== m.MD5OfBody
    ) {
      stats.errors += 1;
      failed.push(entry);
      continue;
    }
    if (dedupe.has(m.MessageId)) {
      stats.duplicates += 1;
      done.push(entry);
      continue;
    }
    try {
      const objects = s3ObjectsFromMessage(m.Body, { expectedBucket });
      const records = [];
      const keys = [];
      for (const o of objects) {
        const objKey = `s3:${o.bucket}/${o.key}#${o.etag}`;
        if (dedupe.has(objKey)) {
          stats.duplicates += 1;
          continue;
        }
        const text = gunzipLimited(await getObject(o.bucket, o.key));
        const parsed = parseWafLogFile(
          text,
          { messageId: m.MessageId, queue: queue.name, receivedAt, bucket: o.bucket, key: o.key },
          { forward },
        );
        records.push(...parsed.records);
        keys.push(objKey);
        stats.objects += 1;
        for (const k of ['lines', 'forwarded', 'dropped', 'invalid']) stats[k] += parsed.stats[k];
      }
      if (records.length) sink.write(records); // si lanza, el mensaje no se borra ni se marca como visto
      for (const k of [m.MessageId, ...keys]) dedupe.add(k);
      done.push(entry);
    } catch (err) {
      stats.errors += 1;
      failed.push(entry);
      log('warn', 'notificación no procesada; vuelve a la cola', { error: err.message });
    }
  }
  return { done, failed, stats };
}

export async function pollWafOnce({
  sqs,
  getObject,
  sink,
  dedupe,
  queue,
  expectedBucket,
  forward,
  signal,
  now = () => Date.now(),
}) {
  const res = await sqs(
    'ReceiveMessage',
    {
      MaxNumberOfMessages: 10,
      WaitTimeSeconds: 20,
      MessageSystemAttributeNames: ['ApproximateReceiveCount'],
    },
    { timeoutMs: 30000, signal },
  );
  const messages = Array.isArray(res.Messages) ? res.Messages : [];
  if (!messages.length) return { received: 0 };
  const result = await processWafMessages(messages, {
    getObject,
    sink,
    dedupe,
    queue,
    expectedBucket,
    forward,
    now,
  });
  if (result.failed.length) {
    await sqs('ChangeMessageVisibilityBatch', {
      Entries: result.failed.map((e) => ({ ...e, VisibilityTimeout: 30 })),
    }).catch((e) => log('warn', 'ChangeMessageVisibilityBatch falló', { error: e.message }));
  }
  if (result.done.length) {
    const del = await sqs('DeleteMessageBatch', { Entries: result.done });
    if (Array.isArray(del.Failed) && del.Failed.length)
      log('warn', 'mensajes no borrados', { failed: del.Failed.length, code: del.Failed[0]?.Code });
  }
  log('info', 'lote waf', { received: messages.length, ...result.stats });
  return { received: messages.length, ...result.stats };
}

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });

export async function runWaf({ heartbeat, signal, ...ctx }) {
  let backoff = 1000;
  while (!signal.aborted) {
    try {
      await pollWafOnce({ ...ctx, signal });
      backoff = 1000;
      if (heartbeat) fs.writeFileSync(heartbeat, new Date().toISOString());
    } catch (err) {
      if (signal.aborted) break;
      log('error', 'error de sondeo waf', { error: err.message, retry_ms: backoff });
      await sleep(backoff, signal);
      backoff = Math.min(backoff * 2, 60000);
    }
  }
}

function main() {
  let queue;
  try {
    queue = parseQueueUrl(process.env.QAPAQ_AWS_WAF_SQS_QUEUE_URL);
  } catch {
    throw new Error(
      'QAPAQ_AWS_WAF_SQS_QUEUE_URL inválida (https://sqs.<región>.amazonaws.com/<cuenta>/<cola>)',
    );
  }
  const expectedBucket = process.env.QAPAQ_AWS_WAF_BUCKET || undefined;
  if (expectedBucket && !BUCKET_RE.test(expectedBucket))
    throw new Error('QAPAQ_AWS_WAF_BUCKET debe empezar por aws-waf-logs-');
  const forward = process.env.QAPAQ_AWS_WAF_FORWARD === 'all' ? 'all' : 'flagged';
  const credentials = makeCredentialProvider();
  const sink = new JsonlSink(
    process.env.QAPAQ_AWS_WAF_FILE ?? '/out/aws-waf.jsonl',
    Number(process.env.QAPAQ_AWS_WAF_MAX_BYTES ?? 200 * 1024 * 1024),
  );
  const sqs = makeSqsClient({ queue, credentials });
  const getObject = makeS3Getter({ region: queue.region, credentials });
  const ctrl = new AbortController();
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => ctrl.abort());
  log('info', 'iniciando long polling waf', { queue: queue.name, region: queue.region, forward });
  runWaf({
    sqs,
    getObject,
    sink,
    dedupe: new Dedupe(),
    queue,
    expectedBucket,
    forward,
    heartbeat: process.env.QAPAQ_HEARTBEAT_FILE ?? '/tmp/aws-waf.heartbeat',
    signal: ctrl.signal,
  })
    .then(() => process.exit(0))
    .catch((err) => {
      log('error', 'fin inesperado', { error: err.message });
      process.exit(1);
    });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
