/**
 * Arma el registro de Microsoft 365: almacén (PostgreSQL o memoria), lector de Graph y bucle.
 *
 * `QAPAQ_M365_REGISTRY_SYNC=graph` enciende la lectura periódica del tenant con el token de aplicación
 * de Entra; sin ella el registro funciona con archivos importados y con lo que enseña la auditoría.
 */

import { ingestCandidate } from '@qapaq/soc';

import { NotificationDispatcher } from '../runtime/notification-dispatcher.js';
import type { SecOpsRuntime } from '../runtime/secops-runtime.js';
import { EntraClientCredentialsTokenSource } from '../runtime/workload-token.js';
import { GraphApplicationReader, M365ReadError } from './graph.js';
import { M365Registry } from './service.js';
import { InMemoryM365RegistryStore } from './store.js';

const PASS_INTERVAL_MS = 15 * 60_000;

export interface M365RegistryComposition {
  readonly registry: M365Registry;
  start(): void;
  stop(): Promise<void>;
  close(): Promise<void>;
}

export async function composeM365Registry(input: {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly runtime: SecOpsRuntime;
  readonly clientId: string;
  readonly clientSecret: string | undefined;
  readonly connection?: {
    readonly connectionString: string;
    readonly connectionTimeoutMs: number;
    readonly statementTimeoutMs: number;
    readonly maxConnections: number;
  };
}): Promise<M365RegistryComposition> {
  const { environment, runtime, clientId, clientSecret, connection } = input;
  const mode = environment['QAPAQ_M365_REGISTRY_SYNC'] ?? 'off';
  if (mode !== 'graph' && mode !== 'off') {
    throw new Error('CONFIG_VALUE_INVALID: QAPAQ_M365_REGISTRY_SYNC');
  }
  if (mode === 'graph' && !clientSecret) throw new Error('M365_REGISTRY_CLIENT_SECRET_MISSING');
  const durable = connection
    ? (await import('@qapaq/database')).PrismaM365RegistryStore.connect(connection)
    : undefined;
  try {
    await durable?.ready();
  } catch (error) {
    await durable?.close();
    throw error;
  }
  const reader =
    mode === 'graph' && clientSecret
      ? new GraphApplicationReader({
          accessToken: new EntraClientCredentialsTokenSource({
            tenantId: runtime.tenantId,
            clientId,
            clientSecret,
            scope: 'https://graph.microsoft.com/.default',
          }).token,
        })
      : undefined;
  // Solo el código: un mensaje de error podría llevar direcciones o nombres del tenant.
  const onError = (error: unknown) =>
    console.error(
      JSON.stringify({
        event: 'qapaq_m365_registry_error',
        code: error instanceof M365ReadError ? error.code : 'M365_REGISTRY_FAILED',
      }),
    );
  const registry = new M365Registry({
    tenantId: runtime.tenantId,
    store: durable ?? new InMemoryM365RegistryStore(),
    audit: () => runtime.audit,
    now: () => runtime.now(),
    ...(reader ? { read: () => reader.read() } : {}),
    notify: async (candidate) => {
      const result = await ingestCandidate(
        runtime.socDependencies(),
        candidate,
        'system:m365-registry',
      );
      if (!result.ok) throw new Error('M365_NOTICE_REJECTED');
      runtime.dispatcher.kick();
      if (result.value.created) runtime.analyst?.alertCreated(result.value.alert);
    },
    onError,
  });
  const loop = new NotificationDispatcher({
    drain: () => registry.tick(),
    intervalMs: PASS_INTERVAL_MS,
    onError,
  });
  return {
    registry,
    start: () => loop.start(),
    stop: () => loop.stop(),
    close: async () => durable?.close(),
  };
}
