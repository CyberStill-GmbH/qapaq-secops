/** Datos de una aprobación, comunes a la consola y al importador de línea de comandos. */

import { upnOf } from './model.js';
import type { DelegationApproval } from './service.js';

export const REASON_LENGTH = { min: 5, max: 500 } as const;

export function parseReason(value: unknown, invalid: (field: string) => never): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  return reason.length >= REASON_LENGTH.min && reason.length <= REASON_LENGTH.max
    ? reason
    : invalid('reason');
}

/** `expiresAt`: ISO 8601 o solo la fecha (vence al terminar ese día, hora de Lima); `null` = sin vencimiento. */
export function parseApproval(
  input: { readonly approver?: unknown; readonly reason?: unknown; readonly expiresAt?: unknown },
  now: Date,
  invalid: (field: string) => never,
): DelegationApproval {
  const approver = upnOf(input.approver) ?? invalid('approver');
  const reason = parseReason(input.reason, invalid);
  const raw = input.expiresAt;
  if (raw === undefined || raw === null || raw === '') return { approver, reason, expiresAt: null };
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))?$/u.test(raw)) {
    return invalid('expiresAt');
  }
  const expiresAt = new Date(raw.length === 10 ? `${raw}T23:59:59-05:00` : raw);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt <= now) return invalid('expiresAt');
  return { approver, reason, expiresAt };
}
