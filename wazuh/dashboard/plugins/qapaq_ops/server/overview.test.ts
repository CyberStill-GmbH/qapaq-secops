/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

import {
  alertsAggregationQuery,
  buildOverview,
  isoInstant,
  parseAgents,
  parseAlertsAggregation,
  parseTopEvents,
  SearchClient,
} from './overview';
import { IntegrationsConfig } from '../common/integrations';

const AUTO = { state: 'auto' as const, missingPermissions: [], note: '' };
const INTEGRATIONS: IntegrationsConfig = {
  wazuh: AUTO,
  office365: { state: 'blocked', missingPermissions: ['ActivityFeed.Read'], note: '' },
  sharepoint: {
    state: 'disabled',
    missingPermissions: [],
    note: 'Permisos pendientes de validar.',
  },
  activeDirectory: AUTO,
  cato: AUTO,
  sophos: AUTO,
  openshift: AUTO,
  aws: AUTO,
  respond: AUTO,
  qapaqzito: AUTO,
  alertMail: { state: 'blocked', missingPermissions: ['Mail.Send'], note: '' },
};

const levels = (low: number, medium: number, high: number, critical: number) => ({
  buckets: [
    { key: 'low', doc_count: low },
    { key: 'medium', doc_count: medium },
    { key: 'high', doc_count: high },
    { key: 'critical', doc_count: critical },
  ],
});

const AGGREGATION = {
  aggregations: {
    last24h: {
      doc_count: 30,
      levels: levels(20, 6, 3, 1),
      agents: { value: 2 },
      trend: { buckets: [{ key: Date.parse('2026-11-04T10:00:00Z'), levels: levels(1, 0, 0, 0) }] },
      providers: {
        buckets: {
          sophos: { doc_count: 5, levels: levels(1, 2, 1, 1) },
          cato: { doc_count: 9, levels: levels(9, 0, 0, 0) },
        },
      },
    },
    last7d: { trend: { buckets: [] } },
    providers: {
      buckets: {
        sophos: { last: { value: Date.parse('2026-11-04T14:40:00Z') } },
        activeDirectory: { last: { value: null } },
        cato: { last: { value: Date.parse('2026-11-04T15:00:00Z') } },
      },
    },
  },
};

describe('overview: consultas', () => {
  it('agrega por grupo de regla de cada proveedor sin traer documentos', () => {
    const query = alertsAggregationQuery() as {
      size: number;
      aggs: { providers: { filters: { filters: Record<string, unknown> } } };
    };
    expect(query.size).toBe(0);
    expect(Object.keys(query.aggs.providers.filters.filters)).toEqual([
      'office365',
      'sharepoint',
      'activeDirectory',
      'cato',
      'sophos',
      'openshift',
      'aws',
    ]);
    expect(query.aggs.providers.filters.filters.cato).toEqual({
      term: { 'rule.groups': 'qapaq_cato' },
    });
    expect(query.aggs.providers.filters.filters.openshift).toEqual({
      term: { 'rule.groups': 'qapaq_openshift' },
    });
    expect(query.aggs.providers.filters.filters.activeDirectory).toEqual({
      terms: { 'rule.groups': ['qapaq_ad', 'qapaq_identity'] },
    });
  });
});

describe('overview: lectura', () => {
  it('arma cifras del SIEM y de cada proveedor; uno sin datos queda en cero', () => {
    const { siem, providers } = parseAlertsAggregation(AGGREGATION);
    expect(siem.total24h).toBe(30);
    expect(siem.levels24h).toEqual({ low: 20, medium: 6, high: 3, critical: 1 });
    expect(siem.trend24h[0]).toEqual({
      at: '2026-11-04T10:00:00.000Z',
      levels: { low: 1, medium: 0, high: 0, critical: 0 },
    });
    expect(providers.sophos).toMatchObject({
      events24h: 5,
      lastEventAt: '2026-11-04T14:40:00.000Z',
      levels24h: { low: 1, medium: 2, high: 1, critical: 1 },
    });
    expect(providers.cato.lastEventAt).toBe('2026-11-04T15:00:00.000Z');
    expect(providers.activeDirectory).toMatchObject({
      events24h: 0,
      lastEventAt: null,
      metrics: {},
    });
    expect(providers.openshift).toMatchObject({ events24h: 0, lastEventAt: null });
    expect(providers.aws.events24h).toBe(0);
  });

  it('eventos relevantes: instante ISO en UTC y proveedor por grupo', () => {
    const [event] = parseTopEvents({
      hits: {
        hits: [
          {
            _id: 'x1',
            _source: {
              timestamp: '2026-11-04T14:40:00.885+0000',
              rule: {
                id: '101201',
                level: 15,
                description: 'QAPAQ Sophos: amenaza activa',
                groups: ['qapaq_provider', 'qapaq_malware', 'qapaq_sophos'],
              },
              agent: { name: 'wazuh.manager' },
            },
          },
        ],
      },
    });
    expect(event).toEqual({
      id: 'x1',
      at: '2026-11-04T14:40:00.885Z',
      level: 15,
      ruleId: '101201',
      description: 'QAPAQ Sophos: amenaza activa',
      agent: 'wazuh.manager',
      provider: 'sophos',
    });
    expect(isoInstant('nada')).toBe('');
  });

  it('agentes: último estado por agente, sin contar el manager, y conteo por grupo', () => {
    const latest = (id: string, status: string, group: string[]) => ({
      key: id,
      latest: {
        hits: { hits: [{ _source: { status, group, timestamp: '2026-11-04T15:15:00Z' } }] },
      },
    });
    const agents = parseAgents({
      aggregations: {
        agents: {
          buckets: [
            latest('000', 'active', []),
            latest('001', 'active', ['linux-servers', 'linux-pilot']),
            latest('002', 'disconnected', ['linux-servers']),
          ],
        },
      },
    });
    expect(agents).toMatchObject({ total: 2, active: 1, disconnected: 1 });
    expect(agents.groups).toEqual({ 'linux-servers': 2, 'linux-pilot': 1 });
  });
});

describe('overview: permisos', () => {
  it('un índice sin permiso queda como forbidden y el resto se responde igual', async () => {
    const client: SearchClient = {
      search: async ({ index }) => {
        if (index === 'wazuh-monitoring-*') {
          throw Object.assign(new Error('no'), { statusCode: 403 });
        }
        return { body: index === 'wazuh-alerts-*' ? AGGREGATION : {} };
      },
    };
    const overview = await buildOverview(client, INTEGRATIONS, new Date('2026-11-04T16:00:00Z'));
    expect(overview.alertsAccess).toBe('ok');
    expect(overview.monitoringAccess).toBe('forbidden');
    expect(overview.agents).toBeNull();
    expect(overview.integrations.office365.missingPermissions).toEqual(['ActivityFeed.Read']);
  });
});
