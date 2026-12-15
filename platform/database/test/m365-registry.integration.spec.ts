/**
 * Registro de Microsoft 365 contra PostgreSQL real (docs/34). Se ejecuta con `M365_TEST_DATABASE_URL`
 * (idealmente con el rol del API, que no tiene DELETE); sin ella se omite.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  PrismaM365RegistryStore,
  type M365ApplicationRow,
  type M365DelegationRow,
} from '../src/m365-registry-store.js';

const url = process.env['M365_TEST_DATABASE_URL'];

describe.skipIf(!url)('registro de Microsoft 365 en PostgreSQL', () => {
  it('guarda con revisión, marca ausentes y entrega el lease a un solo proceso', async () => {
    const store = PrismaM365RegistryStore.connect({ connectionString: url! });
    const tenantId = randomUUID();
    const appId = randomUUID();
    const at = new Date('2026-12-15T12:00:00.123Z');
    const later = new Date(at.getTime() + 60_000);
    const permission = { resource: 'graph', value: 'Mail.Read', type: 'application' } as const;
    const application: M365ApplicationRow = {
      tenantId,
      appId,
      servicePrincipalId: randomUUID(),
      displayName: 'App sintética',
      publisher: null,
      ownerTenantId: null,
      enabled: true,
      present: true,
      permissions: [permission],
      approvedPermissions: [permission],
      status: 'approved',
      approvalSource: 'baseline',
      reviewReason: null,
      source: 'graph',
      reason: null,
      firstSeenAt: at,
      lastSeenAt: at,
      notifiedAt: null,
      revision: 0,
      updatedAt: at,
      updatedBy: 'system:prueba',
    };
    const delegation: M365DelegationRow = {
      tenantId,
      delegate: 'asistente@empresa.example',
      mailbox: 'gerencia@empresa.example',
      rights: ['FullAccess'],
      status: 'approved',
      source: 'manual',
      approver: 'ti@empresa.example',
      reason: 'Prueba de almacén',
      decidedAt: at,
      expiresAt: null,
      firstSeenAt: at,
      lastSeenAt: at,
      revision: 0,
      updatedAt: at,
      updatedBy: 'user-1',
    };
    try {
      await store.ready();
      expect(await store.saveApplication(application, 0)).toBe(true);
      expect(await store.saveApplication(application, 0)).toBe(false);
      expect(await store.application(tenantId, appId)).toEqual({ ...application, revision: 1 });
      const review = {
        ...application,
        status: 'new',
        approvalSource: null,
        reviewReason: 'permissions_added',
      } as const;
      expect(await store.saveApplication(review, 9)).toBe(false);
      expect(await store.saveApplication(review, 1)).toBe(true);
      await store.markNotified(tenantId, [appId], at);
      expect((await store.application(tenantId, appId))?.notifiedAt).toEqual(at);
      await store.touchApplications(tenantId, [appId], later);
      expect(await store.markAbsent(tenantId, later, later)).toBe(0);
      expect(await store.markAbsent(tenantId, new Date(later.getTime() + 1), later)).toBe(1);
      expect(await store.applications(tenantId)).toMatchObject([{ present: false, revision: 3 }]);

      expect(await store.saveDelegation(delegation, 0)).toBe(true);
      expect(await store.saveDelegation(delegation, 0)).toBe(false);
      const { delegate, mailbox } = delegation;
      expect(await store.delegation(tenantId, delegate, mailbox)).toEqual({ ...delegation, revision: 1 });
      expect(await store.saveDelegation({ ...delegation, status: 'revoked' }, 1)).toBe(true);
      await store.touchDelegation(tenantId, delegate, mailbox, later);
      expect(await store.delegations(tenantId)).toMatchObject([
        { status: 'revoked', revision: 2, lastSeenAt: later },
      ]);

      expect(await store.acquireSync(tenantId, 'a', at, 60_000)).toBe(true);
      expect(await store.acquireSync(tenantId, 'b', at, 60_000)).toBe(false);
      // Vencido el lease, otro proceso lo toma y el anterior ya no puede cerrar.
      expect(await store.acquireSync(tenantId, 'b', later, 60_000)).toBe(true);
      expect(await store.finishSync(tenantId, 'a', { at, source: 'graph', errorCode: null })).toBe(false);
      expect(await store.finishSync(tenantId, 'b', { at: later, source: 'graph', errorCode: null })).toBe(true);
      expect(await store.state(tenantId)).toMatchObject({ baselineAt: later, lastSource: 'graph', lastErrorCode: null });
      await store.acquireSync(tenantId, 'b', later, 60_000);
      await store.finishSync(tenantId, 'b', { at: later, source: 'graph', errorCode: 'M365_THROTTLED' });
      expect(await store.state(tenantId)).toMatchObject({ lastSuccessAt: later, lastErrorCode: 'M365_THROTTLED' });
    } finally {
      await store.close();
    }
  });
});
