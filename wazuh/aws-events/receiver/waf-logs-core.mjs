// QAPAQ SecOps · normalización de los logs de AWS WAF (WAFv2) → JSONL para Wazuh.
//
// Cada registro del .log.gz que el WAF deja en S3 (una línea JSON por petición) se convierte en UNA línea plana
// qapaq.* / awswaf.* que Wazuh lee como <localfile log_format="json">
// (/var/ossec/logs/qapaq-collectors/aws/aws-waf.jsonl) y evalúan las reglas 102200-102229 (detections/aws-waf).
// Lo usa waf-s3-poller.mjs. Diseño y límites: docs/28-aws-waf-y-dns.md.
//
// Minimización: no se copian cabeceras (solo host y user-agent recortado), ni cuerpos, ni cookies; Authorization y
// Cookie además llegan redactadas por la configuración de logging del WAF.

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

// ------------------------------------------------------------------ clasificación

// Clase por etiqueta o regla del WAF (grupos gestionados de AWS). El orden es la prioridad: la primera que coincide
// es la clase principal del registro.
export const WAF_CLASSES = [
  [
    'rce',
    /Log4J|JavaDeserialization|(?:^|[_:#-])RCE(?:[_:-]|$)|ReactJSRCE|PROPFIND|UnixShell|WindowsShell|PowerShell|PHPHighRiskMethods|Command_?Injection/i,
  ],
  ['sqli', /SQLi_|sql-database|SQL_INJECTION/i],
  ['ssrf', /SSRF|EC2MetaData/i],
  ['lfi', /GenericLFI|GenericRFI|PathTraversal|RestrictedExtensions|ExploitablePaths/i],
  ['xss', /CrossSiteScripting|XSS/i],
  ['scanner', /BadBots|NoUserAgent|bot-control|ScanningTools/i],
  [
    'ip_reputation',
    /amazon-ip-list|anonymous-ip-list|IPReputation|AnonymousIP|HostingProvider|Reconnaissance|IPDDoS/i,
  ],
  ['bad_input', /Host_Localhost|known-bad-inputs/i],
  ['size', /SizeRestrictions/i],
];

// Patrones sobre la petición (ruta + consulta decodificadas y en minúsculas): detectan lo que el WAF dejó pasar
// (el Core rule set no trae SQLi; las reglas en COUNT no bloquean). Mismos patrones que la detección HTTP de
// referencia (OWASP A01/A03/A05/A06/A10), con < y & literales (aquí no es XML).
export const PATTERN_CLASSES = [
  [
    'rce',
    /(?:[;|`]\s*(?:cat|id|whoami|uname|wget|curl|nc|ncat|bash|sh|ping|nslookup|powershell|python|perl)\b(?!\s*=)|\$\(\s*(?:cat|id|whoami|wget|curl|sleep|uname)\b|&&\s*(?:id|whoami|cat|wget|curl|uname)\b|\bcmd(?:\.exe)?\s+\/c\b|\/bin\/(?:ba)?sh\b|\$\{\s*(?:jndi\s*:|::-|(?:lower|upper|env|sys)\s*:)|\{\{\s*\d+\s*\*\s*\d+\s*\}\}|\$\{\s*\d+\s*\*\s*\d+\s*\}|__class__|__globals__|__builtins__|__subclasses__)/,
  ],
  [
    'sqli',
    /(?:\bunion\b[\s/*+()]+(?:all[\s/*+]+)?select\b|\bselect\b.{1,80}\bfrom\b.{1,80}\b(?:information_schema|pg_catalog|sysobjects|mysql\.user|dual)\b|'\s*(?:or|and)\s+'?\d+'?\s*=\s*'?\d+|'\s*(?:or|and)\s+'[^']*'\s*=\s*'|\b(?:sleep|pg_sleep|benchmark)\s*\(\s*\d|\bwaitfor\s+delay\b|\bxp_cmdshell\b|;\s*(?:drop|truncate|alter)\s+table\b|'\s*\)?\s*(?:--|#)\s*$|\border\s+by\s+\d+\s*(?:--|#)|\bextractvalue\s*\(|\bupdatexml\s*\()/,
  ],
  [
    'ssrf',
    /(?:169\.254\.169\.254|metadata\.google\.internal|100\.100\.100\.200|\/latest\/meta-data\/|\/computemetadata\/v1|=\s*(?:gopher|dict|ldap|tftp):\/\/|=\s*file:\/\/\/)/,
  ],
  [
    'lfi',
    /(?:\.\.\/|\.\.\\|\/etc\/(?:passwd|shadow|hosts|group)\b|\bwin\.ini\b|\bboot\.ini\b|\b(?:php|file|expect|zip|phar|data|glob):\/\/|\/proc\/self\/|\bweb-inf\/web\.xml\b)/,
  ],
  [
    'xss',
    /(?:<\s*\/?\s*script\b|<\s*(?:img|svg|iframe|body|details|video|audio|object|embed|math)\b[^>]*\bon[a-z]+\s*=|<\s*svg\b|javascript\s*:|\bon(?:error|load|mouseover|focus|toggle|animationstart)\s*=|document\.(?:cookie|domain|location)|\b(?:alert|prompt|confirm)\s*\(|\bstring\.fromcharcode\s*\()/,
  ],
];

// Rutas sensibles que un escáner prueba (no existen en la consola del SOC). Se evalúa sobre la RUTA, no la consulta.
export const SENSITIVE_PATH_RE =
  /(?:\/\.env\b|\/\.git\/|\/\.aws\/|\/\.ssh\/|\/\.svn\/|\/\.ds_store|wp-login\.php|wp-admin|xmlrpc\.php|\/phpmyadmin|\/pma\/|\/adminer|\/actuator|\/server-status|\/cgi-bin\/|\/config\.(?:json|php|yml|yaml)\b|\/backup|\.sql$|\.bak$|\.old$|\/vendor\/phpunit|\/boaform|\/hnap1|\/manager\/html|\/solr\/)/;

export const SCANNER_UA_RE =
  /(?:\$\{\s*jndi|sqlmap|nikto|nuclei|acunetix|nessus|openvas|wpscan|dirbuster|gobuster|\bffuf\b|feroxbuster|masscan|zgrab|\bnmap\b|w3af|arachni|whatweb|joomscan|wfuzz|appscan|netsparker|commix|dirsearch|\bhydra\b|censysinspect|l9explore|odin\.io)/i;

const PRIORITY = [
  'rce',
  'sqli',
  'ssrf',
  'lfi',
  'xss',
  'sensitive_path',
  'scanner',
  'rate_limit',
  'ip_reputation',
  'bad_input',
  'size',
  'other',
];

// Decodifica %XX dos veces (cargas doblemente codificadas) sin lanzar ante secuencias inválidas.
export function decodeTwice(s) {
  let out = String(s ?? '');
  for (let i = 0; i < 2; i += 1) {
    try {
      out = decodeURIComponent(out.replace(/\+/g, ' '));
    } catch {
      out = out.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
    }
  }
  return out;
}

// Hora de Lima (UTC-5 fijo, sin horario de verano) del evento: la ventana nocturna es [20:00, 08:00).
export function limaClock(ms) {
  const d = new Date(Number(ms) - 5 * 3600 * 1000);
  if (Number.isNaN(d.getTime())) return { hour: undefined, night: undefined, local: undefined };
  const hour = d.getUTCHours();
  return {
    hour: String(hour).padStart(2, '0'),
    night: hour >= 20 || hour < 8 ? 'true' : 'false',
    local: `${d.toISOString().slice(0, 19)}-05:00`,
  };
}

function webAclName(arn) {
  // arn:aws:wafv2:<región>:<cuenta>:regional/webacl/<nombre>/<id> (o global/webacl/… para CloudFront)
  const m = /^arn:aws:wafv2:([^:]*):(\d{12}):(regional|global)\/webacl\/([^/]+)\//.exec(
    String(arn ?? ''),
  );
  return m ? { region: m[1] || 'global', account: m[2], scope: m[3], name: m[4] } : {};
}

// Clasifica un registro del WAF. Devuelve { primary, all: [...], origin } (origin: waf | pattern | '').
export function classify(rec) {
  const hr = rec.httpRequest ?? {};
  const found = new Map(); // clase → origen
  const tag = (cls, origin) => {
    if (!found.has(cls)) found.set(cls, origin);
  };
  const wafSignals = [];
  for (const l of Array.isArray(rec.labels) ? rec.labels : []) if (l?.name) wafSignals.push(l.name);
  for (const g of Array.isArray(rec.ruleGroupList) ? rec.ruleGroupList : []) {
    if (g?.terminatingRule?.ruleId) wafSignals.push(`${g.ruleGroupId}:${g.terminatingRule.ruleId}`);
    for (const r of Array.isArray(g?.nonTerminatingMatchingRules)
      ? g.nonTerminatingMatchingRules
      : []) {
      if (r?.ruleId) wafSignals.push(`${g.ruleGroupId}:${r.ruleId}`);
    }
  }
  for (const m of Array.isArray(rec.terminatingRuleMatchDetails)
    ? rec.terminatingRuleMatchDetails
    : []) {
    if (m?.conditionType) wafSignals.push(m.conditionType);
  }
  for (const sig of wafSignals) {
    for (const [cls, re] of WAF_CLASSES) if (re.test(sig)) tag(cls, 'waf');
  }
  if (rec.terminatingRuleType === 'RATE_BASED') tag('rate_limit', 'waf');

  const path = decodeTwice(hr.uri).toLowerCase();
  const target = `${path}${hr.args ? `?${decodeTwice(hr.args).toLowerCase()}` : ''}`;
  for (const [cls, re] of PATTERN_CLASSES) if (re.test(target)) tag(cls, 'pattern');
  if (SENSITIVE_PATH_RE.test(path)) tag('sensitive_path', 'pattern');
  const ua = headerValue(hr.headers, 'user-agent');
  if (ua && SCANNER_UA_RE.test(ua)) tag('scanner', 'pattern');
  if (found.size === 0 && rec.action === 'BLOCK') tag('other', 'waf');

  const all = PRIORITY.filter((c) => found.has(c));
  const primary = all[0] ?? '';
  return { primary, all, origin: primary ? found.get(primary) : '', target };
}

function headerValue(headers, name) {
  if (!Array.isArray(headers)) return undefined;
  const h = headers.find((x) => String(x?.name ?? '').toLowerCase() === name);
  return h?.value;
}

export function outcomeOf(rec) {
  switch (rec.action) {
    case 'BLOCK':
      return 'blocked';
    case 'CAPTCHA':
    case 'CHALLENGE':
      return 'challenged';
    default:
      return countedRules(rec).length ? 'counted' : 'allowed';
  }
}

function countedRules(rec) {
  const out = [];
  for (const r of Array.isArray(rec.nonTerminatingMatchingRules)
    ? rec.nonTerminatingMatchingRules
    : []) {
    if (r?.ruleId) out.push(r.ruleId);
  }
  for (const g of Array.isArray(rec.ruleGroupList) ? rec.ruleGroupList : []) {
    for (const r of Array.isArray(g?.nonTerminatingMatchingRules)
      ? g.nonTerminatingMatchingRules
      : []) {
      if (r?.ruleId) out.push(r.ruleId);
    }
  }
  return out;
}

// ¿Merece ir a Wazuh? Todo lo que el WAF bloqueó, desafió, contó o etiquetó, y lo permitido con patrón de ataque,
// ruta sensible o herramienta de escaneo. Lo permitido sin señal (el tráfico normal de la consola) se descarta.
export function isFlagged(rec, cls = classify(rec)) {
  if (rec.action && rec.action !== 'ALLOW') return true;
  if (Array.isArray(rec.labels) && rec.labels.length) return true;
  if (countedRules(rec).length) return true;
  return cls.primary !== '';
}

// Un registro del WAF → una línea plana. meta: { messageId, queue, receivedAt, bucket, key }.
export function normalizeWaf(rec, meta = {}) {
  const hr = rec?.httpRequest ?? {};
  const cls = classify(rec ?? {});
  const acl = webAclName(rec?.webaclId);
  const ms = Number(rec?.timestamp);
  const lima = limaClock(ms);
  const groupHit = (Array.isArray(rec?.ruleGroupList) ? rec.ruleGroupList : []).find(
    (g) => g?.terminatingRule,
  );
  const labels = (Array.isArray(rec?.labels) ? rec.labels : []).map((l) => l?.name).filter(Boolean);
  const counted = countedRules(rec ?? {});
  const rate = (Array.isArray(rec?.rateBasedRuleList) ? rec.rateBasedRuleList : [])[0];
  const ua = headerValue(hr.headers, 'user-agent');
  const out = {
    qapaq: {
      vendor: 'aws',
      source: 'waf',
      event_type: 'waf_request',
      collected_at: meta.receivedAt ?? new Date().toISOString(),
      sqs_message_id: meta.messageId,
      sqs_queue: meta.queue,
      s3_object: meta.bucket && meta.key ? trunc(`${meta.bucket}/${meta.key}`, 512) : undefined,
    },
    awswaf: {
      time: Number.isFinite(ms) ? new Date(ms).toISOString() : undefined,
      lima_time: lima.local,
      lima_hour: lima.hour,
      night: lima.night,
      account: acl.account,
      region: acl.region,
      web_acl: acl.name,
      source_type: rec?.httpSourceName,
      action: rec?.action,
      outcome: outcomeOf(rec ?? {}),
      terminating_rule: rec?.terminatingRuleId,
      terminating_rule_type: rec?.terminatingRuleType,
      rule_group: groupHit?.ruleGroupId,
      managed_rule: groupHit?.terminatingRule?.ruleId,
      counted_rules: counted.length ? trunc(counted.join(','), 512) : undefined,
      labels: labels.length ? trunc(labels.join(','), 1024) : undefined,
      match_types: trunc(
        (Array.isArray(rec?.terminatingRuleMatchDetails) ? rec.terminatingRuleMatchDetails : [])
          .map((m) => m?.conditionType)
          .filter(Boolean)
          .join(','),
        256,
      ),
      rate_limit_key: rate?.limitKey,
      rate_limit_max: rate?.maxRateAllowed === undefined ? undefined : String(rate.maxRateAllowed),
      attack_class: cls.primary,
      attack_classes: cls.all.join(','),
      class_origin: cls.origin,
      client_ip: hr.clientIp,
      country: hr.country,
      host: trunc(hr.host ?? headerValue(hr.headers, 'host'), 256),
      method: hr.httpMethod,
      uri: trunc(hr.uri, 1024),
      args: trunc(hr.args, 1024),
      request_target: trunc(cls.target, 2048),
      http_version: hr.httpVersion,
      user_agent: trunc(ua, 256),
      request_id: hr.requestId,
      ja3: rec?.ja3Fingerprint,
      ja4: rec?.ja4Fingerprint,
    },
  };
  return compact(out);
}

// Un archivo (texto ya descomprimido, una línea JSON por petición) → { records, stats }.
export function parseWafLogFile(text, meta = {}, { forward = 'flagged' } = {}) {
  const records = [];
  const stats = { lines: 0, forwarded: 0, dropped: 0, invalid: 0 };
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    stats.lines += 1;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      stats.invalid += 1;
      continue;
    }
    if (!rec || typeof rec !== 'object' || !rec.httpRequest) {
      stats.invalid += 1;
      continue;
    }
    const cls = classify(rec);
    if (forward !== 'all' && !isFlagged(rec, cls)) {
      stats.dropped += 1;
      continue;
    }
    records.push(normalizeWaf(rec, meta));
    stats.forwarded += 1;
  }
  return { records, stats };
}
