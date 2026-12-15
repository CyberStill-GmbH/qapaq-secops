/**
 * Registro de accesos de Microsoft 365: quién puede leer el buzón de quién y qué aplicaciones se
 * conocen en el tenant. Reglas puras (sin red ni base).
 *
 * Qué silencia y qué no: solo las dos reglas de acceso rutinario a buzones (`ROUTINE_RULES`). Reglas
 * de bandeja, reenvíos, cambios de permisos, acceso masivo (100535), inicios de sesión de riesgo y
 * BEC no pasan por aquí. El evento nunca se borra: sigue en el índice; solo no abre alerta.
 * Ante cualquier duda (sin registro, dato faltante, sincronización vieja) se alerta.
 */

import type { SecurityEvent } from '@qapaq/contracts';

/** Tenant dueño de las aplicaciones de primera parte de Microsoft. */
export const MICROSOFT_OWNER_TENANT = 'f8cdef31-a31e-4b4a-93e4-5f571e91255a';

export const APP_STATUSES = ['new', 'approved', 'blocked'] as const;
export type AppStatus = (typeof APP_STATUSES)[number];
export const DELEGATION_STATUSES = ['pending', 'approved', 'revoked'] as const;
export type DelegationStatus = (typeof DELEGATION_STATUSES)[number];
/** Quién aprobó: alta inicial, primera parte de Microsoft o una persona. */
export type ApprovalSource = 'baseline' | 'microsoft' | 'review';
export type RecordSource = 'graph' | 'import' | 'audit' | 'manual';

/** `resource:valor:tipo`, p. ej. `graph:Mail.Read:application`. Forma estable para comparar. */
export interface AppPermission {
  readonly resource: string;
  readonly value: string;
  readonly type: 'application' | 'delegated';
}

export interface ApplicationRecord {
  readonly tenantId: string;
  readonly appId: string;
  readonly servicePrincipalId: string | null;
  readonly displayName: string | null;
  readonly publisher: string | null;
  readonly ownerTenantId: string | null;
  readonly enabled: boolean;
  /** `false`: la última lectura completa del tenant ya no la trajo. */
  readonly present: boolean;
  readonly permissions: readonly AppPermission[];
  /** Permisos vigentes al aprobar; una ampliación de alto riesgo vuelve a pedir revisión. */
  readonly approvedPermissions: readonly AppPermission[];
  readonly status: AppStatus;
  readonly approvalSource: ApprovalSource | null;
  readonly reviewReason: 'first_seen' | 'permissions_added' | 'replaced' | null;
  readonly source: RecordSource;
  readonly reason: string | null;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
  readonly notifiedAt: Date | null;
  readonly revision: number;
  readonly updatedAt: Date;
  readonly updatedBy: string;
}

export interface DelegationRecord {
  readonly tenantId: string;
  readonly delegate: string;
  readonly mailbox: string;
  readonly rights: readonly string[];
  readonly status: DelegationStatus;
  readonly source: RecordSource;
  readonly approver: string | null;
  readonly reason: string | null;
  readonly decidedAt: Date | null;
  readonly expiresAt: Date | null;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
  readonly revision: number;
  readonly updatedAt: Date;
  readonly updatedBy: string;
}

export interface RegistryState {
  readonly tenantId: string;
  /** Primera lectura completa: lo que ya estaba en el tenant quedó aprobado como línea base. */
  readonly baselineAt: Date | null;
  readonly lastAttemptAt: Date | null;
  readonly lastSuccessAt: Date | null;
  readonly lastSource: 'graph' | 'import' | null;
  readonly lastErrorCode: string | null;
}

/** Una lectura de Graph con más de 48 h, o un archivo importado con más de 30 días, ya no silencia. */
export const GRAPH_FRESH_MS = 48 * 3_600_000;
export const IMPORT_FRESH_MS = 30 * 86_400_000;
/** Una delegación aprobada sin vencimiento se vuelve a confirmar cada 180 días. */
export const DELEGATION_REVIEW_MS = 180 * 86_400_000;

export type Freshness = 'never' | 'fresh' | 'stale';

export function applicationsFreshness(state: RegistryState | undefined, now: Date): Freshness {
  if (!state?.baselineAt || !state.lastSuccessAt) return 'never';
  const limit = state.lastSource === 'graph' ? GRAPH_FRESH_MS : IMPORT_FRESH_MS;
  return now.getTime() - state.lastSuccessAt.getTime() <= limit ? 'fresh' : 'stale';
}

export type DelegationValidity = 'valid' | 'expired' | 'review_due' | 'not_approved';

export function delegationValidity(record: DelegationRecord, now: Date): DelegationValidity {
  if (record.status !== 'approved' || !record.decidedAt) return 'not_approved';
  if (record.expiresAt && record.expiresAt.getTime() <= now.getTime()) return 'expired';
  return now.getTime() - record.decidedAt.getTime() > DELEGATION_REVIEW_MS ? 'review_due' : 'valid';
}

export function isMicrosoftFirstParty(app: { readonly ownerTenantId: string | null }): boolean {
  return app.ownerTenantId === MICROSOFT_OWNER_TENANT;
}

/**
 * Herramientas de administración de Microsoft con las que también se roba correo o se enumera el
 * tenant. Son de primera parte, pero que aparezcan después de la línea base merece una revisión.
 */
const REVIEWED_MICROSOFT_APPS = new Set([
  '14d82eec-204b-4c2f-b7e8-296a70dab67e', // Microsoft Graph Command Line Tools
  '04b07795-8ddb-461a-bbee-02f9e1bf7b46', // Azure CLI
  '1950a258-227b-4e31-a9cf-717495945fc2', // Azure PowerShell
  'de8bc8b5-d9f9-48b1-a8ae-b748da725064', // Graph Explorer
  'fb78d390-0c51-40cd-8e17-fdbfab77341b', // Exchange Online PowerShell
]);

export function autoApproved(app: { readonly appId: string; readonly ownerTenantId: string | null }): boolean {
  return isMicrosoftFirstParty(app) && !REVIEWED_MICROSOFT_APPS.has(app.appId);
}

const HIGH_RISK =
  /^(?:full_access_as_app|full_access_as_user|Exchange\.ManageAsApp|EWS\.AccessAsUser\.All|IMAP\.Access.*|POP\.Access.*|SMTP\.Send.*|Mail\..+|MailboxSettings\.ReadWrite|MailboxItem\..+|Files\.(?:Read|ReadWrite)\.All|Sites\.(?:Read|ReadWrite|Manage|FullControl)\.All|Notes\.(?:Read|ReadWrite)\.All|Chat\.Read.*|ChannelMessage\.Read.*|.+\.ReadWrite\.All|.+\.ReadWrite\.Shared|RoleManagement\..+|AppRoleAssignment\..+|Directory\.AccessAsUser\.All|UserAuthenticationMethod\..+|Contacts\.ReadWrite)$/iu;

/** Permiso que deja leer o mover correo/archivos, o cambiar el tenant. */
export function isHighRisk(permission: AppPermission): boolean {
  return HIGH_RISK.test(permission.value);
}

export function permissionKey(permission: AppPermission): string {
  return `${permission.resource}:${permission.value}:${permission.type}`.toLowerCase();
}

export function normalizedPermissions(values: readonly AppPermission[]): readonly AppPermission[] {
  const unique = new Map(values.map((value) => [permissionKey(value), value]));
  return [...unique.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, value]) => value);
}

/** Permisos de alto riesgo que no estaban cuando se aprobó. */
export function addedHighRisk(app: {
  readonly permissions: readonly AppPermission[];
  readonly approvedPermissions: readonly AppPermission[];
}): readonly AppPermission[] {
  const approved = new Set(app.approvedPermissions.map(permissionKey));
  return app.permissions.filter((item) => isHighRisk(item) && !approved.has(permissionKey(item)));
}

/** Lo que una lectura del tenant (Graph o archivo) sabe de una aplicación. */
export interface ObservedApplication {
  readonly appId: string;
  readonly servicePrincipalId: string | null;
  readonly displayName: string | null;
  readonly publisher: string | null;
  readonly ownerTenantId: string | null;
  readonly enabled: boolean;
  readonly permissions: readonly AppPermission[];
}

/**
 * Estado siguiente de una aplicación según una lectura completa. `baseline`: es la primera, así que lo
 * ya instalado queda aprobado (decisión del dueño). Devuelve el mismo objeto si no cambió nada más
 * que la fecha, para no gastar una revisión.
 */
export function reconcileApplication(
  current: ApplicationRecord | undefined,
  seen: ObservedApplication,
  context: { readonly tenantId: string; readonly now: Date; readonly baseline: boolean; readonly source: 'graph' | 'import' },
): ApplicationRecord {
  const { now, baseline } = context;
  const actor = `system:m365-registry-${context.source}`;
  const permissions = normalizedPermissions(seen.permissions);
  const observed = {
    servicePrincipalId: seen.servicePrincipalId,
    displayName: seen.displayName,
    publisher: seen.publisher,
    ownerTenantId: seen.ownerTenantId,
    enabled: seen.enabled,
    present: true,
    permissions,
  };
  const approve = (approvalSource: ApprovalSource) => ({
    status: 'approved' as const,
    approvalSource,
    approvedPermissions: permissions,
    reviewReason: null,
  });
  if (!current) {
    return {
      tenantId: context.tenantId,
      appId: seen.appId,
      ...observed,
      ...(autoApproved(seen)
        ? approve('microsoft')
        : baseline
          ? approve('baseline')
          : { status: 'new', approvalSource: null, approvedPermissions: [], reviewReason: 'first_seen' }),
      source: context.source,
      reason: null,
      firstSeenAt: now,
      lastSeenAt: now,
      notifiedAt: null,
      revision: 0,
      updatedAt: now,
      updatedBy: actor,
    };
  }
  const next: ApplicationRecord = { ...current, ...observed };
  let decision: Partial<ApplicationRecord> = {};
  if (current.status === 'new' && autoApproved(seen)) decision = approve('microsoft');
  else if (current.status === 'new' && baseline) decision = approve('baseline');
  else if (current.status === 'approved') {
    if (current.approvalSource === 'microsoft' && autoApproved(seen)) {
      decision = { approvedPermissions: permissions };
    } else if (
      current.servicePrincipalId !== null &&
      seen.servicePrincipalId !== null &&
      current.servicePrincipalId !== seen.servicePrincipalId
    ) {
      // Se eliminó y se volvió a consentir: la aprobación era de la instalación anterior.
      decision = { status: 'new', approvalSource: null, reviewReason: 'replaced', notifiedAt: null };
    } else if (addedHighRisk(next).length > 0) {
      decision = { status: 'new', approvalSource: null, reviewReason: 'permissions_added', notifiedAt: null };
    }
  }
  const result = { ...next, ...decision };
  return sameApplication(current, result)
    ? current
    : { ...result, lastSeenAt: now, updatedAt: now, updatedBy: actor };
}

function sameApplication(a: ApplicationRecord, b: ApplicationRecord): boolean {
  const view = (app: ApplicationRecord) =>
    JSON.stringify([
      app.servicePrincipalId, app.displayName, app.publisher, app.ownerTenantId, app.enabled, app.present,
      app.permissions.map(permissionKey), app.approvedPermissions.map(permissionKey),
      app.status, app.approvalSource, app.reviewReason,
    ]);
  return view(a) === view(b);
}

/* ------------------------------------------------------------ Evento de auditoría */

/** 100532: una aplicación leyó el buzón con la sesión del dueño. 100533: administrador o delegado. */
export const APP_ACCESS_RULE = '100532';
export const DELEGATE_ACCESS_RULE = '100533';
export const ROUTINE_RULES: ReadonlySet<string> = new Set([APP_ACCESS_RULE, DELEGATE_ACCESS_RULE]);

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const UPN = /^[^\s@<>"',;*%]{1,128}@[a-z0-9.-]{1,190}$/u;

export function guidOf(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return GUID.test(text) ? text : null;
}

/** Dirección normalizada, o `null`: el registro solo guarda pares exactos, nunca comodines. */
export function upnOf(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return UPN.test(text) ? text : null;
}

export interface MailboxAccess {
  readonly ruleId: string;
  readonly actor: string | null;
  readonly mailbox: string | null;
  /** El actor es una aplicación (acceso solo de aplicación), no una persona con un UPN ilegible. */
  readonly byApplication: boolean;
  /** Todos los IDs de aplicación del evento: el cliente y, si hay, el intermediario. */
  readonly appIds: readonly string[];
}

/** `undefined` si el evento no es un acceso rutinario a un buzón: el registro no opina. */
export function mailboxAccessOf(event: SecurityEvent): MailboxAccess | undefined {
  const rule = event.detection?.rule;
  if (rule?.provider !== 'wazuh' || !ROUTINE_RULES.has(rule.id)) return undefined;
  const fields = event.extensions?.['microsoft.office365'] as Readonly<Record<string, unknown>> | undefined;
  if (!fields || fields['operation'] !== 'MailItemsAccessed') return undefined;
  const principal = event.entities?.identities?.find((identity) => identity.kind === 'user')?.principal;
  const appIds = [guidOf(fields['clientAppId']), guidOf(fields['appId'])].filter((id) => id !== null);
  return {
    ruleId: rule.id,
    actor: upnOf(principal),
    mailbox: upnOf(fields['mailboxOwnerUpn']),
    byApplication:
      upnOf(principal) === null &&
      (fields['userType'] === 'application' || fields['userType'] === 'service_principal'),
    appIds: [...new Set(appIds)],
  };
}

export interface RegistryLookup {
  readonly state: RegistryState | undefined;
  readonly delegation: DelegationRecord | undefined;
  readonly applications: readonly (ApplicationRecord | undefined)[];
}

/**
 * ¿El registro autoriza este acceso? Una persona que lee un buzón ajeno necesita su par aprobado; que
 * use una aplicación conocida no basta. La aplicación sola decide cuando el buzón lo lee el dueño con
 * ella o cuando el actor es la propia aplicación. Un actor que no se reconoce alerta.
 */
export function accessAuthorized(access: MailboxAccess, lookup: RegistryLookup, now: Date): boolean {
  if (access.ruleId === DELEGATE_ACCESS_RULE && !access.byApplication) {
    const blocked = lookup.applications.some((app) => app?.status === 'blocked');
    return (
      !blocked &&
      lookup.delegation !== undefined &&
      delegationValidity(lookup.delegation, now) === 'valid'
    );
  }
  return (
    access.appIds.length > 0 &&
    lookup.applications.length === access.appIds.length &&
    applicationsFreshness(lookup.state, now) === 'fresh' &&
    lookup.applications.every((app) => app?.status === 'approved' && app.present && app.enabled)
  );
}
