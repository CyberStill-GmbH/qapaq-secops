// Registros sintéticos de AWS WAF (formato de log de WAFv2) para las pruebas del poller y los casos de
// wazuh-logtest. IPs RFC 5737, host .example, cuenta 170817959217 (QAPAQ, us-east-2).
export const ACCOUNT = '170817959217';
export const WEB_ACL_ARN = `arn:aws:wafv2:us-east-2:${ACCOUNT}:regional/webacl/qapaq-soc-dev-alb/0b1c2d3e-0000-4000-8000-000000000001`;
// 2026-12-04 03:15 UTC = 2026-12-03 22:15 en Lima (noche) · 2026-12-04 15:15 UTC = 10:15 en Lima (día)
export const NIGHT_MS = Date.parse('2026-12-04T03:15:00Z');
export const DAY_MS = Date.parse('2026-12-04T15:15:00Z');

let seq = 0;
export function wafRecord({
  ip = '203.0.113.10',
  uri = '/',
  args = '',
  method = 'GET',
  action = 'ALLOW',
  ts = DAY_MS,
  ua = 'Mozilla/5.0 (X11; Linux x86_64)',
  host = 'app.jappi.example',
  terminatingRuleId = 'Default_Action',
  terminatingRuleType = 'REGULAR',
  ruleGroupList = [],
  labels = [],
  nonTerminatingMatchingRules = [],
  terminatingRuleMatchDetails = [],
  rateBasedRuleList = [],
} = {}) {
  seq += 1;
  return {
    timestamp: ts + seq,
    formatVersion: 1,
    webaclId: WEB_ACL_ARN,
    terminatingRuleId,
    terminatingRuleType,
    action,
    terminatingRuleMatchDetails,
    httpSourceName: 'ALB',
    httpSourceId: `${ACCOUNT}-app/qapaq-soc-dev-alb/0123456789abcdef`,
    ruleGroupList,
    rateBasedRuleList,
    nonTerminatingMatchingRules,
    requestHeadersInserted: null,
    responseCodeSent: null,
    httpRequest: {
      clientIp: ip,
      country: 'NL',
      headers: [
        { name: 'host', value: host },
        { name: 'user-agent', value: ua },
        { name: 'authorization', value: 'REDACTED' },
        { name: 'cookie', value: 'REDACTED' },
      ],
      uri,
      args,
      httpVersion: 'HTTP/1.1',
      httpMethod: method,
      requestId: `1-6750a1b2-${String(seq).padStart(24, '0')}`,
      scheme: 'https',
      host,
    },
    labels: labels.map((name) => ({ name })),
    ja3Fingerprint: 'e7d705a3286e19ea42f587b344ee6865',
  };
}

// Bloqueo por una regla de un grupo gestionado de AWS (el log trae la regla en ruleGroupList y su etiqueta).
export function managedBlock(group, ruleId, labelNs, extra = {}) {
  return wafRecord({
    action: 'BLOCK',
    terminatingRuleId: group,
    terminatingRuleType: 'MANAGED_RULE_GROUP',
    ruleGroupList: [
      {
        ruleGroupId: `AWS#${group}`,
        terminatingRule: { ruleId, action: 'BLOCK', ruleMatchDetails: null },
        nonTerminatingMatchingRules: [],
        excludedRules: null,
      },
    ],
    labels: [`awswaf:managed:aws:${labelNs}:${ruleId}`],
    ...extra,
  });
}

export function rateBlock(extra = {}) {
  return wafRecord({
    action: 'BLOCK',
    terminatingRuleId: 'rate-limit-per-ip',
    terminatingRuleType: 'RATE_BASED',
    rateBasedRuleList: [
      {
        rateBasedRuleId: 'abc',
        rateBasedRuleName: 'rate-limit-per-ip',
        limitKey: 'IP',
        maxRateAllowed: 2000,
        evaluationWindowSec: 300,
      },
    ],
    ...extra,
  });
}
