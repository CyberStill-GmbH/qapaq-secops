/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

import type { QapaqApiClient } from './client';

/** Registro de Microsoft 365 (docs/34): `apps/api/src/soc/m365-registry.controller.ts`. */

export interface M365Permission {
  readonly name: string;
  readonly resource: string;
  readonly type: 'application' | 'delegated';
}

export interface M365Application {
  readonly appId: string;
  readonly displayName: string | null;
  readonly publisher: string | null;
  readonly microsoft: boolean;
  readonly enabled: boolean;
  readonly present: boolean;
  readonly status: 'new' | 'approved' | 'blocked';
  readonly approvalSource: 'baseline' | 'microsoft' | 'review' | null;
  readonly reviewReason: 'first_seen' | 'permissions_added' | 'replaced' | null;
  readonly reason: string | null;
  readonly permissionCount: number;
  readonly highRiskPermissions: readonly M365Permission[];
  readonly addedPermissions: readonly M365Permission[];
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly revision: number;
}

export interface M365Delegation {
  readonly delegate: string;
  readonly mailbox: string;
  readonly rights: readonly string[];
  readonly status: 'pending' | 'approved' | 'revoked';
  readonly validity: 'valid' | 'expired' | 'review_due' | 'not_approved';
  readonly approver: string | null;
  readonly reason: string | null;
  readonly expiresAt: string | null;
  readonly lastSeenAt: string;
  readonly revision: number;
}

export interface M365Sync {
  readonly graphConfigured: boolean;
  readonly freshness: 'never' | 'fresh' | 'stale';
  readonly lastSuccessAt: string | null;
  readonly lastSource: 'graph' | 'import' | null;
  readonly lastErrorCode: string | null;
}

export interface M365Registry {
  readonly canManage: boolean;
  readonly sync: M365Sync;
  readonly applications: readonly M365Application[];
  readonly delegations: readonly M365Delegation[];
}

export interface M365ImportResult {
  readonly total: number;
  readonly created: number;
  readonly changed: number;
  readonly skipped?: number;
}

export interface M365Approval {
  readonly approver: string;
  readonly reason: string;
  /** Fecha `AAAA-MM-DD`; `null` = sin vencimiento. */
  readonly expiresAt: string | null;
}

const PATH = '/m365-registry';

export const getM365Registry = (api: QapaqApiClient) => api.get<M365Registry>(PATH);

export const syncM365Registry = (api: QapaqApiClient) =>
  api.post<M365ImportResult>(`${PATH}/sync`, {});

export const decideM365Application = (
  api: QapaqApiClient,
  app: M365Application,
  status: M365Application['status'],
  reason: string,
) =>
  api.post<unknown>(`${PATH}/applications/decision`, {
    appId: app.appId,
    status,
    reason,
    expectedRevision: app.revision,
  });

export const decideM365Delegation = (
  api: QapaqApiClient,
  pair: Pick<M365Delegation, 'delegate' | 'mailbox' | 'revision'>,
  status: 'approved' | 'revoked',
  approval: M365Approval,
) =>
  api.post<unknown>(`${PATH}/delegations/decision`, {
    delegate: pair.delegate,
    mailbox: pair.mailbox,
    status,
    expectedRevision: pair.revision,
    ...approval,
  });

export const importM365Registry = (
  api: QapaqApiClient,
  kind: 'applications' | 'delegations',
  content: string,
  approval?: M365Approval,
) =>
  api.post<M365ImportResult>(`${PATH}/import`, {
    kind,
    content,
    ...(approval ? { approval } : {}),
  });
