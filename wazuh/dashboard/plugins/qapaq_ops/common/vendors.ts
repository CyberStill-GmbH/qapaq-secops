/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

/**
 * Logotipos de los proveedores integrados (uso nominativo: identifican el origen del dato). Los SVG
 * viven en `wazuh/dashboard/assets/svg/vendors/` con su NOTICE (fuente, versión y titular) y el core
 * los sirve en `/ui/qapaq/vendors/`. Siempre se muestran junto al nombre completo. Cato y Sophos
 * usan una marca textual neutra de QAPAQ, no el logotipo del titular.
 */

export const VENDOR_ASSETS_PATH = '/ui/qapaq/vendors';

export const VENDOR_IDS = ['wazuh', 'office365', 'cato', 'sophos', 'aws'] as const;
export type VendorId = (typeof VENDOR_IDS)[number];

export interface VendorMark {
  readonly id: VendorId;
  /** Nombre completo que acompaña al logotipo (exigido por las guías de marca). */
  readonly name: string;
  /** Archivo en color oficial (se muestra sobre placa clara). */
  readonly file: string;
  /** Variante para fondo oscuro (monocromo o la oficial «dark»). */
  readonly fileOnDark: string;
  /** Color oficial principal (borde/acento del distintivo); gris neutro en las marcas textuales. */
  readonly color: string;
}

export const VENDORS: Readonly<Record<VendorId, VendorMark>> = {
  wazuh: {
    id: 'wazuh',
    name: 'Wazuh',
    file: 'wazuh.svg',
    fileOnDark: 'wazuh-on-dark.svg',
    color: '#007AFF',
  },
  office365: {
    id: 'office365',
    name: 'Microsoft Entra ID',
    file: 'microsoft-entra-id.svg',
    fileOnDark: 'microsoft-entra-id-on-dark.svg',
    color: '#0294E4',
  },
  cato: {
    id: 'cato',
    name: 'Cato Networks',
    file: 'cato.svg',
    fileOnDark: 'cato-on-dark.svg',
    color: '#5A6270',
  },
  sophos: {
    id: 'sophos',
    name: 'Sophos Central',
    file: 'sophos.svg',
    fileOnDark: 'sophos-on-dark.svg',
    color: '#5A6270',
  },
  aws: {
    id: 'aws',
    name: 'AWS',
    file: 'aws.svg',
    fileOnDark: 'aws-on-dark.svg',
    color: '#232F3E',
  },
};

export function isVendorId(value: unknown): value is VendorId {
  return typeof value === 'string' && (VENDOR_IDS as readonly string[]).includes(value);
}

/** Grupos de regla de Microsoft: Microsoft 365, SharePoint, Active Directory y Entra ID. */
const MICROSOFT_GROUPS: readonly string[] = [
  'office365',
  'ms-graph',
  'qapaq_sharepoint',
  'qapaq_ad',
  'qapaq_identity',
  'qapaq_entra',
];

/**
 * Logotipo para un proveedor del catálogo. SharePoint/OneDrive y Active Directory no tienen marca
 * propia en `assets/svg/vendors/` (familia Microsoft): usan la de Microsoft Entra ID.
 */
export function vendorOfProvider(provider: string | null | undefined): VendorId {
  if (isVendorId(provider)) return provider;
  if (provider === 'sharepoint' || provider === 'activeDirectory') return 'office365';
  return 'wazuh';
}

export function vendorLogoUrl(basePath: string, id: VendorId, onDark = false): string {
  const mark = VENDORS[id];
  return `${basePath}${VENDOR_ASSETS_PATH}/${onDark ? mark.fileOnDark : mark.file}`;
}

/** Proveedor de un documento de `wazuh-alerts-*` según `rule.groups` / `data.qapaq.vendor`. */
export function vendorOfGroups(groups: readonly unknown[], qapaqVendor?: unknown): VendorId {
  if (isVendorId(qapaqVendor)) return qapaqVendor;
  const values = groups.map(String);
  if (values.some((group) => MICROSOFT_GROUPS.includes(group))) return 'office365';
  if (values.includes('cato') || values.includes('qapaq_cato')) return 'cato';
  if (values.includes('sophos') || values.includes('qapaq_sophos')) return 'sophos';
  if (values.includes('aws')) return 'aws';
  return 'wazuh';
}

const TITLE_PATTERNS: ReadonlyArray<readonly [RegExp, VendorId]> = [
  [/\b(office ?365|microsoft 365|entra|exchange|sharepoint|m365|active directory)\b/iu, 'office365'],
  [/\bcato\b/iu, 'cato'],
  [/\bsophos\b/iu, 'sophos'],
  [/\baws\b|\bamazon\b|\bcloudtrail\b|\biam\b/iu, 'aws'],
];

/**
 * Proveedor de una alerta QAPAQ a partir de su título («QAPAQ Sophos: …») cuando la API no trae
 * el grupo de la regla. Sin coincidencia, el origen es el propio SIEM (Wazuh).
 */
export function vendorOfTitle(title: string): VendorId {
  for (const [pattern, id] of TITLE_PATTERNS) if (pattern.test(title)) return id;
  return 'wazuh';
}

/** Regla de Wazuh citada en el título de una alerta QAPAQ: «… (wazuh 101503)». */
export function wazuhRuleIdOfTitle(title: string): string | null {
  return /\(wazuh (\d{1,7})\)\s*$/u.exec(title)?.[1] ?? null;
}
