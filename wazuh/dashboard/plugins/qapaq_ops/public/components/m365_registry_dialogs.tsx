/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  EuiButton,
  EuiButtonEmpty,
  EuiCallOut,
  EuiCheckbox,
  EuiFieldText,
  EuiFilePicker,
  EuiFormRow,
  EuiModal,
  EuiModalBody,
  EuiModalFooter,
  EuiModalHeader,
  EuiModalHeaderTitle,
  EuiSelect,
  EuiSpacer,
  EuiText,
  EuiTextArea,
} from '@elastic/eui';
import type { M365Application, M365Approval, M365Delegation } from '../api/m365_registry';
import { approvalErrors, REVIEW_REASON } from './m365_registry_model';
import type { ApprovalForm } from './m365_registry_model';

/** La API rechaza cuerpos de más de 1 MiB; los archivos mayores van por la línea de comandos. */
const MAXIMUM_FILE_BYTES = 900_000;

function Dialog({
  title,
  onClose,
  failure,
  actions,
  children,
}: {
  title: string;
  onClose: () => void;
  failure: string | null;
  actions: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <EuiModal onClose={onClose} aria-label={title}>
      <EuiModalHeader>
        <EuiModalHeaderTitle>{title}</EuiModalHeaderTitle>
      </EuiModalHeader>
      <EuiModalBody>
        <div lang="es-PE" translate="no">
          {children}
          {failure && (
            <>
              <EuiSpacer size="m" />
              <EuiCallOut color="danger" size="s" iconType="alert" title={failure} role="alert" />
            </>
          )}
        </div>
      </EuiModalBody>
      <EuiModalFooter>
        <EuiButtonEmpty onClick={onClose}>Cancelar</EuiButtonEmpty>
        {actions}
      </EuiModalFooter>
    </EuiModal>
  );
}

function TextField({
  label,
  value,
  error,
  help,
  type = 'text',
  readOnly,
  onChange,
}: {
  label: string;
  value: string;
  error?: string;
  help?: string;
  type?: 'text' | 'date';
  readOnly?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <EuiFormRow label={label} fullWidth isInvalid={Boolean(error)} error={error} helpText={help}>
      <EuiFieldText
        fullWidth
        type={type}
        value={value}
        readOnly={readOnly}
        isInvalid={Boolean(error)}
        onChange={(event) => onChange(event.target.value)}
      />
    </EuiFormRow>
  );
}

function ReasonField({
  value,
  error,
  onChange,
}: {
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <EuiFormRow label="Motivo" fullWidth isInvalid={Boolean(error)} error={error}>
      <EuiTextArea
        fullWidth
        rows={2}
        maxLength={500}
        value={value}
        isInvalid={Boolean(error)}
        onChange={(event) => onChange(event.target.value)}
      />
    </EuiFormRow>
  );
}

export function ApplicationDialog({
  app,
  busy,
  failure,
  onDecide,
  onClose,
}: {
  app: M365Application;
  busy: boolean;
  failure: string | null;
  onDecide: (status: 'approved' | 'blocked', reason: string) => void;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const ready = reason.trim().length >= 5;
  const added = app.addedPermissions.length > 0;
  const permissions = added ? app.addedPermissions : app.highRiskPermissions;
  return (
    <Dialog
      title={app.displayName ?? 'Aplicación sin nombre'}
      onClose={onClose}
      failure={failure}
      actions={
        <>
          {app.status !== 'blocked' && (
            <EuiButton
              color="danger"
              isDisabled={!ready}
              isLoading={busy}
              onClick={() => onDecide('blocked', reason.trim())}
            >
              No autorizar
            </EuiButton>
          )}
          {app.status !== 'approved' && (
            <EuiButton
              fill
              isDisabled={!ready}
              isLoading={busy}
              onClick={() => onDecide('approved', reason.trim())}
            >
              Marcar como conocida
            </EuiButton>
          )}
        </>
      }
    >
      <EuiText size="s">
        <p>
          {app.reviewReason ? `${REVIEW_REASON[app.reviewReason]}. ` : ''}
          {app.publisher ? `Editor: ${app.publisher}. ` : 'Sin editor declarado. '}
          ID: <code>{app.appId}</code>
        </p>
        {permissions.length > 0 && (
          <>
            <p>
              <strong>
                {added ? 'Permisos de alto riesgo añadidos' : 'Permisos de alto riesgo'}
              </strong>
            </p>
            <ul>
              {permissions.map((item) => (
                <li key={`${item.resource}:${item.name}:${item.type}`}>
                  <code>{item.name}</code> (
                  {item.type === 'application' ? 'todo el tenant' : 'en nombre del usuario'})
                </li>
              ))}
            </ul>
          </>
        )}
        <p>
          «Conocida» deja de alertar sus lecturas de correo habituales. «No autorizar» la mantiene en
          alerta; para impedirle el acceso, desactívala en Entra.
        </p>
      </EuiText>
      <EuiSpacer size="m" />
      <ReasonField value={reason} onChange={setReason} />
    </Dialog>
  );
}

export function DelegationDialog({
  pair,
  busy,
  failure,
  onDecide,
  onClose,
}: {
  /** `null`: acceso nuevo, escrito a mano. */
  pair: M365Delegation | null;
  busy: boolean;
  failure: string | null;
  onDecide: (
    pair: Pick<M365Delegation, 'delegate' | 'mailbox' | 'revision'>,
    status: 'approved' | 'revoked',
    approval: M365Approval,
  ) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState<ApprovalForm>({
    delegate: pair?.delegate ?? '',
    mailbox: pair?.mailbox ?? '',
    approver: pair?.approver ?? '',
    reason: '',
    expiresAt: '',
  });
  const [touched, setTouched] = useState(false);
  const errors = approvalErrors(form, new Date().toISOString().slice(0, 10));
  const shown = touched ? errors : {};
  const set = (key: keyof ApprovalForm) => (value: string) => setForm({ ...form, [key]: value });
  const decide = (status: 'approved' | 'revoked') => {
    setTouched(true);
    if (Object.keys(errors).length > 0) return;
    onDecide(
      {
        delegate: form.delegate.trim(),
        mailbox: form.mailbox.trim(),
        revision: pair?.revision ?? 0,
      },
      status,
      {
        approver: form.approver.trim(),
        reason: form.reason.trim(),
        expiresAt: form.expiresAt || null,
      },
    );
  };
  return (
    <Dialog
      title={pair ? 'Acceso a un buzón ajeno' : 'Autorizar un acceso'}
      onClose={onClose}
      failure={failure}
      actions={
        <>
          {pair && pair.status !== 'revoked' && (
            <EuiButton color="danger" isLoading={busy} onClick={() => decide('revoked')}>
              {pair.status === 'pending' ? 'No autorizar' : 'Revocar'}
            </EuiButton>
          )}
          <EuiButton fill isLoading={busy} onClick={() => decide('approved')}>
            Autorizar
          </EuiButton>
        </>
      }
    >
      <TextField
        label="Quién lee"
        value={form.delegate}
        error={shown.delegate}
        readOnly={pair !== null}
        onChange={set('delegate')}
      />
      <TextField
        label="Buzón"
        value={form.mailbox}
        error={shown.mailbox}
        readOnly={pair !== null}
        onChange={set('mailbox')}
      />
      <TextField
        label="Quién lo decidió"
        value={form.approver}
        error={shown.approver}
        help="Correo del dueño del buzón o de su jefatura."
        onChange={set('approver')}
      />
      <ReasonField value={form.reason} error={shown.reason} onChange={set('reason')} />
      <TextField
        label="Vence (opcional)"
        type="date"
        value={form.expiresAt}
        error={shown.expiresAt}
        help="Sin fecha, se pide reconfirmar a los 180 días."
        onChange={set('expiresAt')}
      />
    </Dialog>
  );
}

export function ImportDialog({
  busy,
  failure,
  onImport,
  onClose,
}: {
  busy: boolean;
  failure: string | null;
  onImport: (
    kind: 'applications' | 'delegations',
    content: string,
    approval?: M365Approval,
  ) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<'applications' | 'delegations'>('delegations');
  const [file, setFile] = useState<File | null>(null);
  const [approve, setApprove] = useState(false);
  const [approver, setApprover] = useState('');
  const [reason, setReason] = useState('');
  const approving = kind === 'delegations' && approve;
  const tooLarge = file !== null && file.size > MAXIMUM_FILE_BYTES;
  const approvalReady = !approving || (approver.includes('@') && reason.trim().length >= 5);
  const submit = async () => {
    if (!file) return;
    onImport(
      kind,
      await file.text(),
      approving
        ? { approver: approver.trim(), reason: reason.trim(), expiresAt: null }
        : undefined,
    );
  };
  return (
    <Dialog
      title="Importar archivo"
      onClose={onClose}
      failure={failure}
      actions={
        <EuiButton
          fill
          isDisabled={file === null || tooLarge || !approvalReady}
          isLoading={busy}
          onClick={() => void submit()}
        >
          Importar
        </EuiButton>
      }
    >
      <EuiFormRow label="Contenido" fullWidth>
        <EuiSelect
          fullWidth
          value={kind}
          options={[
            { value: 'delegations', text: 'Permisos de buzón (Exchange Online)' },
            { value: 'applications', text: 'Lista completa de aplicaciones del tenant' },
          ]}
          onChange={(event) => setKind(event.target.value as typeof kind)}
        />
      </EuiFormRow>
      <EuiFormRow
        label="Archivo JSON o CSV"
        fullWidth
        isInvalid={tooLarge}
        error={
          tooLarge
            ? 'Pesa más de 900 KB: impórtalo por la línea de comandos (docs/34).'
            : undefined
        }
      >
        <EuiFilePicker
          fullWidth
          accept=".json,.csv"
          initialPromptText="Elige o arrastra el archivo"
          onChange={(files: FileList | null) => setFile(files?.[0] ?? null)}
        />
      </EuiFormRow>
      {kind === 'delegations' && (
        <EuiFormRow fullWidth helpText="Sin marcar, quedan por revisar uno a uno.">
          <EuiCheckbox
            id="qapaq-m365-approve"
            label="Toda la lista ya fue aprobada"
            checked={approve}
            onChange={(event) => setApprove(event.target.checked)}
          />
        </EuiFormRow>
      )}
      {approving && (
        <>
          <TextField
            label="Quién la aprobó"
            value={approver}
            help="Su propio acceso, si está en la lista, queda por revisar."
            onChange={setApprover}
          />
          <ReasonField value={reason} onChange={setReason} />
        </>
      )}
    </Dialog>
  );
}
