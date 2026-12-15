/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

import { QapaqApiError } from '../api/client';
import type {
  M365Application,
  M365Delegation,
  M365Registry,
  M365Sync,
} from '../api/m365_registry';

/** Textos y filtros del registro de Microsoft 365, sin React. */

interface Badge {
  readonly label: string;
  readonly color: string;
}

export const APPLICATION_STATUS: Readonly<Record<M365Application['status'], Badge>> = {
  new: { label: 'Por revisar', color: 'warning' },
  approved: { label: 'Conocida', color: 'primary' },
  blocked: { label: 'No autorizada', color: 'danger' },
};

export const APPROVAL_SOURCE: Readonly<Record<string, string>> = {
  baseline: 'Ya estaba instalada en la primera lectura',
  microsoft: 'Aplicación propia de Microsoft',
  review: 'Revisada por una persona',
};

export const REVIEW_REASON: Readonly<Record<string, string>> = {
  first_seen: 'Es nueva en el tenant',
  permissions_added: 'Ganó permisos de alto riesgo',
  replaced: 'Se volvió a instalar',
};

export function delegationStatus(pair: M365Delegation): Badge {
  if (pair.status === 'revoked') return { label: 'Revocado', color: 'danger' };
  if (pair.status === 'pending') return { label: 'Por revisar', color: 'warning' };
  if (pair.validity === 'expired') return { label: 'Vencido', color: 'warning' };
  if (pair.validity === 'review_due') return { label: 'Por reconfirmar', color: 'warning' };
  return { label: 'Autorizado', color: 'primary' };
}

export const applicationNeedsReview = (app: M365Application) => app.status === 'new' && app.present;
/** Vencido o sin reconfirmar vuelve a alertar: también está por revisar. */
export const delegationNeedsReview = (pair: M365Delegation) =>
  pair.status !== 'revoked' && pair.validity !== 'valid';

export function matches(query: string, ...values: readonly (string | null)[]): boolean {
  const text = query.trim().toLowerCase();
  return text === '' || values.some((value) => value?.toLowerCase().includes(text));
}

/** La respuesta primero: ¿hay algo que decidir? */
export function registryAnswer(registry: M365Registry): string {
  const apps = registry.applications.filter(applicationNeedsReview).length;
  const pairs = registry.delegations.filter(delegationNeedsReview).length;
  if (apps + pairs === 0) return 'No hay accesos ni aplicaciones por revisar.';
  return [
    apps > 0 ? `${apps} ${apps === 1 ? 'aplicación' : 'aplicaciones'} por revisar` : null,
    pairs > 0
      ? `${pairs} ${pairs === 1 ? 'acceso a un buzón' : 'accesos a buzones'} por revisar`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

const SYNC_ERROR: Readonly<Record<string, string>> = {
  M365_PERMISSION_MISSING:
    'Falta dar consentimiento de administrador en Entra a Application.Read.All y DelegatedPermissionGrant.Read.All.',
  M365_UNAUTHORIZED: 'Microsoft rechazó la credencial de la aplicación.',
  M365_THROTTLED: 'Microsoft limitó las consultas; se reintenta solo.',
  M365_UNAVAILABLE: 'Microsoft Graph no respondió; se reintenta solo.',
  M365_RESPONSE_INVALID:
    'Microsoft Graph devolvió una lista incompleta; se conserva la anterior.',
};

/** `null`: la lista de aplicaciones está al día y no hay nada que explicar. */
export function syncProblem(
  sync: M365Sync,
): { readonly title: string; readonly detail: string } | null {
  const cause = sync.lastErrorCode
    ? (SYNC_ERROR[sync.lastErrorCode] ?? 'La última lectura falló; se reintenta solo.')
    : null;
  if (sync.freshness === 'fresh') {
    return cause ? { title: 'La última lectura de aplicaciones falló', detail: cause } : null;
  }
  const next = sync.graphConfigured
    ? 'La lectura por Microsoft Graph aún no termina.'
    : 'Importa la lista de aplicaciones o activa la lectura por Microsoft Graph.';
  return {
    title:
      sync.freshness === 'never'
        ? 'Aún no se leyó la lista de aplicaciones del tenant'
        : 'La lista de aplicaciones está desactualizada',
    detail: `${cause ?? next} Mientras tanto, ninguna aplicación silencia alertas.`,
  };
}

const UPN = /^[^\s@<>"',;*%]+@[A-Za-z0-9.-]+$/;

export interface ApprovalForm {
  readonly delegate: string;
  readonly mailbox: string;
  readonly approver: string;
  readonly reason: string;
  readonly expiresAt: string;
}
export type ApprovalErrors = Partial<Record<keyof ApprovalForm, string>>;

export function approvalErrors(form: ApprovalForm, today: string): ApprovalErrors {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const errors: { -readonly [K in keyof ApprovalErrors]: ApprovalErrors[K] } = {};
  for (const field of ['delegate', 'mailbox', 'approver'] as const) {
    if (!UPN.test(form[field].trim())) errors[field] = 'Escribe un correo completo.';
  }
  if (!errors.mailbox && same(form.mailbox, form.delegate)) {
    errors.mailbox = 'Es el buzón de la misma persona.';
  }
  if (!errors.approver && same(form.approver, form.delegate)) {
    errors.approver = 'Nadie aprueba su propio acceso.';
  }
  if (form.reason.trim().length < 5) errors.reason = 'Explica el motivo.';
  if (form.expiresAt && form.expiresAt < today) errors.expiresAt = 'La fecha ya pasó.';
  return errors;
}

/** Un archivo inválido se explica con su fila; lo demás usa el texto del catálogo. */
export function failureText(error: unknown): string {
  if (!(error instanceof QapaqApiError)) return 'No se pudo guardar. Reintenta.';
  if (error.code === 'STATE_CONFLICT') {
    return 'Otra persona lo cambió antes. Se cargó la versión actual; revísala.';
  }
  if (error.code === 'STEP_UP_REQUIRED') {
    return 'Por seguridad, cierra sesión y vuelve a entrar para decidir.';
  }
  if (error.code === 'VALIDATION_FAILED') return `Dato no válido: ${error.fields.join(', ')}.`;
  return error.message;
}
