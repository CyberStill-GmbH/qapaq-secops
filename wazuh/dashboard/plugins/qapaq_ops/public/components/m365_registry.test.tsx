/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QAPAQ_APPS, NAV_PLACEMENT } from '../../common';
import { QapaqApiError } from '../api/client';
import type {
  M365Application,
  M365Delegation,
  M365Registry,
  M365Sync,
} from '../api/m365_registry';
import {
  approvalErrors,
  delegationNeedsReview,
  delegationStatus,
  failureText,
  registryAnswer,
  syncProblem,
} from './m365_registry_model';
import { ApplicationsTable, DelegationsTable, RegistrySummary } from './m365_registry_view';

const at = '2026-12-15T12:00:00.000Z';
const application = (patch: Partial<M365Application> = {}): M365Application => ({
  appId: '00000000-0000-4000-8000-000000000001',
  displayName: 'Lector de correo',
  publisher: 'Proveedor',
  microsoft: false,
  enabled: true,
  present: true,
  status: 'new',
  approvalSource: null,
  reviewReason: 'first_seen',
  reason: null,
  permissionCount: 1,
  highRiskPermissions: [{ name: 'Mail.Read', resource: 'graph', type: 'application' }],
  addedPermissions: [],
  firstSeenAt: at,
  lastSeenAt: at,
  revision: 1,
  ...patch,
});
const delegation = (patch: Partial<M365Delegation> = {}): M365Delegation => ({
  delegate: 'asistente@empresa.example',
  mailbox: 'gerencia@empresa.example',
  rights: ['FullAccess'],
  status: 'approved',
  validity: 'valid',
  approver: 'ti@empresa.example',
  reason: 'Asistente de gerencia',
  expiresAt: null,
  lastSeenAt: at,
  revision: 1,
  ...patch,
});
const sync = (patch: Partial<M365Sync> = {}): M365Sync => ({
  graphConfigured: true,
  freshness: 'fresh',
  lastSuccessAt: at,
  lastSource: 'graph',
  lastErrorCode: null,
  ...patch,
});
const registry = (patch: Partial<M365Registry> = {}): M365Registry => ({
  canManage: true,
  sync: sync(),
  applications: [],
  delegations: [],
  ...patch,
});

describe('Accesos de Microsoft 365', () => {
  it('tiene su entrada en el menú', () => {
    expect(QAPAQ_APPS.find((app) => app.id === 'qapaq-m365-registry')?.view).toBe('m365_registry');
    expect(NAV_PLACEMENT['qapaq-m365-registry']?.category).toBe('admin');
  });

  it('dice primero qué hay que decidir; lo vencido vuelve a contar', () => {
    expect(registryAnswer(registry({ delegations: [delegation()] }))).toBe(
      'No hay accesos ni aplicaciones por revisar.',
    );
    expect(
      registryAnswer(
        registry({
          applications: [application(), application({ present: false })],
          delegations: [
            delegation({ status: 'pending', validity: 'not_approved' }),
            delegation({ validity: 'expired' }),
          ],
        }),
      ),
    ).toBe('1 aplicación por revisar · 2 accesos a buzones por revisar');
    expect(
      delegationNeedsReview(delegation({ status: 'revoked', validity: 'not_approved' })),
    ).toBe(false);
    expect(delegationStatus(delegation({ validity: 'review_due' })).label).toBe('Por reconfirmar');
  });

  it('explica el permiso faltante y que nada se silencia', () => {
    expect(syncProblem(sync())).toBeNull();
    const markup = renderToStaticMarkup(
      <RegistrySummary
        registry={registry({
          sync: sync({
            freshness: 'never',
            lastSuccessAt: null,
            lastErrorCode: 'M365_PERMISSION_MISSING',
          }),
        })}
      />,
    );
    expect(markup).toContain('Application.Read.All');
    expect(markup).toContain('ninguna aplicación silencia alertas');
    expect(syncProblem(sync({ graphConfigured: false, freshness: 'stale' }))?.detail).toContain(
      'Importa la lista',
    );
  });

  it('las tablas solo ofrecen revisar a quien puede decidir', () => {
    const apps = renderToStaticMarkup(
      <ApplicationsTable applications={[application()]} onReview={() => undefined} />,
    );
    expect(apps).toContain('Mail.Read');
    expect(apps).toContain('Es nueva en el tenant');
    expect(apps).toContain('Revisar Lector de correo');
    const pairs = renderToStaticMarkup(<DelegationsTable delegations={[delegation()]} />);
    expect(pairs).toContain('Autorizado');
    expect(pairs).not.toContain('Revisar el acceso');
  });

  it('valida la autorización antes de enviarla', () => {
    const form = {
      delegate: 'a@empresa.example',
      mailbox: 'b@empresa.example',
      approver: 'ti@empresa.example',
      reason: 'Reemplazo',
      expiresAt: '',
    };
    expect(approvalErrors(form, '2026-12-15')).toEqual({});
    expect(
      approvalErrors(
        {
          ...form,
          mailbox: '*@empresa.example',
          approver: 'A@empresa.example',
          reason: ' ',
          expiresAt: '2026-01-01',
        },
        '2026-12-15',
      ),
    ).toEqual({
      mailbox: 'Escribe un correo completo.',
      approver: 'Nadie aprueba su propio acceso.',
      reason: 'Explica el motivo.',
      expiresAt: 'La fecha ya pasó.',
    });
    expect(
      failureText(new QapaqApiError('VALIDATION_FAILED', 422, null, ['fila 3: falta el delegado'])),
    ).toContain('fila 3');
  });
});
