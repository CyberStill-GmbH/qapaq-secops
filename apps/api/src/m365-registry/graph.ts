/**
 * Lectura de aplicaciones del tenant por Microsoft Graph. Solo GET y solo a `graph.microsoft.com`.
 *
 * Permisos de aplicación (consentimiento de administrador): `Application.Read.All` y, para los
 * permisos delegados, `DelegatedPermissionGrant.Read.All` (o `Directory.Read.All` para todo).
 * Graph no expone los permisos de buzón de Exchange: las delegaciones llegan por archivo o auditoría.
 *
 * La lectura es todo o nada: si falta una página, falla entera. Con una lista a medias se marcarían
 * como retiradas aplicaciones que siguen en el tenant.
 */

import { guidOf, normalizedPermissions, type AppPermission, type ObservedApplication } from './model.js';

const GRAPH = 'https://graph.microsoft.com';
const REQUEST_TIMEOUT_MS = 30_000;
const MAXIMUM_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAXIMUM_PAGES = 200;
const MAXIMUM_RETRIES = 4;
const MAXIMUM_WAIT_MS = 60_000;

/** APIs cuyos permisos de aplicación importan para correo, archivos y directorio. */
const RESOURCES: Readonly<Record<string, string>> = {
  '00000003-0000-0000-c000-000000000000': 'graph',
  '00000002-0000-0ff1-ce00-000000000000': 'exchange',
  '00000003-0000-0ff1-ce00-000000000000': 'sharepoint',
  'c5393580-f805-4401-95e8-94b7a6ef2fc2': 'office365-management',
};

export type M365ReadErrorCode =
  | 'M365_PERMISSION_MISSING'
  | 'M365_UNAUTHORIZED'
  | 'M365_THROTTLED'
  | 'M365_UNAVAILABLE'
  | 'M365_RESPONSE_INVALID';

export class M365ReadError extends Error {
  public constructor(public readonly code: M365ReadErrorCode) {
    super(code);
    this.name = 'M365ReadError';
  }
}

export interface GraphApplicationReaderOptions {
  readonly accessToken: () => Promise<string>;
  readonly fetch?: typeof globalThis.fetch;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

type Json = Readonly<Record<string, unknown>>;
const text = (value: unknown, max = 256) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
const pause = (milliseconds: number) =>
  new Promise<void>((done) => {
    setTimeout(done, milliseconds);
  });

export class GraphApplicationReader {
  public constructor(private readonly options: GraphApplicationReaderOptions) {}

  public async read(): Promise<readonly ObservedApplication[]> {
    const principals = await this.#all(
      '/v1.0/servicePrincipals?$select=id,appId,displayName,publisherName,appOwnerOrganizationId,accountEnabled&$top=999',
    );
    const permissions = new Map<string, AppPermission[]>();
    const add = (principalId: string | null, permission: AppPermission) => {
      if (!principalId) return;
      const list = permissions.get(principalId) ?? [];
      list.push(permission);
      permissions.set(principalId, list);
    };
    const resourceName = new Map<string, string>();
    for (const principal of principals) {
      const id = guidOf(principal['id']);
      const name = RESOURCES[guidOf(principal['appId']) ?? ''];
      if (id && name) resourceName.set(id, name);
    }
    // Una lista por recurso, no una petición por aplicación: en un tenant hay cientos.
    for (const [id, name] of resourceName) {
      const resource = await this.#get(`/v1.0/servicePrincipals/${id}?$select=id,appRoles`);
      const roles = new Map<string, string>();
      for (const role of Array.isArray(resource['appRoles']) ? (resource['appRoles'] as Json[]) : []) {
        const roleId = guidOf(role['id']);
        const value = text(role['value'], 128);
        if (roleId && value) roles.set(roleId, value);
      }
      for (const grant of await this.#all(`/v1.0/servicePrincipals/${id}/appRoleAssignedTo?$top=999`)) {
        if (grant['principalType'] !== 'ServicePrincipal') continue;
        const roleId = guidOf(grant['appRoleId']);
        add(guidOf(grant['principalId']), {
          resource: name,
          // Un rol que no se reconoce se conserva con su ID en vez de ocultarlo.
          value: (roleId && roles.get(roleId)) || roleId || 'desconocido',
          type: 'application',
        });
      }
    }
    for (const grant of await this.#all('/v1.0/oauth2PermissionGrants?$top=999')) {
      const resource = resourceName.get(guidOf(grant['resourceId']) ?? '') ?? 'otra';
      for (const value of (text(grant['scope'], 8_000) ?? '').split(/\s+/u).filter(Boolean)) {
        add(guidOf(grant['clientId']), { resource, value: value.slice(0, 128), type: 'delegated' });
      }
    }
    const applications = new Map<string, ObservedApplication>();
    for (const principal of principals) {
      const appId = guidOf(principal['appId']);
      const id = guidOf(principal['id']);
      if (!appId || !id) continue;
      applications.set(appId, {
        appId,
        servicePrincipalId: id,
        displayName: text(principal['displayName']),
        publisher: text(principal['publisherName']),
        ownerTenantId: guidOf(principal['appOwnerOrganizationId']),
        enabled: principal['accountEnabled'] !== false,
        permissions: normalizedPermissions(permissions.get(id) ?? []),
      });
    }
    // Todo tenant tiene al menos las aplicaciones de Microsoft: vacío es una respuesta inválida.
    if (applications.size === 0) throw new M365ReadError('M365_RESPONSE_INVALID');
    return [...applications.values()];
  }

  async #all(path: string): Promise<readonly Json[]> {
    const items: Json[] = [];
    let next: string | undefined = path;
    for (let page = 0; next !== undefined; page += 1) {
      if (page >= MAXIMUM_PAGES) throw new M365ReadError('M365_RESPONSE_INVALID');
      const body: Json = await this.#get(next);
      if (!Array.isArray(body['value'])) throw new M365ReadError('M365_RESPONSE_INVALID');
      items.push(...(body['value'] as Json[]));
      const link: unknown = body['@odata.nextLink'];
      next = typeof link === 'string' ? link : undefined;
    }
    return items;
  }

  async #get(path: string): Promise<Json> {
    let url: URL;
    try {
      url = new URL(path, GRAPH);
    } catch {
      throw new M365ReadError('M365_RESPONSE_INVALID');
    }
    // `nextLink` viene de la respuesta: el token nunca viaja a otro origen.
    if (url.origin !== GRAPH) throw new M365ReadError('M365_RESPONSE_INVALID');
    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await (this.options.fetch ?? globalThis.fetch)(url, {
          headers: { authorization: `Bearer ${await this.options.accessToken()}`, accept: 'application/json' },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          redirect: 'error',
        });
      } catch {
        throw new M365ReadError('M365_UNAVAILABLE');
      }
      if (response.status === 429 || response.status === 503 || response.status === 504) {
        await response.body?.cancel();
        const after = Number(response.headers.get('retry-after'));
        const wait = Number.isFinite(after) && after > 0 ? after * 1_000 : 2 ** attempt * 1_000;
        if (attempt >= MAXIMUM_RETRIES || wait > MAXIMUM_WAIT_MS) {
          throw new M365ReadError(response.status === 429 ? 'M365_THROTTLED' : 'M365_UNAVAILABLE');
        }
        await (this.options.sleep ?? pause)(wait);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 403) throw new M365ReadError('M365_PERMISSION_MISSING');
        throw new M365ReadError(response.status === 401 ? 'M365_UNAUTHORIZED' : 'M365_UNAVAILABLE');
      }
      const body = await response.text();
      if (body.length > MAXIMUM_RESPONSE_BYTES) throw new M365ReadError('M365_RESPONSE_INVALID');
      try {
        const parsed: unknown = JSON.parse(body);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Json;
      } catch {
        // Cae al error de forma.
      }
      throw new M365ReadError('M365_RESPONSE_INVALID');
    }
  }
}
