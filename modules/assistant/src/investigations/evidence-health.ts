/** Small pure helpers shared by deterministic assessment and inference policy. */

import type { EvidenceBundle } from './types.js';

export const DEFAULT_UNHEALTHY_SOURCE_STATES = Object.freeze(['degraded', 'failed', 'unknown']);

function distinct(values: readonly (string | null | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => !!value))];
}

export function evidenceSources(bundle: EvidenceBundle): string[] {
  return distinct([
    ...bundle.alerts.map((alert) => alert.source),
    ...bundle.relatedAlerts.map((alert) => alert.source),
    ...(bundle.candidate?.sources ?? []),
  ]);
}

export function isCorrelatedEvidence(bundle: EvidenceBundle): boolean {
  return (
    bundle.alerts.length > 1 ||
    bundle.relatedAlerts.length > 0 ||
    bundle.alerts.some((alert) => alert.relatedAlertIds.length > 0) ||
    (bundle.candidate?.memberCount ?? 0) > 1
  );
}

export function unhealthySources(
  bundle: EvidenceBundle,
  unhealthySourceStates: readonly string[] = DEFAULT_UNHEALTHY_SOURCE_STATES,
) {
  return bundle.sourceHealth.filter(
    (source) =>
      source.state !== 'disabled' &&
      (!source.fresh || unhealthySourceStates.includes(source.state)),
  );
}
