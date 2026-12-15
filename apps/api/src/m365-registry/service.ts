/**
 * Casos de uso del registro de Microsoft 365: sincronizar aplicaciones, aprender de la auditoría,
 * decidir si un acceso a un buzón está autorizado y registrar las decisiones de las personas.
 */

import { createHash, randomUUID } from 'node:crypto';

import { recordAudit } from '@qapaq/audit';
import type { SecurityEvent } from '@qapaq/contracts';
import { candidateId, type DetectionCandidate } from '@qapaq/detection';

import { M365ReadError } from './graph.js';
import type { ImportedDelegation } from './import.js';
import {
  accessAuthorized,
  addedHighRisk,
  DELEGATE_ACCESS_RULE,
  isHighRisk,
  mailboxAccessOf,
  reconcileApplication,
  type ApplicationRecord,
  type AppStatus,
  type DelegationRecord,
  type MailboxAccess,
  type ObservedApplication,
} from './model.js';
import type { M365RegistryStore } from './store.js';

/** Cada cuánto se lee el tenant, y cuánto se espera tras un fallo (p. ej. permiso sin conceder). */
const SYNC_INTERVAL_MS = 6 * 3_600_000;
const RETRY_INTERVAL_MS = 30 * 60_000;
const LEASE_MS = 15 * 60_000;
/** Un acceso repetido no reescribe la fecha de visto más de una vez por hora. */
const TOUCH_INTERVAL_MS = 3_600_000;
const MAXIMUM_TRACKED = 20_000;
const AUDIT_ACTOR = 'system:m365-registry-audit';

export interface Person {
  readonly id: string;
  readonly sessionId?: string;
}

export interface M365RegistryOptions {
  readonly tenantId: string;
  readonly store: M365RegistryStore;
  readonly audit: () => Parameters<typeof recordAudit>[0];
  readonly now: () => Date;
  /** Lector de Graph; sin él solo hay importaciones y auditoría. */
  readonly read?: () => Promise<readonly ObservedApplication[]>;
  /** Entrega el aviso único de aplicaciones nuevas a la cola de alertas. */
  readonly notify?: (candidate: DetectionCandidate) => Promise<void>;
  readonly onError?: (error: unknown) => void;
}

export interface ApplicationsSummary {
  readonly total: number;
  readonly created: number;
  readonly changed: number;
  readonly absent: number;
  readonly pending: number;
  readonly baseline: boolean;
}

export interface DelegationsSummary {
  readonly total: number;
  readonly created: number;
  readonly changed: number;
  readonly unchanged: number;
  /** Pares que una persona revocó: una importación no los vuelve a aprobar. */
  readonly keptRevoked: number;
}

export interface DelegationApproval {
  readonly approver: string;
  readonly reason: string;
  readonly expiresAt: Date | null;
}

export class M365Registry {
  readonly #touched = new Map<string, number>();
  readonly #owner = randomUUID();

  public constructor(private readonly options: M365RegistryOptions) {}

  public get store(): M365RegistryStore {
    return this.options.store;
  }

  public get graphConfigured(): boolean {
    return this.options.read !== undefined;
  }

  /* ---------------------------------------------------- Camino de la ingesta */

  /**
   * `true` si el acceso es rutinario y está autorizado: el evento queda indexado y no abre alerta.
   * Cualquier fallo devuelve `false`: la duda alerta.
   */
  public async authorizes(event: SecurityEvent): Promise<boolean> {
    const access = mailboxAccessOf(event);
    if (!access || event.tenant.id !== this.options.tenantId) return false;
    const { tenantId, store } = this.options;
    try {
      const [state, delegation, applications] = await Promise.all([
        store.state(tenantId),
        access.actor && access.mailbox && access.actor !== access.mailbox
          ? store.delegation(tenantId, access.actor, access.mailbox)
          : undefined,
        Promise.all(access.appIds.map((appId) => store.application(tenantId, appId))),
      ]);
      const authorized = accessAuthorized(
        access,
        { state, delegation, applications },
        this.options.now(),
      );
      // Aprender es secundario: si falla, la decisión ya tomada se mantiene.
      await this.#learn(access, delegation, applications).catch((error: unknown) =>
        this.options.onError?.(error),
      );
      return authorized;
    } catch (error) {
      this.options.onError?.(error);
      return false;
    }
  }

  /** Lo visto en la auditoría entra como pendiente; nunca aprueba nada. */
  async #learn(
    access: MailboxAccess,
    delegation: DelegationRecord | undefined,
    applications: readonly (ApplicationRecord | undefined)[],
  ): Promise<void> {
    const { tenantId, store } = this.options;
    const now = this.options.now();
    const { actor, mailbox } = access;
    const seen = {
      tenantId,
      source: 'audit' as const,
      reason: null,
      firstSeenAt: now,
      lastSeenAt: now,
      revision: 0,
      updatedAt: now,
      updatedBy: AUDIT_ACTOR,
    };
    if (access.ruleId === DELEGATE_ACCESS_RULE && actor && mailbox && actor !== mailbox) {
      if (!delegation) {
        await store.saveDelegation(
          {
            ...seen,
            delegate: actor,
            mailbox,
            rights: [],
            status: 'pending',
            approver: null,
            decidedAt: null,
            expiresAt: null,
          },
          0,
        );
      } else if (this.#due(`${actor}|${mailbox}`, now)) {
        await store.touchDelegation(tenantId, actor, mailbox, now);
      }
    }
    for (const [index, appId] of access.appIds.entries()) {
      if (applications[index]) {
        if (this.#due(appId, now)) await store.touchApplications(tenantId, [appId], now);
        continue;
      }
      await store.saveApplication(
        {
          ...seen,
          appId,
          servicePrincipalId: null,
          displayName: null,
          publisher: null,
          ownerTenantId: null,
          enabled: true,
          present: true,
          permissions: [],
          approvedPermissions: [],
          status: 'new',
          approvalSource: null,
          reviewReason: 'first_seen',
          notifiedAt: null,
        },
        0,
      );
    }
  }

  #due(key: string, now: Date): boolean {
    const last = this.#touched.get(key);
    if (last !== undefined && now.getTime() - last < TOUCH_INTERVAL_MS) return false;
    if (this.#touched.size >= MAXIMUM_TRACKED) this.#touched.clear();
    this.#touched.set(key, now.getTime());
    return true;
  }

  /* ------------------------------------------------------------ Sincronización */

  /** Una pasada del bucle: lee el tenant si toca y avisa lo pendiente. Devuelve 0: no hay lotes que encadenar. */
  public async tick(): Promise<number> {
    let failure: unknown;
    if (this.options.read) {
      const state = await this.options.store.state(this.options.tenantId);
      const since = (date: Date | null | undefined) =>
        date ? this.options.now().getTime() - date.getTime() : Number.POSITIVE_INFINITY;
      const recent =
        state?.lastSource === 'graph' && since(state.lastSuccessAt) < SYNC_INTERVAL_MS;
      if (!recent && since(state?.lastAttemptAt) >= RETRY_INTERVAL_MS) {
        await this.syncNow().catch((error: unknown) => {
          failure = error;
        });
      }
    }
    // Sin Graph también hay aplicaciones nuevas: las que enseña la auditoría.
    await this.notifyPending();
    if (failure) throw failure;
    return 0;
  }

  /** `undefined`: otro proceso ya está sincronizando. */
  public async syncNow(): Promise<ApplicationsSummary | undefined> {
    const read = this.options.read;
    if (!read) throw new M365ReadError('M365_UNAVAILABLE');
    return this.#applyApplications(read, 'graph', { id: 'system:m365-registry-graph' });
  }

  public async importApplications(
    applications: readonly ObservedApplication[],
    person: Person,
  ): Promise<ApplicationsSummary | undefined> {
    return this.#applyApplications(async () => applications, 'import', person);
  }

  async #applyApplications(
    read: () => Promise<readonly ObservedApplication[]>,
    source: 'graph' | 'import',
    person: Person,
  ): Promise<ApplicationsSummary | undefined> {
    const { tenantId, store } = this.options;
    const startedAt = this.options.now();
    if (!(await store.acquireSync(tenantId, this.#owner, startedAt, LEASE_MS))) return undefined;
    try {
      const seen = await read();
      const baseline = !(await store.state(tenantId))?.baselineAt;
      const current = new Map(
        (await store.applications(tenantId)).map((app) => [app.appId, app]),
      );
      const unchanged: string[] = [];
      let created = 0;
      let changed = 0;
      for (const observed of seen) {
        const before = current.get(observed.appId);
        const next = reconcileApplication(before, observed, {
          tenantId,
          now: startedAt,
          baseline,
          source,
        });
        if (next === before) unchanged.push(observed.appId);
        else if (await store.saveApplication(next, before?.revision ?? 0)) {
          if (before) changed += 1;
          else created += 1;
        } else {
          // Una decisión humana simultánea gana; la siguiente lectura concilia.
          unchanged.push(observed.appId);
        }
      }
      await store.touchApplications(tenantId, unchanged, startedAt);
      const absent = await store.markAbsent(tenantId, startedAt, startedAt);
      const finished = await store.finishSync(tenantId, this.#owner, {
        at: startedAt,
        source,
        errorCode: null,
      });
      if (!finished) return undefined;
      const pending = (await store.applications(tenantId)).filter(
        (app) => app.status === 'new' && app.present,
      ).length;
      const summary = { total: seen.length, created, changed, absent, pending, baseline };
      if (source === 'import' || baseline || created + changed + absent > 0) {
        await this.#audit(
          'm365.registry.applications_synced',
          { type: 'm365_registry', id: source },
          person,
          null,
          { ...summary },
        );
      }
      return summary;
    } catch (error) {
      const errorCode = error instanceof M365ReadError ? error.code : 'M365_SYNC_FAILED';
      await store
        .finishSync(tenantId, this.#owner, { at: startedAt, source, errorCode })
        .catch(() => false);
      throw error;
    }
  }

  /**
   * Un aviso por grupo de aplicaciones nuevas, no uno por evento: cada una se marca al avisar. Antes
   * de la línea base no se avisa, porque todo el tenant parecería nuevo.
   */
  public async notifyPending(): Promise<number> {
    const { tenantId, store, notify } = this.options;
    if (!notify || !(await store.state(tenantId))?.baselineAt) return 0;
    const pending = (await store.applications(tenantId)).filter(
      (app) => app.status === 'new' && app.present && app.notifiedAt === null,
    );
    if (pending.length === 0) return 0;
    const now = this.options.now();
    await notify(newApplicationsNotice(tenantId, pending, now));
    await store.markNotified(
      tenantId,
      pending.map((app) => app.appId),
      now,
    );
    return pending.length;
  }

  /* ----------------------------------------------------- Decisiones de personas */

  public async decideApplication(
    input: {
      readonly appId: string;
      readonly status: AppStatus;
      readonly reason: string;
      readonly expectedRevision: number;
    },
    person: Person,
  ): Promise<ApplicationRecord | 'not_found' | 'conflict'> {
    const { tenantId, store } = this.options;
    const current = await store.application(tenantId, input.appId);
    if (!current) return 'not_found';
    if (current.revision !== input.expectedRevision) return 'conflict';
    const now = this.options.now();
    const approved = input.status === 'approved';
    const next: ApplicationRecord = {
      ...current,
      status: input.status,
      reason: input.reason,
      approvalSource: approved ? 'review' : null,
      approvedPermissions: approved ? current.permissions : current.approvedPermissions,
      reviewReason: input.status === 'new' ? (current.reviewReason ?? 'first_seen') : null,
      // Una persona que la devuelve a revisión ya lo sabe: no se avisa otra vez.
      notifiedAt: current.notifiedAt ?? now,
      updatedAt: now,
      updatedBy: person.id,
    };
    if (!(await store.saveApplication(next, current.revision))) return 'conflict';
    await this.#audit(
      `m365.application.${input.status}`,
      { type: 'm365_application', id: input.appId },
      person,
      input.reason,
      {
        from: current.status,
        revision: current.revision + 1,
        highRiskPermissions: current.permissions.filter(isHighRisk).length,
      },
    );
    return { ...next, revision: current.revision + 1 };
  }

  public async decideDelegation(
    input: DelegationApproval & {
      readonly delegate: string;
      readonly mailbox: string;
      readonly status: 'approved' | 'revoked';
      readonly expectedRevision: number;
    },
    person: Person,
  ): Promise<DelegationRecord | 'not_found' | 'conflict'> {
    const { tenantId, store } = this.options;
    const current = await store.delegation(tenantId, input.delegate, input.mailbox);
    if (!current && input.status === 'revoked') return 'not_found';
    if ((current?.revision ?? 0) !== input.expectedRevision) return 'conflict';
    const now = this.options.now();
    const next: DelegationRecord = {
      tenantId,
      delegate: input.delegate,
      mailbox: input.mailbox,
      rights: current?.rights ?? [],
      status: input.status,
      source: current?.source ?? 'manual',
      approver: input.approver,
      reason: input.reason,
      decidedAt: now,
      expiresAt: input.status === 'approved' ? input.expiresAt : null,
      firstSeenAt: current?.firstSeenAt ?? now,
      lastSeenAt: current?.lastSeenAt ?? now,
      revision: input.expectedRevision,
      updatedAt: now,
      updatedBy: person.id,
    };
    if (!(await store.saveDelegation(next, input.expectedRevision))) return 'conflict';
    await this.#audit(
      `m365.delegation.${input.status}`,
      {
        type: 'm365_mailbox_delegation',
        id: createHash('sha256')
          .update(`${tenantId}\0${input.delegate}\0${input.mailbox}`)
          .digest('hex')
          .slice(0, 32),
      },
      person,
      input.reason,
      {
        delegate: input.delegate,
        mailbox: input.mailbox,
        approver: input.approver,
        expiresAt: next.expiresAt?.toISOString() ?? 'none',
        revision: input.expectedRevision + 1,
      },
    );
    return { ...next, revision: input.expectedRevision + 1 };
  }

  /**
   * Carga los permisos de buzón de Exchange. Sin `approval` quedan pendientes: importar una lista no es
   * autorizarla. Con `approval`, quien importa declara quién la aprobó y por qué.
   */
  public async importDelegations(
    delegations: readonly ImportedDelegation[],
    person: Person,
    approval?: DelegationApproval,
  ): Promise<DelegationsSummary> {
    const { tenantId, store } = this.options;
    const now = this.options.now();
    const current = new Map(
      (await store.delegations(tenantId)).map((item) => [`${item.delegate}|${item.mailbox}`, item]),
    );
    let created = 0;
    let changed = 0;
    let unchanged = 0;
    let keptRevoked = 0;
    for (const item of delegations) {
      const before = current.get(`${item.delegate}|${item.mailbox}`);
      // Quien aprueba la lista no se autoriza a sí mismo: su propio acceso queda pendiente.
      const granted = approval && approval.approver !== item.delegate ? approval : undefined;
      if (before?.status === 'revoked') {
        keptRevoked += 1;
        continue;
      }
      if (before && !granted && before.rights.join() === item.rights.join()) {
        await store.touchDelegation(tenantId, item.delegate, item.mailbox, now);
        unchanged += 1;
        continue;
      }
      const saved = await store.saveDelegation(
        {
          tenantId,
          delegate: item.delegate,
          mailbox: item.mailbox,
          rights: item.rights,
          status: granted ? 'approved' : (before?.status ?? 'pending'),
          source: before?.source ?? 'import',
          approver: granted?.approver ?? before?.approver ?? null,
          reason: granted?.reason ?? before?.reason ?? null,
          decidedAt: granted ? now : (before?.decidedAt ?? null),
          expiresAt: granted ? granted.expiresAt : (before?.expiresAt ?? null),
          firstSeenAt: before?.firstSeenAt ?? now,
          lastSeenAt: now,
          revision: before?.revision ?? 0,
          updatedAt: now,
          updatedBy: person.id,
        },
        before?.revision ?? 0,
      );
      if (!saved) unchanged += 1;
      else if (before) changed += 1;
      else created += 1;
    }
    const summary = { total: delegations.length, created, changed, unchanged, keptRevoked };
    await this.#audit(
      'm365.registry.delegations_imported',
      { type: 'm365_registry', id: 'delegations' },
      person,
      approval?.reason ?? null,
      {
        ...summary,
        approved: approval !== undefined,
        ...(approval ? { approver: approval.approver } : {}),
      },
    );
    return summary;
  }

  async #audit(
    action: string,
    resource: { readonly type: string; readonly id: string },
    person: Person,
    reason: string | null,
    metadata: Readonly<Record<string, string | number | boolean>>,
  ): Promise<void> {
    await recordAudit(this.options.audit(), {
      id: randomUUID(),
      tenantId: this.options.tenantId,
      occurredAt: this.options.now(),
      actor: {
        id: person.id,
        type: person.id.startsWith('system:') ? 'service' : 'user',
        ...(person.sessionId ? { sessionId: person.sessionId } : {}),
      },
      action,
      resource,
      outcome: 'succeeded',
      correlationId: randomUUID(),
      ...(reason ? { reason } : {}),
      metadata,
    });
  }
}

/** Aviso único. Con permisos de alto riesgo sale como P2 (llega a Teams); sin ellos, P3 en la cola. */
export function newApplicationsNotice(
  tenantId: string,
  applications: readonly ApplicationRecord[],
  now: Date,
): DetectionCandidate {
  const risky = applications.some((app) => app.permissions.some(isHighRisk));
  const score = risky ? 65 : 40;
  // La revisión entra en la identidad: la misma novedad avisa una vez aunque se reintente.
  const members = applications.map((app) => `${app.appId}@${app.revision}`).sort();
  const identity = createHash('sha256')
    .update(`m365-registry\0${tenantId}\0${members.join('|')}`)
    .digest('hex');
  const nameOf = (app: ApplicationRecord) => (app.displayName ?? app.appId).slice(0, 80);
  const details = applications.slice(0, 5).map((app) => {
    const added = app.reviewReason === 'permissions_added';
    const why = added
      ? 'ganó permisos de alto riesgo'
      : app.reviewReason === 'replaced'
        ? 'se volvió a instalar'
        : 'es nueva en el tenant';
    const scopes = (added ? addedHighRisk(app) : app.permissions.filter(isHighRisk))
      .slice(0, 5)
      .map((item) => item.value)
      .join(', ');
    return `${nameOf(app)} ${why}${scopes ? `: ${scopes}` : ''}.`;
  });
  if (applications.length > 5) {
    details.push(`Y ${applications.length - 5} más en el registro de Microsoft 365.`);
  }
  return {
    id: candidateId(`m365-registry|candidate|${identity}`, new Date(0)),
    tenantId,
    eventRecordId: candidateId(`m365-registry|event|${identity}`, new Date(0)),
    eventUid: `m365-registry:${identity}`,
    idempotencyKey: identity,
    priority: risky ? 'P2' : 'P3',
    score,
    reasons: details.map((detail, index) => ({
      code: 'BASE_SEVERITY' as const,
      delta: index === 0 ? score : 0,
      detail,
    })),
    rulesetId: 'm365-registry',
    rulesetVersion: '1.0.0',
    occurredAt: now,
    createdAt: now,
    title:
      applications.length === 1
        ? `Aplicación de Microsoft 365 por revisar: ${nameOf(applications[0]!)}`
        : `${applications.length} aplicaciones de Microsoft 365 por revisar`,
    entityKeys: applications.slice(0, 8).map((app) => `cloud:m365-app:${app.appId}`),
    signal: 'persistence',
    ruleId: 'm365-registry:new-application',
    relatedAlertIds: [],
  };
}
