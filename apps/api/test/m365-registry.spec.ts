/**
 * Registro de Microsoft 365 (docs/34): lectura de Graph, importación, conciliación, aviso único y
 * autorización de accesos. Todos los datos son sintéticos (`*.example`).
 */

import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { InMemoryAuditStore } from '@qapaq/audit';
import type { SecurityEvent } from '@qapaq/contracts';
import type { DetectionCandidate } from '@qapaq/detection';
import { normalizeWazuhAlert } from '@qapaq/telemetry/wazuh';

import type { IncomingRequest } from '../src/http/http-contracts.js';
import { GraphApplicationReader, M365ReadError } from '../src/m365-registry/graph.js';
import { parseApplications, parseDelegations } from '../src/m365-registry/import.js';
import { MICROSOFT_OWNER_TENANT, type ObservedApplication } from '../src/m365-registry/model.js';
import { M365Registry } from '../src/m365-registry/service.js';
import { InMemoryM365RegistryStore } from '../src/m365-registry/store.js';
import { SecOpsRuntime } from '../src/runtime/secops-runtime.js';
import { M365RegistryController } from '../src/soc/m365-registry.controller.js';

const TENANT = 'tenant-qapaq';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const guid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CRM = guid(1);
const BACKUP = guid(2);
const NEWCOMER = guid(3);
const MS_APP = guid(4);
const ASSISTANT = 'asistente@empresa.example';
const BOSS = 'gerencia@empresa.example';
const APPROVER = 'ti@empresa.example';
const PERSON = { id: 'user-1', sessionId: 'session-1' };

const app = (appId: string, patch: Partial<ObservedApplication> = {}): ObservedApplication => ({
  appId,
  servicePrincipalId: appId.replace('-4000-', '-4001-'),
  displayName: `App ${appId.slice(-1)}`,
  publisher: 'Proveedor',
  ownerTenantId: guid(900),
  enabled: true,
  permissions: [],
  ...patch,
});
const mailRead = { resource: 'graph', value: 'Mail.Read', type: 'application' } as const;
const userRead = { resource: 'graph', value: 'User.Read', type: 'delegated' } as const;

let sequence = 0;
/** Pasa por la normalización real: si cambia el mapeo de Office 365, estas pruebas lo notan. */
function access(ruleId: string, office365: Record<string, unknown>): SecurityEvent {
  sequence += 1;
  const outcome = normalizeWazuhAlert(
    {
      record: {
        sourceRecordId: `o365-${sequence}`,
        dataset: 'alerts',
        collectedAt: '2026-12-15T11:59:30.000Z',
        raw: {
          timestamp: '2026-12-15T11:59:00.000Z',
          rule: { id: ruleId, level: 6, description: 'Acceso a buzón', groups: ['office365', 'qapaq_m365'] },
          agent: { id: '000', name: 'wazuh-manager' },
          data: {
            integration: 'office365',
            office365: { Operation: 'MailItemsAccessed', Workload: 'Exchange', UserType: 0, ...office365 },
          },
        },
      },
      raw: {
        ref: `raw:${TENANT}/2026/12/15/o365-${sequence}`,
        sha256: 'ab'.repeat(32),
        mediaType: 'application/json',
        sizeBytes: 100,
      },
    },
    {
      tenantId: TENANT,
      instanceId: 'siem-lab',
      connector: 'qapaq-wazuh-indexer',
      connectorVersion: '1.0.0',
      receivedAt: new Date('2026-12-15T12:00:00.000Z'),
    },
  );
  if (outcome.status !== 'normalized') throw new Error('se esperaba normalización');
  return outcome.event;
}
const delegateRead = (patch: Record<string, unknown> = {}) =>
  access('100533', { UserId: ASSISTANT, MailboxOwnerUPN: BOSS, LogonType: 2, ...patch });
const appRead = (appId: string) =>
  access('100532', { UserId: BOSS, MailboxOwnerUPN: BOSS, LogonType: 0, ClientAppId: appId });

function harness(tenant: ObservedApplication[] = [app(CRM), app(BACKUP, { permissions: [mailRead] })]) {
  let now = new Date('2026-12-15T12:00:00.000Z');
  const store = new InMemoryM365RegistryStore();
  const audit = new InMemoryAuditStore();
  const notices: DetectionCandidate[] = [];
  const errors: unknown[] = [];
  const read = vi.fn(async (): Promise<readonly ObservedApplication[]> => tenant);
  const registry = new M365Registry({
    tenantId: TENANT,
    store,
    audit: () => audit,
    now: () => now,
    read,
    notify: async (notice) => void notices.push(notice),
    onError: (error) => void errors.push(error),
  });
  return {
    registry,
    store,
    audit,
    notices,
    errors,
    read,
    tenant,
    now: () => now,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}
const approval = { approver: APPROVER, reason: 'Asistente de gerencia', expiresAt: null };

describe('delegaciones de buzón', () => {
  it('la primera vez alerta y queda pendiente; aprobada, deja de alertar solo ese par', async () => {
    const { registry, store } = harness();
    expect(await registry.authorizes(delegateRead())).toBe(false);
    expect(await store.delegations(TENANT)).toMatchObject([
      { delegate: ASSISTANT, mailbox: BOSS, status: 'pending', source: 'audit', revision: 1 },
    ]);
    await registry.decideDelegation(
      { ...approval, delegate: ASSISTANT, mailbox: BOSS, status: 'approved', expectedRevision: 1 },
      PERSON,
    );
    expect(await registry.authorizes(delegateRead({ UserId: ASSISTANT.toUpperCase() }))).toBe(true);
    expect(await registry.authorizes(delegateRead({ MailboxOwnerUPN: 'finanzas@empresa.example' }))).toBe(false);
    expect(await registry.authorizes(delegateRead({ UserId: 'otro@empresa.example' }))).toBe(false);
  });

  it('vuelve a alertar al vencer, al revocarse y a los 180 días sin confirmar', async () => {
    const { registry, advance, now } = harness();
    const decide = (patch: object, expectedRevision: number) =>
      registry.decideDelegation(
        { ...approval, delegate: ASSISTANT, mailbox: BOSS, status: 'approved', expectedRevision, ...patch },
        PERSON,
      );
    await decide({ expiresAt: new Date(now().getTime() + DAY) }, 0);
    expect(await registry.authorizes(delegateRead())).toBe(true);
    advance(DAY);
    expect(await registry.authorizes(delegateRead())).toBe(false);
    await decide({}, 1);
    expect(await registry.authorizes(delegateRead())).toBe(true);
    advance(181 * DAY);
    expect(await registry.authorizes(delegateRead())).toBe(false);
    await decide({}, 2);
    await decide({ status: 'revoked' }, 3);
    expect(await registry.authorizes(delegateRead())).toBe(false);
  });

  it('no silencia otras reglas, aunque el par y la aplicación estén aprobados', async () => {
    const { registry } = harness();
    await registry.syncNow();
    await registry.importDelegations([{ delegate: ASSISTANT, mailbox: BOSS, rights: [] }], PERSON, approval);
    const fields = { UserId: ASSISTANT, MailboxOwnerUPN: BOSS, LogonType: 2, ClientAppId: CRM };
    expect(await registry.authorizes(access('100533', fields))).toBe(true);
    for (const rule of ['100535', '100510', '100536', '91532']) {
      expect(await registry.authorizes(access(rule, fields)), rule).toBe(false);
    }
    expect(await registry.authorizes(access('100533', { ...fields, Operation: 'New-InboxRule' }))).toBe(false);
  });

  it('una aplicación aprobada no autoriza a la persona que la usa, y una bloqueada anula el par', async () => {
    const { registry } = harness();
    await registry.syncNow();
    expect(await registry.authorizes(delegateRead({ ClientAppId: CRM }))).toBe(false);
    // Un actor ilegible sigue siendo una persona salvo que la auditoría diga que es una aplicación.
    expect(await registry.authorizes(delegateRead({ UserId: 'S-1-5-21-1', ClientAppId: CRM }))).toBe(false);
    expect(
      await registry.authorizes(delegateRead({ UserId: 'S-1-5-18', UserType: 5, LogonType: 1, ClientAppId: CRM })),
    ).toBe(true);
    await registry.importDelegations([{ delegate: ASSISTANT, mailbox: BOSS, rights: [] }], PERSON, approval);
    await registry.decideApplication(
      { appId: CRM, status: 'blocked', reason: 'No autorizada', expectedRevision: 1 },
      PERSON,
    );
    expect(await registry.authorizes(delegateRead({ ClientAppId: CRM }))).toBe(false);
  });

  it('importar sin aprobación deja pendiente; nadie se aprueba a sí mismo ni revive lo revocado', async () => {
    const { registry, store, audit } = harness();
    const list = [
      { delegate: ASSISTANT, mailbox: BOSS, rights: ['FullAccess'] },
      { delegate: APPROVER, mailbox: BOSS, rights: ['FullAccess'] },
    ];
    expect(await registry.importDelegations(list, PERSON)).toMatchObject({ created: 2 });
    expect((await store.delegations(TENANT)).map((item) => item.status)).toEqual(['pending', 'pending']);
    await registry.importDelegations(list, PERSON, approval);
    expect((await store.delegation(TENANT, ASSISTANT, BOSS))?.status).toBe('approved');
    expect((await store.delegation(TENANT, APPROVER, BOSS))?.status).toBe('pending');
    await registry.decideDelegation(
      { ...approval, delegate: ASSISTANT, mailbox: BOSS, status: 'revoked', expectedRevision: 2 },
      PERSON,
    );
    expect(await registry.importDelegations(list, PERSON, approval)).toMatchObject({ keptRevoked: 1 });
    expect((await store.delegation(TENANT, ASSISTANT, BOSS))?.status).toBe('revoked');
    const { events } = await audit.read({
      tenantId: TENANT,
      from: new Date(0),
      to: new Date('2030-01-01'),
      action: null,
      actorId: null,
      resourceType: null,
      resourceId: null,
      outcome: [],
      pageSize: 50,
      cursor: null,
    } as unknown as Parameters<typeof audit.read>[0]);
    expect(events.map((event) => event.action)).toEqual([
      'm365.registry.delegations_imported',
      'm365.registry.delegations_imported',
      'm365.delegation.revoked',
      'm365.registry.delegations_imported',
    ]);
  });
});

describe('aplicaciones', () => {
  it('la primera lectura aprueba lo instalado sin avisar; lo nuevo avisa una sola vez', async () => {
    const { registry, store, notices, tenant, advance } = harness();
    await registry.tick();
    expect((await store.applications(TENANT)).map((item) => item.approvalSource)).toEqual(['baseline', 'baseline']);
    expect(notices).toEqual([]);
    expect(await registry.authorizes(appRead(CRM))).toBe(true);

    tenant.push(
      app(NEWCOMER, { displayName: 'Lector de correo', permissions: [mailRead] }),
      app(MS_APP, { ownerTenantId: MICROSOFT_OWNER_TENANT }),
    );
    advance(7 * HOUR);
    await registry.tick();
    advance(7 * HOUR);
    await registry.tick();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ priority: 'P2', ruleId: 'm365-registry:new-application' });
    expect(notices[0]!.title).toContain('Lector de correo');
    expect(notices[0]!.reasons[0]!.detail).toContain('Mail.Read');
    expect(await store.application(TENANT, MS_APP)).toMatchObject({ status: 'approved', approvalSource: 'microsoft' });
    // Pendiente no es confiable: su lectura de correo sigue alertando.
    expect(await registry.authorizes(appRead(NEWCOMER))).toBe(false);
  });

  it('una aprobada que gana permisos de alto riesgo vuelve a revisión; uno menor no', async () => {
    const { registry, store, notices, tenant, advance } = harness();
    await registry.tick();
    tenant[0] = app(CRM, { permissions: [userRead] });
    advance(7 * HOUR);
    await registry.tick();
    expect((await store.application(TENANT, CRM))?.status).toBe('approved');
    tenant[0] = app(CRM, { permissions: [userRead, mailRead] });
    advance(7 * HOUR);
    await registry.tick();
    expect(await store.application(TENANT, CRM)).toMatchObject({
      status: 'new',
      approvalSource: null,
      reviewReason: 'permissions_added',
    });
    expect(notices).toHaveLength(1);
    expect(await registry.authorizes(appRead(CRM))).toBe(false);
    const { revision } = (await store.application(TENANT, CRM))!;
    await registry.decideApplication(
      { appId: CRM, status: 'approved', reason: 'Revisado con el proveedor', expectedRevision: revision },
      PERSON,
    );
    expect(await registry.authorizes(appRead(CRM))).toBe(true);
  });

  it('lo que aprende de la auditoría también avisa una vez y no se confía', async () => {
    const { registry, notices, advance } = harness();
    await registry.tick();
    expect(await registry.authorizes(appRead(NEWCOMER))).toBe(false);
    expect(await registry.authorizes(appRead(NEWCOMER))).toBe(false);
    advance(HOUR);
    await registry.tick();
    await registry.tick();
    expect(notices).toHaveLength(1);
  });

  it('sin registro, con la lectura vieja o si el almacén falla, alerta', async () => {
    const { registry, store, read, errors, advance } = harness();
    expect(await registry.authorizes(appRead(CRM))).toBe(false);
    await registry.syncNow();
    expect(await registry.authorizes(appRead(CRM))).toBe(true);
    read.mockRejectedValue(new M365ReadError('M365_PERMISSION_MISSING'));
    advance(49 * HOUR);
    await expect(registry.tick()).rejects.toThrow('M365_PERMISSION_MISSING');
    expect((await store.state(TENANT))?.lastErrorCode).toBe('M365_PERMISSION_MISSING');
    expect(await registry.authorizes(appRead(CRM))).toBe(false);
    // Tras un fallo espera media hora antes de volver a pedir.
    const calls = read.mock.calls.length;
    await registry.tick();
    expect(read).toHaveBeenCalledTimes(calls);
    vi.spyOn(store, 'state').mockRejectedValue(new Error('sin base'));
    expect(await registry.authorizes(appRead(CRM))).toBe(false);
    expect(errors).toHaveLength(1);
  });

  it('una aplicación retirada del tenant deja de estar autorizada', async () => {
    const { registry, tenant, advance, store } = harness();
    await registry.syncNow();
    tenant.shift();
    advance(7 * HOUR);
    await registry.syncNow();
    expect((await store.application(TENANT, CRM))?.present).toBe(false);
    expect(await registry.authorizes(appRead(CRM))).toBe(false);
  });
});

describe('lectura de Microsoft Graph', () => {
  const GRAPH_SP = guid(50);
  const ROLE = guid(51);
  const reply = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);
  const pages: Record<string, unknown> = {
    '/v1.0/servicePrincipals?page=2': { value: [{ id: guid(11), appId: CRM, displayName: 'CRM', accountEnabled: true }] },
    [`/v1.0/servicePrincipals/${GRAPH_SP}`]: { appRoles: [{ id: ROLE, value: 'Mail.Read' }] },
    [`/v1.0/servicePrincipals/${GRAPH_SP}/appRoleAssignedTo`]: {
      value: [
        { principalType: 'ServicePrincipal', principalId: guid(11), appRoleId: ROLE },
        { principalType: 'User', principalId: guid(11), appRoleId: ROLE },
      ],
    },
    '/v1.0/oauth2PermissionGrants': { value: [{ clientId: guid(11), resourceId: GRAPH_SP, scope: ' User.Read  offline_access' }] },
    '/v1.0/servicePrincipals': {
      value: [{ id: GRAPH_SP, appId: '00000003-0000-0000-c000-000000000000', appOwnerOrganizationId: MICROSOFT_OWNER_TENANT }],
      '@odata.nextLink': 'https://graph.microsoft.com/v1.0/servicePrincipals?page=2',
    },
  };
  const respond = (url: URL) => {
    const key = url.search === '?page=2' ? `${url.pathname}${url.search}` : url.pathname;
    return pages[key] ? reply(pages[key]) : reply({}, { status: 404 });
  };
  const reader = (fetch: (url: URL) => Response, sleep = vi.fn(async () => undefined)) => ({
    sleep,
    read: () =>
      new GraphApplicationReader({
        accessToken: async () => 'token',
        fetch: (async (url: URL) => fetch(url)) as unknown as typeof globalThis.fetch,
        sleep,
      }).read(),
  });

  it('sigue las páginas, espera el 429 y traduce los permisos', async () => {
    let throttled = false;
    const { read, sleep } = reader((url) => {
      if (throttled) return respond(url);
      throttled = true;
      return reply({}, { status: 429, headers: { 'retry-after': '7' } });
    });
    const applications = await read();
    expect(sleep).toHaveBeenCalledWith(7_000);
    expect(applications).toHaveLength(2);
    expect(applications.find((item) => item.appId === CRM)?.permissions).toEqual([
      { resource: 'graph', value: 'Mail.Read', type: 'application' },
      { resource: 'graph', value: 'offline_access', type: 'delegated' },
      { resource: 'graph', value: 'User.Read', type: 'delegated' },
    ]);
  });

  it('falla entera si falta el permiso, si no cede el límite o si el enlace sale de Graph', async () => {
    const code = (fetch: (url: URL) => Response) =>
      reader(fetch)
        .read()
        .then(
          () => 'ok',
          (error: unknown) => (error as M365ReadError).code,
        );
    expect(await code((url) => (url.pathname.endsWith('Grants') ? reply({}, { status: 403 }) : respond(url)))).toBe(
      'M365_PERMISSION_MISSING',
    );
    expect(await code(() => reply({}, { status: 429 }))).toBe('M365_THROTTLED');
    expect(await code(() => reply({ value: [], '@odata.nextLink': 'https://otro.example/x' }))).toBe('M365_RESPONSE_INVALID');
    expect(await code(() => reply({ value: [] }))).toBe('M365_RESPONSE_INVALID');
  });
});

describe('archivos importados', () => {
  it('lee el CSV y el JSON de Exchange, une permisos y omite lo que no es una persona', () => {
    const csv =
      '﻿#TYPE Selected\r\n"Mailbox","User","AccessRights","Deny"\r\n' +
      `"${BOSS}","${ASSISTANT}","FullAccess, ReadPermission","False"\r\n` +
      `"${BOSS}","${ASSISTANT}","SendAs","False"\r\n` +
      `"${BOSS}","NT AUTHORITY\\SELF","FullAccess","False"\r\n` +
      `"${BOSS}","otro@empresa.example","FullAccess","True"\r\n`;
    expect(parseDelegations(csv)).toEqual({
      delegations: [{ delegate: ASSISTANT, mailbox: BOSS, rights: ['FullAccess', 'ReadPermission', 'SendAs'] }],
      skipped: 2,
    });
    expect(
      parseDelegations(JSON.stringify({ Mailbox: BOSS, User: ASSISTANT, AccessRights: ['FullAccess'] })).delegations,
    ).toHaveLength(1);
  });

  it('rechaza el archivo entero con el número de fila y sin repetir su contenido', () => {
    const bad = JSON.stringify([
      { mailbox: BOSS, user: ASSISTANT },
      { mailbox: 'sin dirección', user: ASSISTANT },
    ]);
    expect(() => parseDelegations(bad)).toThrow(/fila 2/u);
    expect(() => parseDelegations('')).toThrow(/vacío/u);
    expect(() => parseApplications(JSON.stringify([{ appId: 'x' }]))).toThrow(/fila 1/u);
    const csv = `appId,displayName,ownerTenantId,permissions\n${CRM},CRM,,graph:Mail.Read:application`;
    expect(() => parseApplications(csv)).toThrow(/lista completa/u);
    expect(parseApplications(`${csv}\n${MS_APP},Outlook,${MICROSOFT_OWNER_TENANT},`)).toMatchObject([
      { appId: CRM, permissions: [mailRead] },
      { appId: MS_APP, permissions: [] },
    ]);
  });
});

describe('API y promoción', () => {
  function api(options: { capabilities?: string[]; roles?: string[]; sessionAgeMs?: number } = {}) {
    const base = harness();
    const runtime = {
      m365Registry: base.registry,
      now: base.now,
      csrfTokenFor: () => 'csrf',
      resolveActor: async () => ({
        ok: true,
        actor: {
          tenantId: TENANT,
          subjectId: 'user-1',
          sessionId: 'session-1',
          roles: options.roles ?? ['qapaq.platform.admin'],
          capabilities: new Set(options.capabilities ?? ['m365.registry.read', 'm365.registry.manage']),
        },
        session: { id: 'session-1', createdAt: new Date(base.now().getTime() - (options.sessionAgeMs ?? 0)) },
      }),
    } as unknown as SecOpsRuntime;
    return { ...base, controller: new M365RegistryController(runtime) };
  }
  const request = (csrf = 'csrf'): IncomingRequest => ({
    headers: { cookie: 'qapaq_session=session-1', 'x-csrf-token': csrf },
    ip: '127.0.0.1',
  });
  const status = (action: Promise<unknown>) =>
    action.then(
      () => 200,
      (error: unknown) => (error as HttpException).getStatus(),
    );
  const grant = { delegate: ASSISTANT, mailbox: BOSS, status: 'approved', expectedRevision: 0, ...approval };

  it('aprueba con revisión y lo muestra en la lista', async () => {
    const { controller } = api();
    const saved = await controller.decideDelegation(request(), { ...grant, expiresAt: '2027-01-31' });
    expect(saved.delegation).toMatchObject({ validity: 'valid', expiresAt: '2027-02-01T04:59:59.000Z' });
    expect(await status(controller.decideDelegation(request(), grant))).toBe(409);
    const list = await controller.overview(request());
    expect(list).toMatchObject({ canManage: true, sync: { freshness: 'never' }, applications: [] });
    expect(list.delegations).toHaveLength(1);
  });

  it('exige permiso, CSRF, sesión reciente y datos completos', async () => {
    const { controller } = api();
    expect(await status(controller.decideDelegation(request('otro'), grant))).toBe(403);
    for (const patch of [
      { approver: ASSISTANT },
      { approver: 'x' },
      { reason: 'no' },
      { mailbox: ASSISTANT },
      { mailbox: '*@empresa.example' },
      { expiresAt: '2020-01-01' },
      { expectedRevision: -1 },
    ]) {
      expect(await status(controller.decideDelegation(request(), { ...grant, ...patch })), JSON.stringify(patch)).toBe(422);
    }
    const reader = api({ capabilities: ['m365.registry.read'], roles: ['qapaq.soc.analyst'] });
    expect((await reader.controller.overview(request())).canManage).toBe(false);
    expect(await status(reader.controller.decideDelegation(request(), grant))).toBe(404);
    expect(await status(reader.controller.sync(request()))).toBe(404);
    const old = api({ roles: ['qapaq.soc.lead'], sessionAgeMs: DAY });
    expect(await status(old.controller.import(request(), { kind: 'delegations', content: '[]' }))).toBe(403);
    expect(await status(api({ capabilities: [] }).controller.overview(request()))).toBe(404);
  });

  it('sincroniza, importa y explica el archivo inválido', async () => {
    const { controller, read } = api();
    expect(await controller.sync(request())).toMatchObject({ total: 2, created: 2, baseline: true });
    read.mockRejectedValue(new M365ReadError('M365_PERMISSION_MISSING'));
    expect(await status(controller.sync(request()))).toBe(503);
    expect((await controller.overview(request())).sync.lastErrorCode).toBe('M365_PERMISSION_MISSING');
    expect(
      await controller.import(request(), {
        kind: 'delegations',
        content: JSON.stringify([{ mailbox: BOSS, user: ASSISTANT }]),
      }),
    ).toMatchObject({ kind: 'delegations', created: 1, skipped: 0 });
    expect(await status(controller.import(request(), { kind: 'delegations', content: 'x' }))).toBe(422);
  });

  it('promoteEvent no abre alerta para un acceso autorizado', async () => {
    const promote = SecOpsRuntime.prototype.promoteEvent;
    const authorizes = vi.fn(async () => true);
    expect(await promote.call({ m365Registry: { authorizes } } as unknown as SecOpsRuntime, delegateRead())).toBe('suppressed');
    expect(authorizes).toHaveBeenCalledOnce();
  });
});
