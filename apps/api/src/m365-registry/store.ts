/** Persistencia del registro de Microsoft 365: filas con revisión (compare-and-set) y un lease de sincronización. */
import type { ApplicationRecord, DelegationRecord, RegistryState } from './model.js';

export interface M365RegistryStore {
  state(tenantId: string): Promise<RegistryState | undefined>;
  applications(tenantId: string): Promise<readonly ApplicationRecord[]>;
  application(tenantId: string, appId: string): Promise<ApplicationRecord | undefined>;
  /** `expectedRevision` 0 crea; si no coincide devuelve `false` y no escribe. */
  saveApplication(record: ApplicationRecord, expectedRevision: number): Promise<boolean>;
  /** Solo la fecha de vista: no gasta revisión ni pisa una decisión en curso. */
  touchApplications(tenantId: string, appIds: readonly string[], at: Date): Promise<void>;
  /** Marca como ausentes las que no se vieron desde `before` (solo tras una lectura completa). */
  markAbsent(tenantId: string, before: Date, at: Date): Promise<number>;
  markNotified(tenantId: string, appIds: readonly string[], at: Date): Promise<void>;
  delegations(tenantId: string): Promise<readonly DelegationRecord[]>;
  delegation(tenantId: string, delegate: string, mailbox: string): Promise<DelegationRecord | undefined>;
  saveDelegation(record: DelegationRecord, expectedRevision: number): Promise<boolean>;
  touchDelegation(tenantId: string, delegate: string, mailbox: string, at: Date): Promise<void>;
  /** Un solo proceso sincroniza a la vez; el lease vence solo si el proceso muere. */
  acquireSync(tenantId: string, owner: string, now: Date, leaseMs: number): Promise<boolean>;
  /** Cierra la pasada. Devuelve `false` si el lease ya es de otro. */
  finishSync(tenantId: string, owner: string, result: SyncResult): Promise<boolean>;
}

export interface SyncResult {
  readonly at: Date;
  readonly source: 'graph' | 'import';
  readonly errorCode: string | null;
}

/** Para perfiles sin PostgreSQL (desarrollo y pruebas): mismas reglas, sin persistencia. */
export class InMemoryM365RegistryStore implements M365RegistryStore {
  private readonly apps = new Map<string, ApplicationRecord>();
  private readonly pairs = new Map<string, DelegationRecord>();
  private readonly states = new Map<string, RegistryState>();
  private readonly leases = new Map<string, { owner: string; until: number }>();

  public async state(tenantId: string) {
    return this.states.get(tenantId);
  }

  public async applications(tenantId: string) {
    return [...this.apps.values()].filter((app) => app.tenantId === tenantId);
  }

  public async application(tenantId: string, appId: string) {
    return this.apps.get(`${tenantId}|${appId}`);
  }

  public async saveApplication(record: ApplicationRecord, expectedRevision: number) {
    const key = `${record.tenantId}|${record.appId}`;
    if ((this.apps.get(key)?.revision ?? 0) !== expectedRevision) return false;
    this.apps.set(key, { ...record, revision: expectedRevision + 1 });
    return true;
  }

  public async touchApplications(tenantId: string, appIds: readonly string[], at: Date) {
    for (const appId of appIds) {
      const app = this.apps.get(`${tenantId}|${appId}`);
      if (app && app.lastSeenAt < at) this.apps.set(`${tenantId}|${appId}`, { ...app, lastSeenAt: at });
    }
  }

  public async markAbsent(tenantId: string, before: Date, at: Date) {
    let count = 0;
    for (const [key, app] of this.apps) {
      if (app.tenantId !== tenantId || !app.present || app.lastSeenAt >= before) continue;
      this.apps.set(key, { ...app, present: false, revision: app.revision + 1, updatedAt: at });
      count += 1;
    }
    return count;
  }

  public async markNotified(tenantId: string, appIds: readonly string[], at: Date) {
    for (const appId of appIds) {
      const app = this.apps.get(`${tenantId}|${appId}`);
      if (app) this.apps.set(`${tenantId}|${appId}`, { ...app, notifiedAt: at });
    }
  }

  public async delegations(tenantId: string) {
    return [...this.pairs.values()].filter((pair) => pair.tenantId === tenantId);
  }

  public async delegation(tenantId: string, delegate: string, mailbox: string) {
    return this.pairs.get(`${tenantId}|${delegate}|${mailbox}`);
  }

  public async saveDelegation(record: DelegationRecord, expectedRevision: number) {
    const key = `${record.tenantId}|${record.delegate}|${record.mailbox}`;
    if ((this.pairs.get(key)?.revision ?? 0) !== expectedRevision) return false;
    this.pairs.set(key, { ...record, revision: expectedRevision + 1 });
    return true;
  }

  public async touchDelegation(tenantId: string, delegate: string, mailbox: string, at: Date) {
    const key = `${tenantId}|${delegate}|${mailbox}`;
    const pair = this.pairs.get(key);
    if (pair && pair.lastSeenAt < at) this.pairs.set(key, { ...pair, lastSeenAt: at });
  }

  public async acquireSync(tenantId: string, owner: string, now: Date, leaseMs: number) {
    const lease = this.leases.get(tenantId);
    if (lease && lease.owner !== owner && lease.until > now.getTime()) return false;
    this.leases.set(tenantId, { owner, until: now.getTime() + leaseMs });
    const state = this.states.get(tenantId);
    this.states.set(tenantId, {
      tenantId,
      baselineAt: state?.baselineAt ?? null,
      lastSuccessAt: state?.lastSuccessAt ?? null,
      lastSource: state?.lastSource ?? null,
      lastErrorCode: state?.lastErrorCode ?? null,
      lastAttemptAt: now,
    });
    return true;
  }

  public async finishSync(tenantId: string, owner: string, result: SyncResult) {
    const state = this.states.get(tenantId);
    if (!state || this.leases.get(tenantId)?.owner !== owner) return false;
    this.leases.delete(tenantId);
    this.states.set(
      tenantId,
      result.errorCode
        ? { ...state, lastErrorCode: result.errorCode }
        : {
            ...state,
            baselineAt: state.baselineAt ?? result.at,
            lastSuccessAt: result.at,
            lastSource: result.source,
            lastErrorCode: null,
          },
    );
    return true;
  }
}
