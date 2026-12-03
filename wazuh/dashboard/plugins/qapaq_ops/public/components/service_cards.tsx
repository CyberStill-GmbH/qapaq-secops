/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { attentionQuery, ServiceAttentionList } from './service_attention';
import { EuiButtonEmpty, EuiText } from '@elastic/eui';
import {
  INTEGRATIONS,
  IntegrationSpec,
  ProviderId,
  PROVIDER_IDS,
  discoverUrlForQuery,
  ServiceId,
  SOURCE_STATE_LABEL,
  SOURCE_TONE,
  ServiceAttention,
} from '../../common';
import {
  formatNumber,
  integrationLinks,
  LastEvent,
  Metric,
  MetricList,
  PlatformData,
  SeverityBar,
  SkeletonCard,
  StatusPill,
} from './overview_parts';
import { ServiceMark } from './vendor_logo';
import { declaredStatus, providerStatus, ServiceStatus, wazuhStatus } from './service_status';

export interface ServiceModel {
  readonly attention?: ServiceAttention;
  readonly spec: IntegrationSpec;
  readonly status: ServiceStatus;
  readonly metrics: readonly Metric[];
  readonly lastEventAt: string | null | undefined;
  readonly events24h: number | null;
  /** `true` mientras su fuente principal sigue cargando. */
  readonly loading: boolean;
}

const isProvider = (id: ServiceId): id is ProviderId =>
  (PROVIDER_IDS as readonly string[]).includes(id);

/** Convierte cada conteo con consulta en un enlace a Discover con esas alertas. */
export function linkedMetrics(metrics: readonly Metric[], basePath: string): Metric[] {
  return metrics.map((metric) =>
    metric.drill
      ? {
          ...metric,
          href: discoverUrlForQuery(basePath, metric.drill.kql, metric.drill.from, 'now'),
        }
      : metric,
  );
}

function providerMetrics(id: ProviderId, data: PlatformData): Metric[] {
  const stats = data.overview.data?.providers?.[id];
  if (!stats) return [];
  return [
    { label: 'Eventos 24 h', value: formatNumber(stats.events24h) },
    {
      label: 'Altas y críticas 24 h',
      value: formatNumber(stats.levels24h.high + stats.levels24h.critical),
      drill: { kql: attentionQuery(id, false), from: 'now-24h' },
    },
  ];
}

function serviceModel(spec: IntegrationSpec, data: PlatformData): ServiceModel {
  const overview = data.overview.data;
  const declared = declaredStatus(overview?.integrations[spec.id]);
  if (isProvider(spec.id)) {
    const stats = overview?.providers?.[spec.id];
    return {
      spec,
      status: data.overview.error ? errorStatus() : providerStatus(spec.id, overview),
      metrics: providerMetrics(spec.id, data),
      lastEventAt: stats?.lastEventAt,
      events24h: stats?.events24h ?? null,
      loading: data.overview.loading && !overview,
    };
  }
  if (spec.id === 'wazuh') {
    const source = data.sources.data?.[0] ?? null;
    const agents = overview?.agents;
    const metrics: Metric[] = [];
    if (agents && agents.total > 0) {
      metrics.push({
        label: 'Agentes activos',
        value: `${formatNumber(agents.active)} / ${formatNumber(agents.total)}`,
        emphasis: agents.disconnected > 0 ? 'warning' : undefined,
      });
    } else if (overview && overview.monitoringAccess !== 'ok') {
      metrics.push({ label: 'Agentes', value: 'Sin permiso', hint: 'wazuh-monitoring-*' });
    }
    if (overview?.siem) {
      metrics.push({ label: 'Alertas 24 h', value: formatNumber(overview.siem.total24h) });
      metrics.push({
        label: 'Altas y críticas',
        value: formatNumber(overview.siem.levels24h.high + overview.siem.levels24h.critical),
        drill: { kql: attentionQuery('wazuh', false), from: 'now-24h' },
      });
    }
    if (source) {
      metrics.push({
        label: 'Ingesta QAPAQ',
        value: SOURCE_STATE_LABEL[source.state],
        emphasis: SOURCE_TONE[source.state] === 'fail' ? 'danger' : undefined,
      });
    }
    return {
      spec,
      status: data.overview.error ? errorStatus() : wazuhStatus(overview, source),
      metrics,
      lastEventAt: source?.lastEventAt ?? overview?.siem?.trend24h.slice(-1)[0]?.at ?? null,
      events24h: overview?.siem?.total24h ?? null,
      loading: data.overview.loading && !overview,
    };
  }
  if (spec.id === 'respond') {
    const up = data.respond.data;
    return {
      spec,
      status:
        declared ??
        (up === null
          ? { tone: 'neutral', label: 'Consultando…', detail: null }
          : up
            ? { tone: 'ok', label: 'Disponible', detail: null }
            : {
                tone: 'fail',
                label: 'Sin respuesta',
                detail: 'El frontal de Respond no respondió.',
              }),
      metrics: [{ label: 'Aprobación', value: 'Líder SOC' }],
      lastEventAt: undefined,
      events24h: null,
      loading: data.respond.loading && up === null,
    };
  }
  if (spec.id === 'qapaqzito') {
    const config = data.qapaqzito.data;
    return {
      spec,
      status:
        declared ??
        (config === null
          ? {
              tone: 'neutral',
              label: data.qapaqzito.loading ? 'Consultando…' : 'Sin dato',
              detail: null,
            }
          : config.enabled
            ? { tone: 'ok', label: 'Disponible', detail: null }
            : {
                tone: 'neutral',
                label: 'Sin proveedor de IA',
                detail: 'La API no tiene un proveedor de IA configurado.',
              }),
      metrics: config
        ? [
            {
              label: 'Modo',
              value: config.readOnly === false ? 'Lectura y escritura' : 'Solo lectura',
            },
          ]
        : [],
      lastEventAt: undefined,
      events24h: null,
      loading: data.qapaqzito.loading && config === null,
    };
  }
  // Correo de alertas.
  const byStatus = data.operations.data?.sections.soc?.notifications.byStatus;
  const failed = byStatus ? (byStatus.failed ?? 0) + (byStatus.indeterminate ?? 0) : null;
  return {
    spec,
    status:
      declared ??
      (failed && failed > 0
        ? { tone: 'warn', label: 'Con fallos de entrega', detail: null }
        : { tone: 'ok', label: 'Configurado', detail: null }),
    metrics: [
      { label: 'Umbral', value: 'Nivel ≥ 8' },
      ...(failed === null ? [] : [{ label: 'Fallidas', value: formatNumber(failed) } as Metric]),
    ],
    lastEventAt: undefined,
    events24h: null,
    loading: false,
  };
}

function errorStatus(): ServiceStatus {
  return {
    tone: 'fail',
    label: 'No se pudo consultar',
    detail: 'El servidor del dashboard no respondió.',
  };
}

export function serviceModels(data: PlatformData): ServiceModel[] {
  return INTEGRATIONS.map((spec) => ({
    ...serviceModel(spec, data),
    attention: data.overview.data?.attention?.[spec.id],
  }));
}

export function ServiceCard({
  model,
  basePath,
  compact = false,
}: {
  model: ServiceModel;
  basePath: string;
  compact?: boolean;
}) {
  if (model.loading) return <SkeletonCard />;
  const { spec, status } = model;
  const links = integrationLinks(spec, basePath).slice(0, compact ? 2 : 6);
  return (
    <article className="qapaqService" data-tone={status.tone} aria-label={spec.name}>
      <header className="qapaqService__header">
        <ServiceMark spec={spec} basePath={basePath} />
        <div className="qapaqService__title">
          <h3>{spec.name}</h3>
          <span className="qapaqService__vendor">{spec.summary}</span>
        </div>
      </header>
      <div className="qapaqService__status">
        <StatusPill status={status} />
        {status.detail && (
          <EuiText size="xs" color="subdued">
            <p>{status.detail}</p>
          </EuiText>
        )}
      </div>
      <MetricList metrics={linkedMetrics(model.metrics, basePath)} />
      {(spec.id === 'wazuh' || isProvider(spec.id)) && (
        <ServiceAttentionList
          service={spec.id}
          name={spec.name}
          data={model.attention}
          basePath={basePath}
        />
      )}
      <footer className="qapaqService__footer">
        {model.lastEventAt !== undefined ? <LastEvent iso={model.lastEventAt} /> : <span />}
        <span className="qapaqService__links">
          {links.map((link) => (
            <EuiButtonEmpty key={link.href} size="xs" href={link.href} flush="right">
              {link.label}
            </EuiButtonEmpty>
          ))}
        </span>
      </footer>
    </article>
  );
}

export function ProviderSeverity({ model, data }: { model: ServiceModel; data: PlatformData }) {
  if (!isProvider(model.spec.id)) return null;
  const stats = data.overview.data?.providers?.[model.spec.id];
  if (!stats || stats.events24h === 0) return null;
  return <SeverityBar levels={stats.levels24h} label={`${model.spec.name}, eventos 24 h`} />;
}
