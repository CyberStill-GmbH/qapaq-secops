/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

/**
 * «Accesos de Microsoft 365» (docs/34): quién puede leer el buzón de quién y qué aplicaciones se
 * conocen. Primero lo que hay que decidir; el resto se busca. Lo aprobado aquí deja de generar las
 * alertas de acceso habitual a buzones, y solo esas.
 */

import React, { useMemo, useState } from 'react';
import {
  EuiBadge,
  EuiBasicTable,
  EuiButton,
  EuiButtonEmpty,
  EuiCallOut,
  EuiFieldSearch,
  EuiFlexGroup,
  EuiFlexItem,
  EuiLoadingContent,
  EuiSpacer,
  EuiSwitch,
  EuiTab,
  EuiTabs,
  EuiText,
} from '@elastic/eui';
import type { EuiBasicTableColumn } from '@elastic/eui';
import { CAPABILITIES } from '../../common';
import { QapaqApiError } from '../api/client';
import {
  decideM365Application,
  decideM365Delegation,
  getM365Registry,
  importM365Registry,
  syncM365Registry,
} from '../api/m365_registry';
import type {
  M365Application,
  M365Delegation,
  M365ImportResult,
  M365Registry,
} from '../api/m365_registry';
import { QapaqPage, useConsole } from './console_context';
import { ApplicationDialog, DelegationDialog, ImportDialog } from './m365_registry_dialogs';
import {
  APPLICATION_STATUS,
  applicationNeedsReview,
  APPROVAL_SOURCE,
  delegationNeedsReview,
  delegationStatus,
  failureText,
  matches,
  registryAnswer,
  REVIEW_REASON,
  syncProblem,
} from './m365_registry_model';
import { DataZone, EmptyLine, ErrorCallout, Timestamp, useAsync } from './primitives';

function usePages<T>(items: readonly T[]) {
  const [page, setPage] = useState({ index: 0, size: 25 });
  const last = Math.max(0, Math.ceil(items.length / page.size) - 1);
  const index = Math.min(page.index, last);
  return {
    items: items.slice(index * page.size, (index + 1) * page.size),
    pagination: {
      pageIndex: index,
      pageSize: page.size,
      totalItemCount: items.length,
      pageSizeOptions: [25, 50, 100],
    },
    onChange: ({ page: next }: { page?: { index: number; size: number } }) => {
      if (next) setPage(next);
    },
  };
}

const seenColumn = { field: 'lastSeenAt', name: 'Visto', width: '130px' };
const renderTime = (iso: string) => <Timestamp iso={iso} />;

export function ApplicationsTable({
  applications,
  onReview,
}: {
  applications: readonly M365Application[];
  onReview?: (app: M365Application) => void;
}) {
  const table = usePages(applications);
  const columns: EuiBasicTableColumn<M365Application>[] = [
    {
      field: 'displayName',
      name: 'Aplicación',
      render: (_: unknown, app: M365Application) => (
        <DataZone>
          <strong>{app.displayName ?? 'Sin nombre'}</strong>
          <div className="qapaqMuted">{app.publisher ?? app.appId}</div>
        </DataZone>
      ),
    },
    {
      field: 'status',
      name: 'Estado',
      render: (_: unknown, app: M365Application) => (
        <div>
          <EuiBadge color={APPLICATION_STATUS[app.status].color}>
            {APPLICATION_STATUS[app.status].label}
          </EuiBadge>
          {!app.present && <EuiBadge color="hollow">Ya no está en el tenant</EuiBadge>}
          <div className="qapaqMuted">
            {app.reviewReason
              ? REVIEW_REASON[app.reviewReason]
              : (app.reason ?? APPROVAL_SOURCE[app.approvalSource ?? ''] ?? '')}
          </div>
        </div>
      ),
    },
    {
      field: 'highRiskPermissions',
      name: 'Permisos de alto riesgo',
      render: (_: unknown, { highRiskPermissions: list }: M365Application) =>
        list.length === 0 ? (
          <span className="qapaqMuted">Ninguno</span>
        ) : (
          <DataZone>
            {list
              .slice(0, 3)
              .map((item) => item.name)
              .join(', ')}
            {list.length > 3 && ` y ${list.length - 3} más`}
          </DataZone>
        ),
    },
    { ...seenColumn, render: renderTime },
  ];
  if (onReview) {
    columns.push({
      field: 'appId',
      name: 'Acciones',
      width: '100px',
      render: (_: unknown, app: M365Application) => (
        <EuiButtonEmpty
          size="xs"
          aria-label={`Revisar ${app.displayName ?? app.appId}`}
          onClick={() => onReview(app)}
        >
          Revisar
        </EuiButtonEmpty>
      ),
    });
  }
  return (
    <EuiBasicTable<M365Application>
      items={table.items}
      itemId="appId"
      columns={columns}
      tableLayout="auto"
      pagination={table.pagination}
      onChange={table.onChange}
      data-test-subj="qapaqM365Applications"
    />
  );
}

export function DelegationsTable({
  delegations,
  onReview,
}: {
  delegations: readonly M365Delegation[];
  onReview?: (pair: M365Delegation) => void;
}) {
  const table = usePages(delegations);
  const columns: EuiBasicTableColumn<M365Delegation>[] = [
    {
      field: 'delegate',
      name: 'Quién lee',
      render: (delegate: string) => (
        <DataZone>
          <strong>{delegate}</strong>
        </DataZone>
      ),
    },
    {
      field: 'mailbox',
      name: 'Buzón',
      render: (mailbox: string, pair: M365Delegation) => (
        <DataZone>
          {mailbox}
          {pair.rights.length > 0 && <div className="qapaqMuted">{pair.rights.join(', ')}</div>}
        </DataZone>
      ),
    },
    {
      field: 'status',
      name: 'Estado',
      render: (_: unknown, pair: M365Delegation) => {
        const status = delegationStatus(pair);
        return (
          <div>
            <EuiBadge color={status.color}>{status.label}</EuiBadge>
            {pair.approver && (
              <div className="qapaqMuted">
                Decidió {pair.approver}: {pair.reason}
              </div>
            )}
            {pair.status === 'approved' && pair.expiresAt && (
              <div className="qapaqMuted">
                Vence <Timestamp iso={pair.expiresAt} />
              </div>
            )}
          </div>
        );
      },
    },
    { ...seenColumn, render: renderTime },
  ];
  if (onReview) {
    columns.push({
      field: 'revision',
      name: 'Acciones',
      width: '100px',
      render: (_: unknown, pair: M365Delegation) => (
        <EuiButtonEmpty
          size="xs"
          aria-label={`Revisar el acceso de ${pair.delegate} a ${pair.mailbox}`}
          onClick={() => onReview(pair)}
        >
          Revisar
        </EuiButtonEmpty>
      ),
    });
  }
  return (
    <EuiBasicTable<M365Delegation>
      items={table.items}
      columns={columns}
      tableLayout="auto"
      pagination={table.pagination}
      onChange={table.onChange}
      data-test-subj="qapaqM365Delegations"
    />
  );
}

export function RegistrySummary({ registry }: { registry: M365Registry }) {
  const problem = syncProblem(registry.sync);
  return (
    <>
      <EuiText size="s">
        <h2 data-test-subj="qapaqM365Answer">{registryAnswer(registry)}</h2>
        {registry.sync.lastSuccessAt && (
          <p className="qapaqMuted">
            Aplicaciones leídas <Timestamp iso={registry.sync.lastSuccessAt} />
            {registry.sync.lastSource === 'import' ? ' desde un archivo' : ' de Microsoft Graph'}
          </p>
        )}
      </EuiText>
      {problem && (
        <>
          <EuiSpacer size="m" />
          <EuiCallOut color="warning" size="s" iconType="alert" title={problem.title}>
            <p>{problem.detail}</p>
          </EuiCallOut>
        </>
      )}
      <EuiSpacer size="m" />
    </>
  );
}

const counts = ({ created, changed, skipped }: M365ImportResult) =>
  `${created} nuevos, ${changed} actualizados${skipped ? `, ${skipped} omitidos` : ''}.`;

type Open =
  | { readonly kind: 'application'; readonly app: M365Application }
  | { readonly kind: 'delegation'; readonly pair: M365Delegation | null }
  | { readonly kind: 'import' };

export function M365RegistryView() {
  const { api, can, notifications } = useConsole();
  const canRead = can(CAPABILITIES.m365RegistryRead);
  const registry = useAsync<M365Registry | null>(
    () => (canRead ? getM365Registry(api) : Promise.resolve(null)),
    [api, canRead],
  );
  const [tab, setTab] = useState<'delegations' | 'applications'>('delegations');
  const [pendingOnly, setPendingOnly] = useState(true);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const { data } = registry;
  const applications = useMemo(
    () =>
      (data?.applications ?? []).filter(
        (app) =>
          (!pendingOnly || applicationNeedsReview(app)) &&
          matches(query, app.displayName, app.publisher, app.appId),
      ),
    [data, pendingOnly, query],
  );
  const delegations = useMemo(
    () =>
      (data?.delegations ?? []).filter(
        (pair) =>
          (!pendingOnly || delegationNeedsReview(pair)) &&
          matches(query, pair.delegate, pair.mailbox),
      ),
    [data, pendingOnly, query],
  );

  const show = (next: Open | null) => {
    setFailure(null);
    setOpen(next);
  };
  const close = () => show(null);

  /** Guarda, avisa y recarga; un fallo se explica en el diálogo, sin perder lo escrito. */
  async function run<T>(work: () => Promise<T>, done: (result: T) => string) {
    setBusy(true);
    setFailure(null);
    try {
      const result = await work();
      setOpen(null);
      notifications.toasts.addSuccess({ title: done(result) });
      registry.reload();
    } catch (error) {
      if (error instanceof QapaqApiError && error.code === 'STATE_CONFLICT') {
        setOpen(null);
        notifications.toasts.addWarning({ title: failureText(error) });
        registry.reload();
      } else {
        setFailure(failureText(error));
      }
    } finally {
      setBusy(false);
    }
  }

  if (!canRead) {
    return (
      <QapaqPage title="Accesos de Microsoft 365">
        <EuiCallOut
          color="primary"
          size="s"
          iconType="lock"
          title="Tu rol no puede ver este registro"
        >
          <p>Pide a un administrador el acceso de lectura.</p>
        </EuiCallOut>
      </QapaqPage>
    );
  }

  const manage = Boolean(data?.canManage) && can(CAPABILITIES.m365RegistryManage);
  const shownCount = tab === 'applications' ? applications.length : delegations.length;
  return (
    <QapaqPage
      title="Accesos de Microsoft 365"
      description="Quién puede leer el buzón de otra persona y qué aplicaciones se conocen. Lo aprobado aquí deja de alertar; reenvíos, reglas de bandeja, accesos masivos e inicios de sesión de riesgo alertan siempre."
      actions={
        manage && (
          <EuiFlexGroup gutterSize="s" responsive={false} wrap>
            <EuiFlexItem grow={false}>
              <EuiButton size="s" fill onClick={() => show({ kind: 'delegation', pair: null })}>
                Autorizar un acceso
              </EuiButton>
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiButton size="s" onClick={() => show({ kind: 'import' })}>
                Importar archivo
              </EuiButton>
            </EuiFlexItem>
            {data?.sync.graphConfigured && (
              <EuiFlexItem grow={false}>
                <EuiButtonEmpty
                  size="s"
                  isLoading={busy && !open}
                  onClick={() =>
                    void run(
                      () => syncM365Registry(api),
                      (result) => `Aplicaciones leídas: ${counts(result)}`,
                    )
                  }
                >
                  Leer aplicaciones ahora
                </EuiButtonEmpty>
              </EuiFlexItem>
            )}
          </EuiFlexGroup>
        )
      }
    >
      {registry.error != null && (
        <ErrorCallout error={registry.error} onRetry={registry.reload} />
      )}
      {!data && registry.loading && <EuiLoadingContent lines={6} />}
      {data && (
        <>
          <RegistrySummary registry={data} />
          {failure && !open && (
            <>
              <EuiCallOut color="danger" size="s" iconType="alert" title={failure} role="alert" />
              <EuiSpacer size="m" />
            </>
          )}
          <EuiTabs size="s" className="qapaqTabs">
            <EuiTab isSelected={tab === 'delegations'} onClick={() => setTab('delegations')}>
              Accesos a buzones ({data.delegations.length})
            </EuiTab>
            <EuiTab isSelected={tab === 'applications'} onClick={() => setTab('applications')}>
              Aplicaciones ({data.applications.length})
            </EuiTab>
          </EuiTabs>
          <EuiSpacer size="m" />
          <EuiFlexGroup alignItems="center" gutterSize="m">
            <EuiFlexItem>
              <EuiFieldSearch
                fullWidth
                compressed
                placeholder={
                  tab === 'applications' ? 'Buscar por nombre, editor o ID' : 'Buscar por correo'
                }
                aria-label="Buscar en el registro"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiSwitch
                compressed
                label="Solo por revisar"
                checked={pendingOnly}
                onChange={(event) => setPendingOnly(event.target.checked)}
              />
            </EuiFlexItem>
          </EuiFlexGroup>
          <EuiSpacer size="m" />
          {shownCount === 0 && (
            <EmptyLine>
              {pendingOnly && query.trim() === ''
                ? 'Nada por revisar. Desactiva «Solo por revisar» para ver todo.'
                : 'Ningún resultado.'}
            </EmptyLine>
          )}
          {shownCount > 0 && tab === 'applications' && (
            <ApplicationsTable
              applications={applications}
              onReview={manage ? (app) => show({ kind: 'application', app }) : undefined}
            />
          )}
          {shownCount > 0 && tab === 'delegations' && (
            <DelegationsTable
              delegations={delegations}
              onReview={manage ? (pair) => show({ kind: 'delegation', pair }) : undefined}
            />
          )}
        </>
      )}
      {open?.kind === 'application' && (
        <ApplicationDialog
          app={open.app}
          busy={busy}
          failure={failure}
          onClose={close}
          onDecide={(status, reason) =>
            void run(
              () => decideM365Application(api, open.app, status, reason),
              () =>
                status === 'approved'
                  ? 'Aplicación marcada como conocida.'
                  : 'Aplicación marcada como no autorizada.',
            )
          }
        />
      )}
      {open?.kind === 'delegation' && (
        <DelegationDialog
          pair={open.pair}
          busy={busy}
          failure={failure}
          onClose={close}
          onDecide={(pair, status, approval) =>
            void run(
              () => decideM365Delegation(api, pair, status, approval),
              () =>
                status === 'approved'
                  ? 'Acceso autorizado.'
                  : 'Acceso no autorizado: seguirá alertando.',
            )
          }
        />
      )}
      {open?.kind === 'import' && (
        <ImportDialog
          busy={busy}
          failure={failure}
          onClose={close}
          onImport={(kind, content, approval) =>
            void run(
              () => importM365Registry(api, kind, content, approval),
              (result) => `Archivo importado: ${counts(result)}`,
            )
          }
        />
      )}
    </QapaqPage>
  );
}
