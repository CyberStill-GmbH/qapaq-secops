// node --test wazuh/aws-events/receiver/
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { DAY_MS, managedBlock, NIGHT_MS, rateBlock, wafRecord } from '../tests/waf-samples.mjs';
import { Dedupe, JsonlSink } from './aws-events-core.mjs';
import { parseQueueUrl } from './sqs-poller.mjs';
import {
  classify,
  decodeTwice,
  isFlagged,
  limaClock,
  normalizeWaf,
  parseWafLogFile,
} from './waf-logs-core.mjs';
import {
  makeS3Getter,
  pollWafOnce,
  processWafMessages,
  s3ObjectsFromMessage,
} from './waf-s3-poller.mjs';

const queue = parseQueueUrl(
  'https://sqs.us-east-2.amazonaws.com/170817959217/qapaq-soc-dev-waf-logs',
);
const BUCKET = 'aws-waf-logs-qapaq-soc-dev-170817959217';
const KEY =
  'AWSLogs/170817959217/WAFLogs/us-east-2/qapaq-soc-dev-alb/2026/12/04/03/15/170817959217_waflogs_us-east-2_qapaq-soc-dev-alb_20261204T0315Z_abc.log.gz';

function tmpSink() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qapaq-waf-'));
  return new JsonlSink(path.join(dir, 'aws-waf.jsonl'));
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
function notification(key = KEY, { bucket = BUCKET, etag = 'e1' } = {}) {
  seq += 1;
  const Body = JSON.stringify({
    Records: [
      {
        eventSource: 'aws:s3',
        eventName: 'ObjectCreated:Put',
        awsRegion: 'us-east-2',
        s3: { bucket: { name: bucket }, object: { key, size: 10, eTag: etag } },
      },
    ],
  });
  return { MessageId: `n-${seq}`, ReceiptHandle: `rh-${seq}`, MD5OfBody: md5(Body), Body };
}
const gz = (records) => zlib.gzipSync(records.map((r) => JSON.stringify(r)).join('\n'));

test('clasifica por etiqueta del WAF y por patrón en lo permitido', () => {
  assert.equal(
    classify(
      managedBlock(
        'AWSManagedRulesCommonRuleSet',
        'CrossSiteScripting_QUERYARGUMENTS',
        'core-rule-set',
      ),
    ).primary,
    'xss',
  );
  assert.equal(
    classify(
      managedBlock('AWSManagedRulesKnownBadInputsRuleSet', 'Log4JRCE_HEADER', 'known-bad-inputs'),
    ).primary,
    'rce',
  );
  assert.equal(
    classify(
      managedBlock(
        'AWSManagedRulesCommonRuleSet',
        'EC2MetaDataSSRF_QUERYARGUMENTS',
        'core-rule-set',
      ),
    ).primary,
    'ssrf',
  );
  assert.equal(
    classify(managedBlock('AWSManagedRulesCommonRuleSet', 'GenericLFI_URIPATH', 'core-rule-set'))
      .primary,
    'lfi',
  );
  assert.equal(
    classify(
      managedBlock(
        'AWSManagedRulesAmazonIpReputationList',
        'AWSManagedIPReputationList',
        'amazon-ip-list',
      ),
    ).primary,
    'ip_reputation',
  );
  assert.equal(classify(rateBlock()).primary, 'rate_limit');
  const sqli = classify(
    wafRecord({ uri: '/api/items', args: 'id=1%27%20UNION%20SELECT%20password%20FROM%20users--' }),
  );
  assert.deepEqual([sqli.primary, sqli.origin], ['sqli', 'pattern']);
  assert.equal(classify(wafRecord({ uri: '/.env' })).primary, 'sensitive_path');
  assert.equal(classify(wafRecord({ uri: '/', ua: 'sqlmap/1.8' })).primary, 'scanner');
  assert.equal(classify(wafRecord({ uri: '/app/qapaq-alerts', args: 'q=select' })).primary, '');
  assert.equal(classify(wafRecord({ action: 'BLOCK', terminatingRuleId: 'x' })).primary, 'other');
  // El tamaño del cuerpo en COUNT (excepción del dashboard) no es un ataque por sí solo.
  const counted = wafRecord({
    ruleGroupList: [
      {
        ruleGroupId: 'AWS#AWSManagedRulesCommonRuleSet',
        nonTerminatingMatchingRules: [{ ruleId: 'SizeRestrictions_BODY', action: 'COUNT' }],
      },
    ],
  });
  assert.equal(classify(counted).primary, 'size');
});

test('ruido: lo permitido sin señal no se reenvía; lo contado, bloqueado o sospechoso sí', () => {
  assert.equal(isFlagged(wafRecord({ uri: '/app/qapaq-alerts' })), false);
  assert.equal(isFlagged(wafRecord({ uri: '/.git/config' })), true);
  assert.equal(
    isFlagged(managedBlock('AWSManagedRulesCommonRuleSet', 'NoUserAgent_HEADER', 'core-rule-set')),
    true,
  );
  assert.equal(
    isFlagged(wafRecord({ labels: ['awswaf:managed:aws:core-rule-set:SizeRestrictions_Body'] })),
    true,
  );
});

test('hora de Lima y ventana nocturna [20:00, 08:00)', () => {
  assert.deepEqual(limaClock(NIGHT_MS), {
    hour: '22',
    night: 'true',
    local: '2026-12-03T22:15:00-05:00',
  });
  assert.equal(limaClock(DAY_MS).night, 'false');
  assert.equal(limaClock(Date.parse('2026-12-04T13:00:00Z')).night, 'false'); // 08:00 Lima
  assert.equal(limaClock(Date.parse('2026-12-04T12:59:00Z')).night, 'true'); // 07:59 Lima
  assert.equal(limaClock(Date.parse('2026-12-04T01:00:00Z')).night, 'true'); // 20:00 Lima
});

test('normaliza a campos planos sin cabeceras sensibles', () => {
  const rec = normalizeWaf(
    wafRecord({ uri: '/api/x', args: 'u=%253Cscript%253Ealert(1)', ts: NIGHT_MS }),
    { messageId: 'n-1', queue: 'q', bucket: BUCKET, key: KEY },
  );
  assert.equal(rec.qapaq.vendor, 'aws');
  assert.equal(rec.qapaq.source, 'waf');
  assert.equal(rec.awswaf.attack_class, 'xss');
  assert.equal(rec.awswaf.outcome, 'allowed');
  assert.equal(rec.awswaf.night, 'true');
  assert.equal(rec.awswaf.web_acl, 'qapaq-soc-dev-alb');
  assert.equal(rec.awswaf.client_ip, '203.0.113.10');
  assert.match(rec.awswaf.request_target, /<script>alert\(1\)/);
  const text = JSON.stringify(rec);
  assert.doesNotMatch(text, /REDACTED|authorization|cookie/i);
  assert.equal(decodeTwice('%252e%252e%252f'), '../');
});

test('parseWafLogFile cuenta líneas, descartes e inválidas; forward=all lo reenvía todo', () => {
  const text = [wafRecord({ uri: '/' }), wafRecord({ uri: '/wp-login.php' }), 'no-json', { foo: 1 }]
    .map((r) => (typeof r === 'string' ? r : JSON.stringify(r)))
    .join('\n');
  const flagged = parseWafLogFile(text);
  assert.deepEqual(flagged.stats, { lines: 4, forwarded: 1, dropped: 1, invalid: 2 });
  assert.equal(parseWafLogFile(text, {}, { forward: 'all' }).records.length, 2);
});

test('notificaciones S3: prefijo, bucket autorizado y evento de prueba', () => {
  assert.deepEqual(s3ObjectsFromMessage(JSON.stringify({ Event: 's3:TestEvent' })), []);
  const [o] = s3ObjectsFromMessage(notification().Body, { expectedBucket: BUCKET });
  assert.equal(o.key, KEY);
  assert.throws(
    () => s3ObjectsFromMessage(notification(KEY, { bucket: 'otro-bucket' }).Body),
    /bucket no autorizado/,
  );
  assert.throws(
    () =>
      s3ObjectsFromMessage(notification(KEY, { bucket: 'aws-waf-logs-ajeno' }).Body, {
        expectedBucket: BUCKET,
      }),
    /bucket no autorizado/,
  );
  assert.throws(() => s3ObjectsFromMessage(notification('otra/ruta.gz').Body), /AWSLogs/);
});

test('escribe y después borra; dedupe por objeto; un error devuelve el mensaje a la cola', async () => {
  const sink = tmpSink();
  const dedupe = new Dedupe();
  const body = gz([
    wafRecord({ uri: '/' }),
    wafRecord({ uri: '/.env', ts: NIGHT_MS }),
    managedBlock('AWSManagedRulesCommonRuleSet', 'GenericLFI_QUERYARGUMENTS', 'core-rule-set'),
  ]);
  const getObject = async (bucket, key) => {
    if (key.includes('roto')) throw new Error('HTTP 403');
    assert.equal(bucket, BUCKET);
    return body;
  };
  const m1 = notification();
  const m2 = notification(KEY); // misma clave/etag: duplicado de S3
  const m3 = notification('AWSLogs/170817959217/WAFLogs/us-east-2/roto.log.gz', { etag: 'e9' });
  const r = await processWafMessages([m1, m2, m3], {
    getObject,
    sink,
    dedupe,
    queue,
    expectedBucket: BUCKET,
  });
  assert.deepEqual(
    r.done.map((e) => e.Id),
    ['0', '1'],
  );
  assert.deepEqual(
    r.failed.map((e) => e.Id),
    ['2'],
  );
  assert.equal(r.stats.forwarded, 2);
  assert.equal(r.stats.dropped, 1);
  assert.equal(r.stats.duplicates, 1);
  const out = lines(sink);
  assert.deepEqual(
    out.map((l) => l.awswaf.attack_class),
    ['sensitive_path', 'lfi'],
  );
  assert.equal(out[0].qapaq.s3_object, `${BUCKET}/${KEY}`);
});

test('si la escritura falla no se borra nada', async () => {
  const sink = {
    write() {
      throw new Error('disco lleno');
    },
  };
  const getObject = async () => gz([wafRecord({ uri: '/.env' })]);
  const r = await processWafMessages([notification()], {
    getObject,
    sink,
    dedupe: new Dedupe(),
    queue,
  });
  assert.equal(r.done.length, 0);
  assert.equal(r.failed.length, 1);
});

test('pollWafOnce: borra lo hecho y devuelve visibilidad a lo fallido', async () => {
  const calls = [];
  const m = notification();
  const sqs = async (action, params) => {
    calls.push([action, params]);
    if (action === 'ReceiveMessage')
      return { Messages: [m, { ...notification(), Body: 'x', MD5OfBody: md5('x') }] };
    return {};
  };
  const sink = tmpSink();
  await pollWafOnce({
    sqs,
    getObject: async () => gz([wafRecord({ uri: '/.env' })]),
    sink,
    dedupe: new Dedupe(),
    queue,
  });
  const names = calls.map(([a]) => a);
  assert.deepEqual(names, ['ReceiveMessage', 'ChangeMessageVisibilityBatch', 'DeleteMessageBatch']);
  assert.equal(calls[2][1].Entries.length, 1);
  assert.equal(calls[1][1].Entries[0].VisibilityTimeout, 30);
});

test('GetObject firmado con SigV4 para s3 y clave codificada', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return new Response(gz([wafRecord()]), { status: 200 });
  };
  const getObject = makeS3Getter({
    region: 'us-east-2',
    credentials: async () => ({
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'secret',
      sessionToken: 'tok',
    }),
    fetchImpl,
    now: () => Date.parse('2026-12-04T03:15:00Z'),
  });
  const buf = await getObject(BUCKET, 'AWSLogs/170817959217/WAFLogs/a b.log.gz');
  assert.ok(buf.length > 0);
  assert.equal(
    seen.url,
    `https://${BUCKET}.s3.us-east-2.amazonaws.com/AWSLogs/170817959217/WAFLogs/a%20b.log.gz`,
  );
  assert.match(
    seen.init.headers.authorization,
    /Credential=AKIDEXAMPLE\/20261204\/us-east-2\/s3\/aws4_request/,
  );
  assert.match(
    seen.init.headers.authorization,
    /SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token/,
  );
  assert.equal(seen.init.headers['x-amz-security-token'], 'tok');
  const denied = makeS3Getter({
    region: 'us-east-2',
    credentials: async () => ({ accessKeyId: 'a', secretAccessKey: 'b' }),
    fetchImpl: async () => new Response('', { status: 403 }),
  });
  await assert.rejects(denied(BUCKET, 'AWSLogs/x'), /HTTP 403/);
});
