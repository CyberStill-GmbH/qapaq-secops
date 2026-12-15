// node --test wazuh/aws-events/receiver/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Dedupe, fit, guardDutyLabel, JsonlSink, normalize } from './aws-events-core.mjs';

function tmpSink() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qapaq-aws-events-'));
  return new JsonlSink(path.join(dir, 'aws-events.jsonl'));
}

const lines = (sink) =>
  fs.existsSync(sink.file) ? fs.readFileSync(sink.file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];

test('normaliza consola, root, GuardDuty y Security Hub', () => {
  const [login] = normalize({
    'detail-type': 'AWS Console Sign In via CloudTrail',
    source: 'aws.signin',
    region: 'us-east-1',
    account: '061098277310',
    detail: {
      eventName: 'ConsoleLogin',
      eventSource: 'signin.amazonaws.com',
      sourceIPAddress: '203.0.113.9',
      userIdentity: { type: 'Root', arn: 'arn:aws:iam::061098277310:root' },
      responseElements: { ConsoleLogin: 'Failure' },
      additionalEventData: { MFAUsed: 'No' },
    },
  });
  assert.equal(login.qapaq.event_type, 'console_signin');
  assert.equal(login.aws.principal, 'root');
  assert.equal(login.aws.console_login, 'Failure');
  assert.equal(login.aws.mfa_used, 'No');

  const [gd] = normalize({
    'detail-type': 'GuardDuty Finding',
    source: 'aws.guardduty',
    detail: { id: 'f1', type: 'UnauthorizedAccess:EC2/SSHBruteForce', severity: 8, title: 't', resource: { resourceType: 'Instance' } },
  });
  assert.equal(gd.qapaq.event_type, 'guardduty_finding');
  assert.equal(gd.aws.finding.severity_label, 'HIGH');
  assert.deepEqual([1, 4, 6.9, 7, 8.9, 9].map(guardDutyLabel), ['LOW', 'MEDIUM', 'MEDIUM', 'HIGH', 'HIGH', 'CRITICAL']);

  const sh = normalize({
    'detail-type': 'Security Hub Findings - Imported',
    source: 'aws.securityhub',
    detail: { findings: [{ Id: 'a', Title: 'x', Severity: { Label: 'CRITICAL' } }, { Id: 'b', Severity: { Label: 'MEDIUM' } }] },
  });
  assert.equal(sh.length, 2);
  assert.equal(sh[0].aws.finding.severity_label, 'CRITICAL');
});

test('líneas grandes se recortan bajo el límite de Wazuh', () => {
  const rec = fit({ qapaq: {}, aws: { request_parameters: 'x'.repeat(70000), response_elements: 'y'.repeat(9000) } });
  assert.ok(Buffer.byteLength(JSON.stringify(rec)) < 60000);
  assert.equal(rec.aws.truncated, 'true');
});

test('Dedupe acotado y rotación del JSONL', () => {
  const d = new Dedupe(2);
  d.add('a');
  d.add('b');
  d.add('c');
  assert.ok(!d.has('a') && d.has('c'));
  const sink = tmpSink();
  sink.maxBytes = 10;
  sink.write([{ a: 'x'.repeat(20) }]);
  sink.write([{ b: 1 }]);
  assert.ok(fs.existsSync(`${sink.file}.1`));
  assert.equal(lines(sink).length, 1);
});
