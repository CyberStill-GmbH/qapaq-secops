/** Hechos derivados del expediente que comparten la política y la valoración (sin ciclo entre ambas). */

import type { EvidenceBundle, InferenceTier } from './types.js';

export interface TriageConfig {
  /** Cierres `false_positive` de la misma regla+entidad (30 d) para considerar el patrón benigno. */
  readonly knownBenignMinFalsePositives: number;
  /** Fuentes o tácticas distintas que vuelven ambiguo un P2. */
  readonly ambiguousMinSources: number;
  readonly ambiguousMinTactics: number;
  /** Estados de fuente que invalidan la cobertura (además de `fresh: false`). */
  readonly unhealthySourceStates: readonly string[];
  /** Tope de tokens de salida por nivel (el runner aplica además su límite global). */
  readonly maxOutputTokens: Readonly<Record<InferenceTier, number>>;
}

export const TRIAGE_CONFIG: TriageConfig = Object.freeze({
  knownBenignMinFalsePositives: 5,
  ambiguousMinSources: 2,
  ambiguousMinTactics: 2,
  unhealthySourceStates: Object.freeze(['degraded', 'failed', 'unknown']),
  // 2026-11-18: 700/1200 cortaban el JSON (MALFORMED_JSON) con el expediente ampliado (reputación de IP,
  // eventos de tráfico). El tope efectivo sigue acotado por el ajuste del administrador (≤ 4000).
  maxOutputTokens: Object.freeze({ economy: 2000, advanced: 4000 }),
});

export function distinct(values: readonly (string | null | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => !!value))];
}

export function isCorrelatedEvidence(bundle: EvidenceBundle): boolean {
  return (
    bundle.alerts.length > 1 ||
    bundle.relatedAlerts.length > 0 ||
    bundle.alerts.some((alert) => alert.relatedAlertIds.length > 0) ||
    (bundle.candidate?.memberCount ?? 0) > 1
  );
}

export function evidenceSources(bundle: EvidenceBundle): string[] {
  return distinct([
    ...bundle.alerts.map((alert) => alert.source),
    ...bundle.relatedAlerts.map((alert) => alert.source),
    ...(bundle.candidate?.sources ?? []),
  ]);
}

export function unhealthySources(bundle: EvidenceBundle, config: TriageConfig = TRIAGE_CONFIG) {
  return bundle.sourceHealth.filter(
    (source) =>
      source.state !== 'disabled' &&
      (!source.fresh || config.unhealthySourceStates.includes(source.state)),
  );
}
