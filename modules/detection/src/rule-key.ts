/**
 * Aprendizaje SOC · etapa B — clave única de regla `fuente:rule_id`
 * (docs/soc-learning/01-diseno.md §4.1, decisión D8).
 *
 * El ID de una regla no basta: el mismo número puede venir de fuentes distintas (p. ej. el rango
 * de red 1018xx agrupa conexiones Linux, SSH, Docker y edge). La fuente sale del rango declarado
 * en `detections/catalog.yaml#id_ranges`, generado a `rule-sources.generated.ts`.
 */

import type { SecurityEvent } from '@qapaq/contracts';

import { HIGH_IMPACT_RULES } from './high-impact-rules.generated.js';
import { RULE_SOURCE_RANGES } from './rule-sources.generated.js';

export interface RuleSourceRange {
  readonly from: number;
  readonly to: number;
  readonly source: string;
}

/**
 * Rangos de `detections/catalog.yaml#id_ranges` (única fuente de verdad), generados por
 * `scripts/soc-learning/generate-rule-sources.mjs`. Una spec falla si el generado se desalinea.
 */
export { RULE_SOURCE_RANGES };

/** IDs reservados a las reglas de serie del SIEM; el overlay QAPAQ usa 100000 en adelante. */
const STOCK_RULE_MAXIMUM = 99_999;

function slug(value: string): string {
  const result = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '');
  return result.length > 0 ? result.slice(0, 64) : 'unknown';
}

function hopProduct(event: SecurityEvent, kind: 'origin' | 'collector'): string | undefined {
  return event.provenance.ingestionPath.find((hop) => hop.kind === kind)?.product;
}

/**
 * Los rangos del catálogo son del overlay QAPAQ sobre el SIEM colector: aplican cuando la regla la
 * evaluó ese mismo SIEM (proveedor de la regla = producto del salto `collector`). El dominio no
 * nombra al proveedor (C-23); lo deduce del linaje del evento.
 */
function evaluatedByCollector(event: SecurityEvent, provider: string): boolean {
  const collector = hopProduct(event, 'collector') ?? event.source.product;
  return slug(collector) === slug(provider);
}

/**
 * `fuente:rule_id`, o `undefined` si el evento no trae regla. Determinista: depende solo del
 * evento y de la tabla de rangos.
 */
export function ruleKeyOf(event: SecurityEvent): string | undefined {
  const rule = event.detection?.rule;
  if (!rule) return undefined;
  const id = rule.id.trim();
  if (id.length === 0) return undefined;
  // Reglas que ya traen su espacio de nombres (p. ej. `qapaq-correlator:edge-to-ssh`).
  if (/^[a-z][a-z0-9-]*:/u.test(id)) return id;
  const provider = slug(rule.provider);
  if (!evaluatedByCollector(event, rule.provider)) return `${provider}:${id}`;
  const numeric = /^\d+$/u.test(id) ? Number(id) : Number.NaN;
  if (Number.isSafeInteger(numeric)) {
    const range = RULE_SOURCE_RANGES.find((entry) => numeric >= entry.from && numeric <= entry.to);
    if (range) return `${range.source}:${id}`;
    if (numeric <= STOCK_RULE_MAXIMUM) return `${provider}:${id}`;
  }
  // Regla de overlay fuera de los rangos declarados: se identifica por el proveedor de origen.
  const origin = hopProduct(event, 'origin');
  return `${origin ? slug(origin) : `${provider}-custom`}:${id}`;
}

/**
 * IDs de regla QAPAQ definidos en dos archivos de reglas a la vez (deuda conocida, ver
 * tests/architecture/rule-ids.spec.ts, que comprueba que esta lista es exacta). Su clave
 * `fuente:rule_id` es ambigua: la etapa D no activa patrones sobre ellas (precondición 8).
 * Desde 2026-12-04: reglas de prioridad (infra/.../priority) y de la cuenta AWS (aws-events)
 * comparten el rango 1016xx (deuda heredada de origin/main, pendiente de renumerar).
 */
export const COLLIDING_RULE_IDS: readonly number[] = Object.freeze([
  101600, 101601, 101602, 101603, 101605, 101606, 101607, 101608, 101609, 101610, 101611, 101612,
  101613, 101615, 101620, 101621, 101622, 101623, 101624, 101625, 101640, 101641, 101642, 101643,
  101644, 101645, 101646,
]);

/** Claves `fuente:rule_id` de los IDs con colisión, según los rangos del catálogo. */
export function collidingRuleKeys(): ReadonlySet<string> {
  return new Set(
    COLLIDING_RULE_IDS.map((id) => {
      const range = RULE_SOURCE_RANGES.find((entry) => id >= entry.from && id <= entry.to);
      return `${range?.source ?? 'unknown'}:${id}`;
    }),
  );
}

/**
 * Aprendizaje SOC · fase 3 — piso de impacto: reglas de alto impacto (táctica MITRE de exclusión o
 * `priority_hint` P1/P2 en su metadata). El motor nunca las autocierra y no se pueden habilitar.
 * La lista la genera `scripts/soc-learning/generate-high-impact-rules.mjs` (una spec la vigila).
 */
export function isHighImpactRuleKey(ruleKey: string | null): boolean {
  if (ruleKey === null) return false;
  const id = ruleKey.slice(ruleKey.lastIndexOf(':') + 1);
  return /^\d+$/u.test(id) && HIGH_IMPACT_RULES.has(Number(id));
}
