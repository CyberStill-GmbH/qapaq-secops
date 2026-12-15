/**
 * Archivos que se importan al registro (docs/34): la exportación de aplicaciones y la de permisos de
 * buzón de Exchange Online PowerShell, en JSON o CSV. Un archivo con una fila inválida se rechaza
 * entero, con el número de fila: una importación a medias dejaría huecos sin que nadie lo note.
 */

import { guidOf, isMicrosoftFirstParty, normalizedPermissions, upnOf, type AppPermission, type ObservedApplication } from './model.js';

export class ImportFormatError extends Error {
  public constructor(public readonly detail: string) {
    super(`M365_IMPORT_INVALID: ${detail}`);
    this.name = 'ImportFormatError';
  }
}

export interface ImportedDelegation {
  readonly delegate: string;
  readonly mailbox: string;
  readonly rights: readonly string[];
}

export interface DelegationImport {
  readonly delegations: readonly ImportedDelegation[];
  /** Entradas de Exchange que no son una persona (NT AUTHORITY\SELF, grupos, SID huérfanos) o que deniegan. */
  readonly skipped: number;
}

const MAXIMUM_ROWS = 20_000;
type Row = Readonly<Record<string, unknown>>;

function parseCsv(content: string): Row[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    cell = '';
    if (row.some(Boolean)) rows.push(row);
    row = [];
  };
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (content[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') endRow();
    else cell += char;
  }
  if (quoted) throw new ImportFormatError('comillas sin cerrar');
  endRow();
  // Export-Csv de PowerShell 5.1 antepone `#TYPE …`.
  if (rows[0]?.[0]?.startsWith('#TYPE')) rows.shift();
  const header = rows.shift();
  if (!header) throw new ImportFormatError('archivo vacío');
  return rows.map((values, index) => {
    if (values.length !== header.length) {
      throw new ImportFormatError(`fila ${index + 1}: número de columnas`);
    }
    return Object.fromEntries(header.map((name, column) => [name.trim(), values[column]]));
  });
}

function rowsOf(raw: string): Row[] {
  const content = raw.replace(/^﻿/u, '').trim();
  if (!content) throw new ImportFormatError('archivo vacío');
  let rows: readonly unknown[];
  if (content.startsWith('[') || content.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new ImportFormatError('JSON inválido');
    }
    // ConvertTo-Json entrega un objeto suelto cuando hay una sola fila.
    const wrapped = Array.isArray(parsed) ? undefined : (parsed as Row)['value'];
    rows = Array.isArray(parsed) ? parsed : Array.isArray(wrapped) ? wrapped : [parsed];
  } else rows = parseCsv(content);
  if (rows.length === 0) throw new ImportFormatError('sin filas');
  if (rows.length > MAXIMUM_ROWS) throw new ImportFormatError(`más de ${MAXIMUM_ROWS} filas`);
  return rows.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new ImportFormatError(`fila ${index + 1}`);
    }
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toLowerCase(), value]));
  });
}

function pick(row: Row, ...names: readonly string[]): unknown {
  return names.map((name) => row[name]).find((value) => value !== undefined && value !== null && value !== '');
}

const textOf = (value: unknown, max = 256) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

function rightsOf(value: unknown): readonly string[] {
  const list: readonly unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.replace(/[{}]/gu, '').split(/[,;]/u)
      : [];
  return list
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().slice(0, 64))
    .filter(Boolean);
}

export function parseDelegations(raw: string): DelegationImport {
  const merged = new Map<string, { delegate: string; mailbox: string; rights: Set<string> }>();
  let skipped = 0;
  rowsOf(raw).forEach((row, index) => {
    const mailbox = upnOf(pick(row, 'mailbox', 'primarysmtpaddress', 'identity'));
    const delegateRaw = pick(row, 'delegate', 'user', 'trustee');
    if (!mailbox) throw new ImportFormatError(`fila ${index + 1}: buzón sin dirección`);
    if (typeof delegateRaw !== 'string') throw new ImportFormatError(`fila ${index + 1}: falta el delegado`);
    const delegate = upnOf(delegateRaw);
    if (!delegate || delegate === mailbox || String(row['deny']).toLowerCase() === 'true') {
      skipped += 1;
      return;
    }
    const key = `${delegate}|${mailbox}`;
    const entry = merged.get(key) ?? { delegate, mailbox, rights: new Set<string>() };
    for (const right of rightsOf(pick(row, 'accessrights', 'rights'))) entry.rights.add(right);
    merged.set(key, entry);
  });
  return {
    delegations: [...merged.values()].map((item) => ({
      ...item,
      rights: [...item.rights].sort().slice(0, 20),
    })),
    skipped,
  };
}

function permissionsOf(value: unknown, index: number): readonly AppPermission[] {
  if (value === undefined) return [];
  const list: readonly unknown[] | null = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,;]/u).filter((item) => item.trim())
      : null;
  if (!list || list.length > 1_000) throw new ImportFormatError(`fila ${index + 1}: permisos`);
  return normalizedPermissions(
    list.map((item): AppPermission => {
      // `graph:Mail.Read:application`, o el objeto equivalente.
      const parts = typeof item === 'string' ? item.trim().split(':') : [];
      const source: Row =
        item && typeof item === 'object'
          ? (item as Row)
          : { resource: parts[0], value: parts[1], type: parts[2] };
      const resource = textOf(source['resource'], 64);
      const permission = textOf(source['value'], 128);
      const type = source['type'];
      if (!resource || !permission || (type !== 'application' && type !== 'delegated')) {
        throw new ImportFormatError(`fila ${index + 1}: permiso no reconocido`);
      }
      return { resource, value: permission, type };
    }),
  );
}

/** Debe ser la lista completa del tenant: lo que no venga se marca como retirado. */
export function parseApplications(raw: string): readonly ObservedApplication[] {
  const applications = new Map<string, ObservedApplication>();
  rowsOf(raw).forEach((row, index) => {
    const appId = guidOf(pick(row, 'appid'));
    if (!appId) throw new ImportFormatError(`fila ${index + 1}: appId inválido`);
    applications.set(appId, {
      appId,
      servicePrincipalId: guidOf(pick(row, 'serviceprincipalid', 'id')),
      displayName: textOf(pick(row, 'displayname')),
      publisher: textOf(pick(row, 'publisher', 'publishername')),
      ownerTenantId: guidOf(pick(row, 'ownertenantid', 'appownerorganizationid')),
      enabled: String(pick(row, 'enabled', 'accountenabled') ?? true).toLowerCase() !== 'false',
      permissions: permissionsOf(pick(row, 'permissions'), index),
    });
  });
  // Todo tenant trae aplicaciones de Microsoft. Un archivo recortado fijaría una línea base falsa y
  // daría por retirado lo que no incluye.
  if (![...applications.values()].some(isMicrosoftFirstParty)) {
    throw new ImportFormatError('no parece la lista completa: no trae aplicaciones de Microsoft');
  }
  return [...applications.values()];
}
