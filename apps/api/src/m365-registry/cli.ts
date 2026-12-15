/**
 * Importador del registro de Microsoft 365 (docs/34). Se ejecuta dentro del contenedor del API, con su
 * misma configuración; lee el archivo por la entrada estándar, así no queda copiado en el nodo:
 *
 *   node dist/m365-registry/cli.js applications < aplicaciones.json
 *   node dist/m365-registry/cli.js delegations < buzones.csv
 *   node dist/m365-registry/cli.js delegations --approver jefe@empresa --reason "…" [--expires 2027-06-30] < buzones.csv
 *
 * Sin `--approver`, las delegaciones quedan pendientes. Solo imprime conteos.
 */

import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';

import { loadAccessConfig, loadSocPersistenceConfig } from '@qapaq/configuration';

import { connectionStringFor } from '../bootstrap.js';
import { resolveApiSecretEnvironment } from '../runtime/secret-environment.js';
import { ImportFormatError, parseApplications, parseDelegations } from './import.js';
import { parseApproval } from './input.js';
import { M365Registry } from './service.js';

const OPERATOR = { id: 'system:m365-registry-cli' };

async function run(): Promise<Readonly<Record<string, unknown>>> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      approver: { type: 'string' },
      reason: { type: 'string' },
      expires: { type: 'string' },
    },
  });
  const kind = positionals[0];
  if (kind !== 'applications' && kind !== 'delegations') {
    throw new ImportFormatError('indica `applications` o `delegations`');
  }
  const wantsApproval = Object.values(values).some((value) => value !== undefined);
  if (wantsApproval && kind === 'applications') {
    throw new ImportFormatError('las aplicaciones se aprueban en la consola');
  }
  const approval = wantsApproval
    ? parseApproval(
        { approver: values.approver, reason: values.reason, expiresAt: values.expires ?? null },
        new Date(),
        (field) => {
          throw new ImportFormatError(`dato inválido: ${field}`);
        },
      )
    : undefined;
  const content = await text(process.stdin);
  const applications = kind === 'applications' ? parseApplications(content) : [];
  const delegations = kind === 'delegations' ? parseDelegations(content) : undefined;

  const environment = await resolveApiSecretEnvironment(process.env);
  const persistence = loadSocPersistenceConfig(environment);
  if (persistence.mode !== 'postgres') throw new Error('M365_IMPORT_REQUIRES_POSTGRES');
  const connection = {
    connectionString: connectionStringFor(persistence),
    connectionTimeoutMs: persistence.postgres.connectionTimeoutMs,
    statementTimeoutMs: persistence.postgres.statementTimeoutMs,
    maxConnections: 2,
  };
  const [{ PostgresSocPersistence }, { PrismaM365RegistryStore }] = await Promise.all([
    import('@qapaq/soc/postgres'),
    import('@qapaq/database'),
  ]);
  const soc = PostgresSocPersistence.connect(connection);
  const store = PrismaM365RegistryStore.connect(connection);
  try {
    await Promise.all([soc.ready(), store.ready()]);
    const registry = new M365Registry({
      tenantId: loadAccessConfig(environment).tenantId,
      store,
      audit: () => soc.audit,
      now: () => new Date(),
    });
    if (delegations) {
      const summary = await registry.importDelegations(delegations.delegations, OPERATOR, approval);
      return { kind, ...summary, skipped: delegations.skipped };
    }
    const summary = await registry.importApplications(applications, OPERATOR);
    if (!summary) throw new Error('M365_SYNC_IN_PROGRESS');
    return { kind, ...summary };
  } finally {
    await Promise.allSettled([store.close(), soc.close()]);
  }
}

try {
  console.log(JSON.stringify(await run()));
} catch (error) {
  // Nunca se imprime el mensaje de un error ajeno: podría llevar la conexión o direcciones.
  const known = error instanceof Error && /^(?:M365_|CONFIG_)/u.test(error.message);
  console.error(known ? (error as Error).message : 'M365_IMPORT_FAILED');
  process.exitCode = 1;
}
