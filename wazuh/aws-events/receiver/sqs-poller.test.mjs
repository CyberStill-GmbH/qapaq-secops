// node --test wazuh/aws-events/receiver/
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Dedupe, JsonlSink } from './aws-events-core.mjs';
import {
  heartbeatRecord,
  makeCredentialProvider,
  makeSqsClient,
  parseQueueUrl,
  pollOnce,
  processMessages,
  run,
  signV4,
  SqsError,
} from './sqs-poller.mjs';

const QUEUE_URL = 'https://sqs.us-east-2.amazonaws.com/170817959217/qapaq-soc-dev-aws-events';
const queue = parseQueueUrl(QUEUE_URL);

function tmpSink() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qapaq-sqs-'));
  return new JsonlSink(path.join(dir, 'aws-events.jsonl'));
}
const lines = (sink) =>
  fs.existsSync(sink.file)
    ? fs
        .readFileSync(sink.file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');
let seq = 0;
function sqsMessage(event, overrides = {}) {
  seq += 1;
  const Body = typeof event === 'string' ? event : JSON.stringify(event);
  return {
    MessageId: `m-${seq}`,
    ReceiptHandle: `rh-${seq}`,
    MD5OfBody: md5(Body),
    Body,
    ...overrides,
  };
}

const sgEvent = (id = 'evt-1', region = 'us-east-2') => ({
  version: '0',
  id,
  'detail-type': 'AWS API Call via CloudTrail',
  source: 'aws.ec2',
  account: '170817959217',
  time: '2026-12-02T10:00:00Z',
  region,
  resources: [],
  detail: {
    eventName: 'AuthorizeSecurityGroupIngress',
    eventSource: 'ec2.amazonaws.com',
    eventType: 'AwsApiCall',
    readOnly: false,
    sourceIPAddress: '198.51.100.7',
    userAgent: 'aws-cli/2',
    userIdentity: {
      type: 'AssumedRole',
      arn: 'arn:aws:sts::170817959217:assumed-role/AWSReservedSSO_SOC-PowerUser_x/soc@qapaq.pe',
      accountId: '170817959217',
      sessionContext: { sessionIssuer: { userName: 'AWSReservedSSO_SOC-PowerUser_x' } },
    },
    requestParameters: {
      groupId: 'sg-1',
      ipPermissions: { items: [{ ipRanges: { items: [{ cidrIp: '0.0.0.0/0' }] } }] },
    },
  },
});

test('URL de la cola: solo https://sqs.<región>.amazonaws.com/<cuenta>/<cola>', () => {
  assert.deepEqual(
    { region: queue.region, account: queue.account, name: queue.name, endpoint: queue.endpoint },
    {
      region: 'us-east-2',
      account: '170817959217',
      name: 'qapaq-soc-dev-aws-events',
      endpoint: 'https://sqs.us-east-2.amazonaws.com/',
    },
  );
  for (const bad of [
    '',
    undefined,
    'http://sqs.us-east-2.amazonaws.com/170817959217/q',
    'https://sqs.us-east-2.amazonaws.com.evil.example/170817959217/q',
    'https://sqs.us-east-2.amazonaws.com/1708/q',
    'https://sqs.us-east-2.amazonaws.com/170817959217/q/extra',
  ]) {
    assert.throws(() => parseQueueUrl(bad), /inválida/, String(bad));
  }
});

test('SigV4: vector de ejemplo de la documentación de AWS (IAM ListUsers)', () => {
  const h = signV4({
    method: 'GET',
    url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body: '',
    credentials: {
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    },
    region: 'us-east-1',
    service: 'iam',
    date: new Date('2015-08-30T12:36:00Z'),
  });
  assert.equal(
    h.authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7',
  );
  assert.equal(h['x-amz-date'], '20150830T123600Z');
});

test('credenciales: IMDSv2 (token PUT, rol, caché hasta 5 min antes de expirar) y AWS_* tiene prioridad', async () => {
  const calls = [];
  let t = Date.parse('2026-12-02T10:00:00Z');
  const fetchImpl = async (url, opts = {}) => {
    calls.push({
      url,
      method: opts.method ?? 'GET',
      token: opts.headers?.['x-aws-ec2-metadata-token'],
      ttl: opts.headers?.['x-aws-ec2-metadata-token-ttl-seconds'],
    });
    if (url.endsWith('/latest/api/token'))
      return { ok: true, status: 200, text: async () => 'TOKEN' };
    if (url.endsWith('/security-credentials/'))
      return { ok: true, status: 200, text: async () => 'qapaq-soc-dev-node\n' };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        Code: 'Success',
        AccessKeyId: 'ASIA1',
        SecretAccessKey: 's',
        Token: 'tok',
        Expiration: '2026-12-02T11:00:00Z',
      }),
    };
  };
  const creds = makeCredentialProvider({ env: {}, fetchImpl, now: () => t });
  assert.deepEqual(await creds(), {
    accessKeyId: 'ASIA1',
    secretAccessKey: 's',
    sessionToken: 'tok',
  });
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].ttl, '21600');
  assert.equal(
    calls[2].url,
    'http://169.254.169.254/latest/meta-data/iam/security-credentials/qapaq-soc-dev-node',
  );
  assert.ok(calls.slice(1).every((c) => c.token === 'TOKEN'));
  await creds();
  assert.equal(calls.length, 3, 'en caché');
  t = Date.parse('2026-12-02T10:56:00Z');
  await creds();
  assert.equal(calls.length, 6, 'renovadas cerca de la expiración');

  const noRole = makeCredentialProvider({
    env: {},
    fetchImpl: async (url) =>
      url.endsWith('/api/token')
        ? { ok: true, status: 200, text: async () => 'T' }
        : { ok: false, status: 404 },
  });
  await assert.rejects(noRole(), /sin rol/);

  const envCreds = makeCredentialProvider({
    env: { AWS_ACCESS_KEY_ID: 'AKIA', AWS_SECRET_ACCESS_KEY: 'x' },
    fetchImpl: () => assert.fail('no IMDS'),
  });
  assert.equal((await envCreds()).accessKeyId, 'AKIA');
});

test('cliente SQS: protocolo JSON firmado y errores tipados', async () => {
  let seen;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, status: 200, text: async () => '{"Messages":[]}' };
  };
  const sqs = makeSqsClient({
    queue,
    credentials: async () => ({ accessKeyId: 'ASIA1', secretAccessKey: 's', sessionToken: 'tok' }),
    fetchImpl,
  });
  assert.deepEqual(await sqs('ReceiveMessage', { MaxNumberOfMessages: 10 }), { Messages: [] });
  assert.equal(seen.url, 'https://sqs.us-east-2.amazonaws.com/');
  assert.equal(seen.opts.headers['x-amz-target'], 'AmazonSQS.ReceiveMessage');
  assert.equal(seen.opts.headers['content-type'], 'application/x-amz-json-1.0');
  assert.equal(seen.opts.headers['x-amz-security-token'], 'tok');
  assert.equal(seen.opts.headers.host, undefined);
  assert.match(
    seen.opts.headers.authorization,
    /^AWS4-HMAC-SHA256 Credential=ASIA1\/\d{8}\/us-east-2\/sqs\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token;x-amz-target, Signature=[0-9a-f]{64}$/,
  );
  assert.deepEqual(JSON.parse(seen.opts.body), { QueueUrl: QUEUE_URL, MaxNumberOfMessages: 10 });

  const denied = makeSqsClient({
    queue,
    credentials: async () => ({ accessKeyId: 'a', secretAccessKey: 'b' }),
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      text: async () =>
        '{"__type":"com.amazon.coral.service#AccessDeniedException","message":"no"}',
    }),
  });
  await assert.rejects(
    denied('ReceiveMessage'),
    (err) => err instanceof SqsError && err.status === 400 && /AccessDenied/.test(err.message),
  );
});

test('mensaje SQS → una línea JSONL con el formato del receptor (qapaq.*, aws.*)', () => {
  const sink = tmpSink();
  const dedupe = new Dedupe();
  const msg = sqsMessage(sgEvent());
  const { done, stats } = processMessages([msg], {
    sink,
    dedupe,
    queue,
    now: () => Date.parse('2026-12-02T10:00:05Z'),
  });
  assert.deepEqual(done, [{ Id: '0', ReceiptHandle: msg.ReceiptHandle }]);
  assert.deepEqual(stats, { written: 1, records: 1, duplicates: 0, corrupt: 0 });
  const [line] = lines(sink);
  assert.deepEqual(line.qapaq, {
    vendor: 'aws',
    source: 'eventbridge',
    event_type: 'cloudtrail_api',
    collected_at: '2026-12-02T10:00:05.000Z',
    sqs_message_id: msg.MessageId,
    sqs_queue: 'qapaq-soc-dev-aws-events',
  });
  assert.equal(line.aws.event_name, 'AuthorizeSecurityGroupIngress');
  assert.equal(line.aws.region, 'us-east-2');
  assert.equal(line.aws.event_id, 'evt-1');
  assert.equal(line.aws.open_to_world, 'true');
  assert.equal(line.aws.principal, 'AWSReservedSSO_SOC-PowerUser_x/soc@qapaq.pe');
});

test('dedupe por MessageId y por id del evento (en el lote y entre lotes); los duplicados se borran', () => {
  const sink = tmpSink();
  const dedupe = new Dedupe();
  const a = sqsMessage(sgEvent('evt-dup'));
  const b = sqsMessage(sgEvent('evt-dup')); // misma regla x2 (p. ej. root + identity)
  const first = processMessages([a, b], { sink, dedupe, queue });
  assert.equal(first.done.length, 2);
  assert.equal(first.stats.duplicates, 1);
  const again = processMessages([{ ...a, ReceiptHandle: 'rh-again' }], { sink, dedupe, queue });
  assert.deepEqual(again.done, [{ Id: '0', ReceiptHandle: 'rh-again' }]);
  assert.equal(again.stats.duplicates, 1);
  assert.equal(lines(sink).length, 1);
});

test('cuerpo no JSON → evento other; MD5 incorrecto o mensaje incompleto no se borra (va a la DLQ)', () => {
  const sink = tmpSink();
  const bad = sqsMessage(sgEvent('evt-x'), { MD5OfBody: '0'.repeat(32) });
  const noBody = { MessageId: 'm-nobody', ReceiptHandle: 'rh-nobody' };
  const text = sqsMessage('texto plano');
  const { done, stats } = processMessages([bad, noBody, text], {
    sink,
    dedupe: new Dedupe(),
    queue,
  });
  assert.deepEqual(
    done.map((d) => d.ReceiptHandle),
    [text.ReceiptHandle],
  );
  assert.equal(stats.corrupt, 2);
  const [line] = lines(sink);
  assert.equal(line.qapaq.event_type, 'other');
  assert.equal(line.aws.raw, 'texto plano');
});

test('pollOnce: long polling 20 s / 10 mensajes, borra solo después de escribir', async () => {
  const sink = tmpSink();
  const calls = [];
  const m1 = sqsMessage(sgEvent('evt-p1'));
  const m2 = sqsMessage(sgEvent('evt-p2', 'eu-west-1'));
  const sqs = async (action, params) => {
    calls.push({ action, params, linesAtCall: lines(sink).length });
    if (action === 'ReceiveMessage') return { Messages: [m1, m2] };
    if (action === 'DeleteMessageBatch')
      return { Successful: params.Entries.map((e) => ({ Id: e.Id })) };
    throw new Error(action);
  };
  const r = await pollOnce({ sqs, sink, dedupe: new Dedupe(), queue });
  assert.equal(r.received, 2);
  assert.equal(calls[0].params.WaitTimeSeconds, 20);
  assert.equal(calls[0].params.MaxNumberOfMessages, 10);
  assert.equal(calls[1].action, 'DeleteMessageBatch');
  assert.equal(calls[1].linesAtCall, 2, 'JSONL escrito antes de borrar');
  assert.deepEqual(
    calls[1].params.Entries.map((e) => e.ReceiptHandle),
    [m1.ReceiptHandle, m2.ReceiptHandle],
  );

  const empty = await pollOnce({ sqs: async () => ({}), sink, dedupe: new Dedupe(), queue });
  assert.equal(empty.received, 0);
});

test('pollOnce: si la escritura falla no borra, devuelve los mensajes a la cola y no los marca como vistos', async () => {
  const calls = [];
  const m = sqsMessage(sgEvent('evt-fail'));
  const dedupe = new Dedupe();
  const sink = {
    write: () => {
      throw new Error('disco lleno');
    },
  };
  const sqs = async (action, params) => {
    calls.push({ action, params });
    return action === 'ReceiveMessage' ? { Messages: [m] } : {};
  };
  await assert.rejects(pollOnce({ sqs, sink, dedupe, queue }), /disco lleno/);
  assert.deepEqual(
    calls.map((c) => c.action),
    ['ReceiveMessage', 'ChangeMessageVisibilityBatch'],
  );
  assert.equal(calls[1].params.Entries[0].ReceiptHandle, m.ReceiptHandle);
  assert.ok(!dedupe.has(m.MessageId) && !dedupe.has('evt:evt-fail'));
});

test('latido de salud: registros y sondeos del tramo, sin URL de la cola ni cuerpos', async () => {
  const empty = heartbeatRecord({ polls: 0, errors: 0, records: 0, lastMessageAt: null }, null, {
    startedAt: 'a',
    now: 'b',
    runId: 'aws-x',
  });
  assert.equal(empty.qapaq.event_type, 'source_heartbeat');
  assert.equal(empty.qapaq.heartbeat.source_id, 'aws');
  assert.equal(empty.qapaq.heartbeat.auth, 'unknown');
  const failing = heartbeatRecord({ polls: 0, errors: 3, records: 0, lastMessageAt: null }, null, {
    startedAt: 'a',
    now: 'b',
    runId: 'aws-x',
  }).qapaq.heartbeat;
  assert.equal(failing.outcome, 'error');
  assert.equal(failing.auth, 'error');

  const sink = tmpSink();
  const ctrl = new AbortController();
  let clock = Date.parse('2026-12-04T10:00:00Z');
  let calls = 0;
  const sqs = async (action) => {
    if (action === 'GetQueueAttributes') return { Attributes: {} };
    if (action === 'DeleteMessageBatch') return {};
    calls += 1;
    clock += 200000;
    if (calls === 1) return { Messages: [sqsMessage(sgEvent('hb-1'))] };
    ctrl.abort();
    return {};
  };
  await run({
    sqs,
    sink,
    dedupe: new Dedupe(),
    queue,
    signal: ctrl.signal,
    heartbeatMs: 300000,
    now: () => clock,
  });
  const out = lines(sink);
  const beats = out.filter((line) => line.qapaq?.event_type === 'source_heartbeat');
  assert.equal(beats.length, 1);
  assert.equal(beats[0].qapaq.heartbeat.items_fetched, 1);
  assert.equal(beats[0].qapaq.heartbeat.polls, 2);
  assert.ok(beats[0].qapaq.heartbeat.last_message_at);
  assert.ok(!JSON.stringify(beats[0]).includes(QUEUE_URL));
});
