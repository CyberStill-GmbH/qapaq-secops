/**
 * Registro de accesos de Microsoft 365 (docs/34): aplicaciones conocidas y quién lee el buzón de quién.
 *
 * - `GET  /api/m365-registry` (`m365.registry.read`).
 * - `POST /api/m365-registry/applications/decision` y `/delegations/decision`: una decisión, con compare-and-set sobre
 *   `expectedRevision`.
 * - `POST /api/m365-registry/import`: archivo JSON/CSV de Exchange o la lista de aplicaciones.
 * - `POST /api/m365-registry/sync`: lee el tenant por Graph ahora.
 *
 * Las de escritura exigen `m365.registry.manage`, CSRF y sesión reciente: aquí se decide qué deja de
 * alertar.
 */

import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';

import { ApiError } from '../http/api-error.js';
import type { IncomingRequest } from '../http/http-contracts.js';
import { ImportFormatError, parseApplications, parseDelegations } from '../m365-registry/import.js';
import { parseApproval, parseReason } from '../m365-registry/input.js';
import { M365ReadError } from '../m365-registry/graph.js';
import {
  addedHighRisk,
  applicationsFreshness,
  APP_STATUSES,
  delegationValidity,
  guidOf,
  isHighRisk,
  isMicrosoftFirstParty,
  upnOf,
  type ApplicationRecord,
  type AppPermission,
  type DelegationRecord,
} from '../m365-registry/model.js';
import type { M365Registry } from '../m365-registry/service.js';
import type { SecOpsRuntime } from '../runtime/secops-runtime.js';
import { needsRecentAuth } from './notification-channels.controller.js';
import { mutatingActor, readingActor } from './session-actor.js';
import { SECOPS_RUNTIME } from './tokens.js';

type JsonBody = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is JsonBody =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const names = (permissions: readonly AppPermission[]) =>
  permissions.map((item) => ({ name: item.value, resource: item.resource, type: item.type }));

function applicationView(app: ApplicationRecord) {
  return {
    appId: app.appId,
    servicePrincipalId: app.servicePrincipalId,
    displayName: app.displayName,
    publisher: app.publisher,
    ownerTenantId: app.ownerTenantId,
    microsoft: isMicrosoftFirstParty(app),
    enabled: app.enabled,
    present: app.present,
    status: app.status,
    approvalSource: app.approvalSource,
    reviewReason: app.reviewReason,
    source: app.source,
    reason: app.reason,
    permissionCount: app.permissions.length,
    highRiskPermissions: names(app.permissions.filter(isHighRisk)),
    addedPermissions: app.reviewReason === 'permissions_added' ? names(addedHighRisk(app)) : [],
    firstSeenAt: app.firstSeenAt.toISOString(),
    lastSeenAt: app.lastSeenAt.toISOString(),
    revision: app.revision,
    updatedAt: app.updatedAt.toISOString(),
    updatedBy: app.updatedBy,
  };
}

function delegationView(item: DelegationRecord, now: Date) {
  return {
    delegate: item.delegate,
    mailbox: item.mailbox,
    rights: item.rights,
    status: item.status,
    validity: delegationValidity(item, now),
    source: item.source,
    approver: item.approver,
    reason: item.reason,
    decidedAt: item.decidedAt?.toISOString() ?? null,
    expiresAt: item.expiresAt?.toISOString() ?? null,
    firstSeenAt: item.firstSeenAt.toISOString(),
    lastSeenAt: item.lastSeenAt.toISOString(),
    revision: item.revision,
  };
}

@Controller('api/m365-registry')
export class M365RegistryController {
  public constructor(@Inject(SECOPS_RUNTIME) private readonly runtime: SecOpsRuntime) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  public async overview(@Req() request: IncomingRequest) {
    const { actor, correlationId } = await readingActor(this.runtime, request);
    if (!actor.capabilities.has('m365.registry.read')) {
      throw new ApiError('RESOURCE_UNAVAILABLE', correlationId);
    }
    const registry = this.#registry(correlationId);
    const now = this.runtime.now();
    const [state, applications, delegations] = await Promise.all([
      registry.store.state(actor.tenantId),
      registry.store.applications(actor.tenantId),
      registry.store.delegations(actor.tenantId),
    ]);
    return {
      correlationId,
      canManage: actor.capabilities.has('m365.registry.manage'),
      sync: {
        graphConfigured: registry.graphConfigured,
        // `stale` o `never`: las aplicaciones no silencian nada y todo vuelve a alertar.
        freshness: applicationsFreshness(state, now),
        baselineAt: state?.baselineAt?.toISOString() ?? null,
        lastAttemptAt: state?.lastAttemptAt?.toISOString() ?? null,
        lastSuccessAt: state?.lastSuccessAt?.toISOString() ?? null,
        lastSource: state?.lastSource ?? null,
        lastErrorCode: state?.lastErrorCode ?? null,
      },
      applications: applications.map(applicationView),
      delegations: delegations.map((item) => delegationView(item, now)),
    };
  }

  @Post('applications/decision')
  @HttpCode(200)
  public async decideApplication(@Req() request: IncomingRequest, @Body() input: unknown) {
    const { body, person, registry, invalid, correlationId } = await this.#manage(request, input);
    const status = APP_STATUSES.find((item) => item === body['status']) ?? invalid('status');
    const result = await registry.decideApplication(
      {
        appId: guidOf(body['appId']) ?? invalid('appId'),
        status,
        reason: parseReason(body['reason'], invalid),
        expectedRevision: revisionOf(body, invalid),
      },
      person,
    );
    return { correlationId, application: applicationView(this.#saved(result, correlationId)) };
  }

  @Post('delegations/decision')
  @HttpCode(200)
  public async decideDelegation(@Req() request: IncomingRequest, @Body() input: unknown) {
    const { body, person, registry, invalid, correlationId } = await this.#manage(request, input);
    const delegate = upnOf(body['delegate']) ?? invalid('delegate');
    const mailbox = upnOf(body['mailbox']) ?? invalid('mailbox');
    if (delegate === mailbox) invalid('mailbox');
    const status = body['status'];
    if (status !== 'approved' && status !== 'revoked') return invalid('status');
    const now = this.runtime.now();
    const approval = parseApproval(
      { ...body, ...(status === 'revoked' ? { expiresAt: null } : {}) },
      now,
      invalid,
    );
    // Nadie autoriza su propio acceso a un buzón ajeno.
    if (status === 'approved' && approval.approver === delegate) invalid('approver');
    const result = await registry.decideDelegation(
      { ...approval, delegate, mailbox, status, expectedRevision: revisionOf(body, invalid) },
      person,
    );
    return { correlationId, delegation: delegationView(this.#saved(result, correlationId), now) };
  }

  @Post('import')
  @HttpCode(200)
  public async import(@Req() request: IncomingRequest, @Body() input: unknown) {
    const { body, person, registry, invalid, correlationId } = await this.#manage(request, input);
    const content = body['content'];
    if (typeof content !== 'string') return invalid('content');
    try {
      if (body['kind'] === 'delegations') {
        const approval = isRecord(body['approval'])
          ? parseApproval(body['approval'], this.runtime.now(), invalid)
          : undefined;
        const parsed = parseDelegations(content);
        const summary = await registry.importDelegations(parsed.delegations, person, approval);
        return { correlationId, kind: 'delegations', ...summary, skipped: parsed.skipped };
      }
      if (body['kind'] !== 'applications') return invalid('kind');
      const summary = await registry.importApplications(parseApplications(content), person);
      if (!summary) throw new ApiError('STATE_CONFLICT', correlationId);
      return { correlationId, kind: 'applications', ...summary };
    } catch (error) {
      // El detalle (número de fila) ayuda a corregir el archivo y no repite su contenido.
      if (error instanceof ImportFormatError) return invalid(error.detail);
      throw error;
    }
  }

  @Post('sync')
  @HttpCode(200)
  public async sync(@Req() request: IncomingRequest) {
    const { registry, correlationId } = await this.#manage(request, {});
    try {
      const summary = await registry.syncNow();
      if (!summary) throw new ApiError('STATE_CONFLICT', correlationId);
      return { correlationId, ...summary };
    } catch (error) {
      // El código queda en el estado del registro y la consola lo explica.
      if (error instanceof M365ReadError) throw new ApiError('DEPENDENCY_DEGRADED', correlationId);
      throw error;
    }
  }

  #registry(correlationId: string): M365Registry {
    const registry = this.runtime.m365Registry;
    if (!registry) throw new ApiError('DEPENDENCY_DEGRADED', correlationId);
    return registry;
  }

  async #manage(request: IncomingRequest, input: unknown) {
    const { actor, session, correlationId } = await mutatingActor(this.runtime, request);
    if (!actor.capabilities.has('m365.registry.manage')) {
      throw new ApiError('RESOURCE_UNAVAILABLE', correlationId);
    }
    if (needsRecentAuth(actor, session, this.runtime.now())) {
      throw new ApiError('STEP_UP_REQUIRED', correlationId);
    }
    const invalid: (field: string) => never = (field) => {
      throw new ApiError('VALIDATION_FAILED', correlationId, [field]);
    };
    const body: JsonBody = isRecord(input) ? input : invalid('body');
    return {
      body,
      invalid,
      correlationId,
      registry: this.#registry(correlationId),
      person: { id: actor.subjectId, sessionId: actor.sessionId },
    };
  }

  #saved<T extends object>(result: T | 'not_found' | 'conflict', correlationId: string): T {
    if (result === 'not_found') throw new ApiError('RESOURCE_UNAVAILABLE', correlationId);
    if (result === 'conflict') throw new ApiError('STATE_CONFLICT', correlationId);
    return result;
  }
}

function revisionOf(body: JsonBody, invalid: (field: string) => never): number {
  const value = body['expectedRevision'];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : invalid('expectedRevision');
}
