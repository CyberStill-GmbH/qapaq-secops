import { Prisma, type PrismaClient } from '../generated/client/client.js';
import { createDatabaseClient, type DatabaseConnectionOptions } from './client.js';

interface PermissionRow {
  readonly resource: string;
  readonly value: string;
  readonly type: 'application' | 'delegated';
}

export interface M365ApplicationRow {
  readonly tenantId: string;
  readonly appId: string;
  readonly servicePrincipalId: string | null;
  readonly displayName: string | null;
  readonly publisher: string | null;
  readonly ownerTenantId: string | null;
  readonly enabled: boolean;
  readonly present: boolean;
  readonly permissions: readonly PermissionRow[];
  readonly approvedPermissions: readonly PermissionRow[];
  readonly status: 'new' | 'approved' | 'blocked';
  readonly approvalSource: 'baseline' | 'microsoft' | 'review' | null;
  readonly reviewReason: 'first_seen' | 'permissions_added' | 'replaced' | null;
  readonly source: 'graph' | 'import' | 'audit' | 'manual';
  readonly reason: string | null;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
  readonly notifiedAt: Date | null;
  readonly revision: number;
  readonly updatedAt: Date;
  readonly updatedBy: string;
}

export interface M365DelegationRow {
  readonly tenantId: string;
  readonly delegate: string;
  readonly mailbox: string;
  readonly rights: readonly string[];
  readonly status: 'pending' | 'approved' | 'revoked';
  readonly source: 'graph' | 'import' | 'audit' | 'manual';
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

export interface M365RegistryStateRow {
  readonly tenantId: string;
  readonly baselineAt: Date | null;
  readonly lastAttemptAt: Date | null;
  readonly lastSuccessAt: Date | null;
  readonly lastSource: 'graph' | 'import' | null;
  readonly lastErrorCode: string | null;
}

const APP = Prisma.sql`
  "tenant_id" AS "tenantId", "app_id"::text AS "appId", "service_principal_id"::text AS "servicePrincipalId",
  "display_name" AS "displayName", "publisher", "owner_tenant_id"::text AS "ownerTenantId", "enabled", "present",
  "permissions", "approved_permissions" AS "approvedPermissions", "status", "approval_source" AS "approvalSource",
  "review_reason" AS "reviewReason", "source", "reason", "first_seen_at" AS "firstSeenAt",
  "last_seen_at" AS "lastSeenAt", "notified_at" AS "notifiedAt", "revision", "updated_at" AS "updatedAt",
  "updated_by" AS "updatedBy"`;

const PAIR = Prisma.sql`
  "tenant_id" AS "tenantId", "delegate", "mailbox", "rights", "status", "source", "approver", "reason",
  "decided_at" AS "decidedAt", "expires_at" AS "expiresAt", "first_seen_at" AS "firstSeenAt",
  "last_seen_at" AS "lastSeenAt", "revision", "updated_at" AS "updatedAt", "updated_by" AS "updatedBy"`;

/** Registro de accesos de Microsoft 365: filas con revisión (compare-and-set) y lease de sincronización. */
export class PrismaM365RegistryStore {
  private constructor(private readonly client: PrismaClient) {}

  public static connect(options: DatabaseConnectionOptions): PrismaM365RegistryStore {
    return new PrismaM365RegistryStore(createDatabaseClient(options));
  }

  public async ready(): Promise<void> {
    await this.client.$queryRaw`SELECT "tenant_id" FROM "m365_registry_state" LIMIT 0`;
  }

  public close(): Promise<void> {
    return this.client.$disconnect();
  }

  public async state(tenantId: string): Promise<M365RegistryStateRow | undefined> {
    const rows = await this.client.$queryRaw<M365RegistryStateRow[]>`
      SELECT "tenant_id" AS "tenantId", "baseline_at" AS "baselineAt", "last_attempt_at" AS "lastAttemptAt",
             "last_success_at" AS "lastSuccessAt", "last_source" AS "lastSource", "last_error_code" AS "lastErrorCode"
        FROM "m365_registry_state" WHERE "tenant_id" = ${tenantId}`;
    return rows[0];
  }

  public async applications(tenantId: string): Promise<readonly M365ApplicationRow[]> {
    return this.client.$queryRaw<M365ApplicationRow[]>`
      SELECT ${APP} FROM "m365_applications" WHERE "tenant_id" = ${tenantId} ORDER BY "app_id" LIMIT 10000`;
  }

  public async application(tenantId: string, appId: string): Promise<M365ApplicationRow | undefined> {
    const rows = await this.client.$queryRaw<M365ApplicationRow[]>`
      SELECT ${APP} FROM "m365_applications" WHERE "tenant_id" = ${tenantId} AND "app_id" = ${appId}::uuid`;
    return rows[0];
  }

  public async saveApplication(row: M365ApplicationRow, expectedRevision: number): Promise<boolean> {
    const permissions = JSON.stringify(row.permissions);
    const approved = JSON.stringify(row.approvedPermissions);
    const count =
      expectedRevision === 0
        ? await this.client.$executeRaw`
            INSERT INTO "m365_applications"
              ("tenant_id", "app_id", "service_principal_id", "display_name", "publisher", "owner_tenant_id",
               "enabled", "present", "permissions", "approved_permissions", "status", "approval_source",
               "review_reason", "source", "reason", "first_seen_at", "last_seen_at", "notified_at", "revision",
               "updated_at", "updated_by")
            VALUES
              (${row.tenantId}, ${row.appId}::uuid, ${row.servicePrincipalId}::uuid, ${row.displayName},
               ${row.publisher}, ${row.ownerTenantId}::uuid, ${row.enabled}, ${row.present}, ${permissions}::jsonb,
               ${approved}::jsonb, ${row.status}, ${row.approvalSource}, ${row.reviewReason}, ${row.source},
               ${row.reason}, ${row.firstSeenAt}, ${row.lastSeenAt}, ${row.notifiedAt}, 1, ${row.updatedAt},
               ${row.updatedBy})
            ON CONFLICT ("tenant_id", "app_id") DO NOTHING`
        : await this.client.$executeRaw`
            UPDATE "m365_applications"
               SET "service_principal_id" = ${row.servicePrincipalId}::uuid, "display_name" = ${row.displayName},
                   "publisher" = ${row.publisher}, "owner_tenant_id" = ${row.ownerTenantId}::uuid,
                   "enabled" = ${row.enabled}, "present" = ${row.present}, "permissions" = ${permissions}::jsonb,
                   "approved_permissions" = ${approved}::jsonb, "status" = ${row.status},
                   "approval_source" = ${row.approvalSource}, "review_reason" = ${row.reviewReason},
                   "source" = ${row.source}, "reason" = ${row.reason},
                   "last_seen_at" = greatest("last_seen_at", ${row.lastSeenAt}::timestamptz),
                   "notified_at" = ${row.notifiedAt}, "revision" = "revision" + 1,
                   "updated_at" = ${row.updatedAt}, "updated_by" = ${row.updatedBy}
             WHERE "tenant_id" = ${row.tenantId} AND "app_id" = ${row.appId}::uuid
               AND "revision" = ${expectedRevision}::int`;
    return count === 1;
  }

  public async touchApplications(tenantId: string, appIds: readonly string[], at: Date): Promise<void> {
    if (appIds.length === 0) return;
    await this.client.$executeRaw`
      UPDATE "m365_applications" SET "last_seen_at" = ${at}
       WHERE "tenant_id" = ${tenantId} AND "app_id" = ANY(${[...appIds]}::uuid[]) AND "last_seen_at" < ${at}`;
  }

  public async markAbsent(tenantId: string, before: Date, at: Date): Promise<number> {
    return this.client.$executeRaw`
      UPDATE "m365_applications"
         SET "present" = FALSE, "revision" = "revision" + 1, "updated_at" = ${at}
       WHERE "tenant_id" = ${tenantId} AND "present" AND "last_seen_at" < ${before}`;
  }

  public async markNotified(tenantId: string, appIds: readonly string[], at: Date): Promise<void> {
    if (appIds.length === 0) return;
    await this.client.$executeRaw`
      UPDATE "m365_applications" SET "notified_at" = ${at}
       WHERE "tenant_id" = ${tenantId} AND "app_id" = ANY(${[...appIds]}::uuid[])`;
  }

  public async delegations(tenantId: string): Promise<readonly M365DelegationRow[]> {
    return this.client.$queryRaw<M365DelegationRow[]>`
      SELECT ${PAIR} FROM "m365_mailbox_delegations" WHERE "tenant_id" = ${tenantId}
       ORDER BY "mailbox", "delegate" LIMIT 20000`;
  }

  public async delegation(
    tenantId: string,
    delegate: string,
    mailbox: string,
  ): Promise<M365DelegationRow | undefined> {
    const rows = await this.client.$queryRaw<M365DelegationRow[]>`
      SELECT ${PAIR} FROM "m365_mailbox_delegations"
       WHERE "tenant_id" = ${tenantId} AND "delegate" = ${delegate} AND "mailbox" = ${mailbox}`;
    return rows[0];
  }

  public async saveDelegation(row: M365DelegationRow, expectedRevision: number): Promise<boolean> {
    const count =
      expectedRevision === 0
        ? await this.client.$executeRaw`
            INSERT INTO "m365_mailbox_delegations"
              ("tenant_id", "delegate", "mailbox", "rights", "status", "source", "approver", "reason", "decided_at",
               "expires_at", "first_seen_at", "last_seen_at", "revision", "updated_at", "updated_by")
            VALUES
              (${row.tenantId}, ${row.delegate}, ${row.mailbox}, ${[...row.rights]}::text[], ${row.status},
               ${row.source}, ${row.approver}, ${row.reason}, ${row.decidedAt}, ${row.expiresAt}, ${row.firstSeenAt},
               ${row.lastSeenAt}, 1, ${row.updatedAt}, ${row.updatedBy})
            ON CONFLICT ("tenant_id", "delegate", "mailbox") DO NOTHING`
        : await this.client.$executeRaw`
            UPDATE "m365_mailbox_delegations"
               SET "rights" = ${[...row.rights]}::text[], "status" = ${row.status}, "source" = ${row.source},
                   "approver" = ${row.approver}, "reason" = ${row.reason}, "decided_at" = ${row.decidedAt},
                   "expires_at" = ${row.expiresAt},
                   "last_seen_at" = greatest("last_seen_at", ${row.lastSeenAt}::timestamptz),
                   "revision" = "revision" + 1, "updated_at" = ${row.updatedAt}, "updated_by" = ${row.updatedBy}
             WHERE "tenant_id" = ${row.tenantId} AND "delegate" = ${row.delegate} AND "mailbox" = ${row.mailbox}
               AND "revision" = ${expectedRevision}::int`;
    return count === 1;
  }

  public async touchDelegation(tenantId: string, delegate: string, mailbox: string, at: Date): Promise<void> {
    await this.client.$executeRaw`
      UPDATE "m365_mailbox_delegations" SET "last_seen_at" = ${at}
       WHERE "tenant_id" = ${tenantId} AND "delegate" = ${delegate} AND "mailbox" = ${mailbox}
         AND "last_seen_at" < ${at}`;
  }

  public async acquireSync(tenantId: string, owner: string, now: Date, leaseMs: number): Promise<boolean> {
    const until = new Date(now.getTime() + leaseMs);
    const count = await this.client.$executeRaw`
      INSERT INTO "m365_registry_state" ("tenant_id", "last_attempt_at", "lease_owner", "lease_until")
      VALUES (${tenantId}, ${now}, ${owner}, ${until})
      ON CONFLICT ("tenant_id") DO UPDATE
         SET "last_attempt_at" = ${now}, "lease_owner" = ${owner}, "lease_until" = ${until}
       WHERE "m365_registry_state"."lease_owner" IS NULL OR "m365_registry_state"."lease_owner" = ${owner}
          OR "m365_registry_state"."lease_until" <= ${now}`;
    return count === 1;
  }

  public async finishSync(
    tenantId: string,
    owner: string,
    result: { readonly at: Date; readonly source: 'graph' | 'import'; readonly errorCode: string | null },
  ): Promise<boolean> {
    const count = result.errorCode
      ? await this.client.$executeRaw`
          UPDATE "m365_registry_state"
             SET "last_error_code" = ${result.errorCode}, "lease_owner" = NULL, "lease_until" = NULL
           WHERE "tenant_id" = ${tenantId} AND "lease_owner" = ${owner}`
      : await this.client.$executeRaw`
          UPDATE "m365_registry_state"
             SET "baseline_at" = coalesce("baseline_at", ${result.at}::timestamptz), "last_success_at" = ${result.at},
                 "last_source" = ${result.source}, "last_error_code" = NULL, "lease_owner" = NULL, "lease_until" = NULL
           WHERE "tenant_id" = ${tenantId} AND "lease_owner" = ${owner}`;
    return count === 1;
  }
}
