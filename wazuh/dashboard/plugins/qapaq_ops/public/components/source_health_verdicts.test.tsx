/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  emptyLevels,
  normalizeRunDetail,
  OverviewResponse,
  parseVerdicts,
  serviceVerdict,
  SourceVerdict,
  SourceVerdictView,
  verdictHeadline,
} from '../../common';
import { SourcesHealthPanel } from './operations_view';
import { providerStatus, wazuhStatus } from './service_status';
import {
  ingestLagText,
  SourceVerdictCard,
  SourceVerdicts,
  verdictSignalItems,
  volumeText,
} from './sources_view';

function verdict(
  value: SourceVerdict,
  reasons: string[],
  patch: Partial<SourceVerdictView> = {},
): SourceVerdictView {
  return {
    id: 'aws',
    label: 'AWS',
    provider: 'aws',
    verdict: value,
    reasons,
    lastHeartbeatAt: '2026-11-18T11:58:00.000Z',
    lastSuccessfulRunAt: '2026-11-18T11:58:00.000Z',
    lastAuthOkAt: '2026-11-18T11:58:00.000Z',
    lastEventAt: null,
    canaryAt: null,
    heartbeat: {
      outcome: 'ok',
      auth: 'ok',
      httpStatusClass: '2xx',
      errorCode: null,
      itemsFetched: 0,
      cursorAdvanced: false,
      cursorPosition: null,
      consecutiveFailures: 0,
      collectorVersion: '2026.11.17',
    },
    providerLagSeconds: null,
    ingestLag: null,
    volume: null,
    expectedHeartbeatMs: 300000,
    measuredAt: '2026-11-18T12:00:00.000Z',
    ...patch,
  };
}

const CASES: [SourceVerdict, string[], string, string][] = [
  ['healthy', ['HEARTBEAT_OK', 'EVENTS_RECENT'], 'Funciona', 'Eventos recientes'],
  [
    'quiet',
    ['HEARTBEAT_OK', 'NO_RECENT_EVENTS'],
    'Sin eventos (normal)',
    'Sin eventos nuevos; el colector funciona',
  ],
  ['degraded', ['VOLUME_DROP'], 'Con problemas', 'Llegan menos eventos de lo habitual'],
  ['failing', ['AUTH_EXPIRED'], 'Caída', 'Credencial vencida'],
  ['unknown', ['HEARTBEAT_NEVER_SEEN'], 'Sin comprobar', 'El colector nunca reportó'],
];

describe('tarjeta de salud por fuente', () => {
  it.each(CASES)(
    '%s: rótulo, motivo en español y estado accesible',
    (value, reasons, label, reason) => {
      const markup = renderToStaticMarkup(<SourceVerdictCard item={verdict(value, reasons)} />);
      expect(markup).toContain(label);
      expect(markup).toContain(reason);
      expect(markup).toContain('aria-labelledby="qapaq-source-aws"');
      expect(markup).toContain(`data-verdict="${value}"`);
      // El glifo es decorativo: el estado no depende solo del color.
      expect(markup).toContain('aria-hidden="true"');
    },
  );

  it('una señal sin dato se escribe «Sin dato», nunca 0 ni una suposición', () => {
    const items = verdictSignalItems(
      verdict('unknown', ['HEARTBEAT_NEVER_SEEN'], {
        lastHeartbeatAt: null,
        lastSuccessfulRunAt: null,
        lastAuthOkAt: null,
        heartbeat: null,
      }),
    );
    expect(items.map((entry) => entry.title)).toEqual([
      'Último reporte del colector',
      'Última lectura correcta',
      'Última autenticación correcta',
      'Último evento',
      'Volumen vs lo esperado',
      'Retraso hasta el SIEM',
      'Atraso del proveedor',
      'Evento de prueba automático',
      'Última lectura',
    ]);
    for (const entry of items) {
      const text = renderToStaticMarkup(<>{entry.description}</>);
      expect(text).toContain('Sin dato');
      expect(text).not.toMatch(/>0</);
    }
    expect(volumeText(null)).toBe('Sin dato');
    expect(ingestLagText(null)).toBe('Sin dato');
    expect(
      volumeText({ windowHours: 3, current: 0, expected: null, weeksUsed: 1, drop: false }),
    ).toBe('0 en 3 h · esperado: Sin dato (1 semana con datos)');
  });

  it('silenciosa y fallando se distinguen por rótulo, tono y motivo', () => {
    const quiet = renderToStaticMarkup(
      <SourceVerdictCard item={verdict('quiet', ['HEARTBEAT_OK', 'NO_RECENT_EVENTS'])} />,
    );
    const failing = renderToStaticMarkup(
      <SourceVerdictCard
        item={verdict('failing', ['HEARTBEAT_MISSING'], {
          lastHeartbeatAt: '2026-11-18T09:00:00.000Z',
        })}
      />,
    );
    expect(quiet).toContain('Sin eventos (normal)');
    expect(quiet).not.toContain('Caída');
    expect(failing).toContain('El colector dejó de reportar');
    expect(quiet).toContain('#8fb3d9');
    expect(failing).toContain('#ff5f57');
  });

  it('lista vacía o API anterior: lo dice, no inventa fuentes', () => {
    expect(renderToStaticMarkup(<SourceVerdicts verdicts={[]} model={null} />)).toContain(
      'No se pudo medir la salud por fuente',
    );
    expect(
      parseVerdicts([{ id: 'x', verdict: 'great' }, null, { id: 'y', verdict: 'quiet' }]),
    ).toHaveLength(1);
  });
});

describe('tarjetas del Resumen usan el mismo veredicto', () => {
  const overview = {
    integrations: {
      wazuh: { state: 'auto', missingPermissions: [], note: '' },
      aws: { state: 'auto', missingPermissions: [], note: '' },
      office365: { state: 'auto', missingPermissions: [], note: '' },
    },
    alertsAccess: 'ok',
    providers: {
      aws: {
        events24h: 5,
        lastEventAt: '2026-11-18T11:00:00Z',
        levels24h: emptyLevels(),
        metrics: {},
      },
    },
  } as unknown as OverviewResponse;

  it('el veredicto medido manda sobre los eventos frescos', () => {
    const status = providerStatus('aws', overview, Date.parse('2026-11-18T12:00:00Z'), [
      verdict('failing', ['AUTH_EXPIRED']),
    ]);
    expect(status).toEqual({ tone: 'fail', label: 'Caída', detail: 'Credencial vencida' });
    const quiet = providerStatus('aws', overview, Date.parse('2026-11-18T12:00:00Z'), [
      verdict('quiet', ['HEARTBEAT_OK', 'NO_RECENT_EVENTS']),
    ]);
    expect(quiet).toEqual({
      tone: 'info',
      label: 'Sin eventos (normal)',
      detail: 'Sin eventos nuevos; el colector funciona',
    });
  });

  it('M365: el peor veredicto medido; una fuente opcional desconocida no tapa a otra medida', () => {
    const items = [
      verdict('healthy', ['HEARTBEAT_OK', 'EVENTS_RECENT'], { id: 'm365' }),
      verdict('degraded', ['PROVIDER_LAG'], { id: 'entra' }),
    ];
    expect(serviceVerdict(items, 'office365')!.id).toBe('entra');
    expect(
      serviceVerdict(
        [
          verdict('unknown', ['HEARTBEAT_NEVER_SEEN'], { id: 'sharepoint-audit' }),
          verdict('healthy', ['HEARTBEAT_OK'], { id: 'sharepoint-posture' }),
        ],
        'sharepoint',
      )!.verdict,
    ).toBe('healthy');
  });

  it('sin medición en el despliegue sigue la lectura de eventos anterior', () => {
    const status = providerStatus('aws', overview, Date.parse('2026-11-18T12:00:00Z'), [
      verdict('unknown', ['SIGNALS_NOT_CONFIGURED']),
    ]);
    expect(status.label).toBe('Funciona');
    expect(
      wazuhStatus(overview, null, Date.parse('2026-11-18T12:00:00Z'), [
        verdict('failing', ['INGESTION_FAILED'], { id: 'wazuh-indexer' }),
      ]).label,
    ).toBe('Caída');
  });

  it('una línea de motivo por veredicto', () => {
    expect(
      verdictHeadline({ verdict: 'quiet', reasons: ['HEARTBEAT_OK', 'NO_RECENT_EVENTS'] }),
    ).toBe('Sin eventos nuevos; el colector funciona');
    expect(verdictHeadline({ verdict: 'unknown', reasons: [] })).toBe('Sin comprobar');
  });
});

describe('operaciones y expediente del Analista IA', () => {
  it('la sección de fuentes lista los problemas nuevos en español', () => {
    const markup = renderToStaticMarkup(
      <SourcesHealthPanel
        section={{
          status: 'DEGRADED',
          degradedReasons: ['SOURCE_AUTH_FAILED', 'SOURCE_VOLUME_DROP'],
          modelVersion: 'qapaq-source-health-2026-11-18.1',
          measuredAt: '2026-11-18T12:00:00.000Z',
          counts: { healthy: 3, quiet: 2, degraded: 1, failing: 1, unknown: 2 },
          issues: [{ code: 'SOURCE_AUTH_FAILED', sourceId: 'office365' }],
          sources: [
            { id: 'office365', verdict: 'failing', reasons: ['AUTH_DENIED'] },
            { id: 'aws', verdict: 'degraded', reasons: ['VOLUME_DROP'] },
            { id: 'wazuh-agents', verdict: 'quiet', reasons: ['NO_RECENT_EVENTS'] },
          ],
        }}
      />,
    );
    expect(markup).toContain('Una fuente tiene la credencial vencida o rechazada');
    expect(markup).toContain('Una fuente no trae los eventos esperados');
    expect(markup).toContain('Sin eventos (normal): 2');
    expect(markup).toContain('El proveedor rechazó la credencial o el permiso');
    // Nombre legible de la fuente, nunca su id; la silenciosa no se lista como problema.
    expect(markup).toContain('<strong>AWS</strong>');
    expect(markup).not.toContain('<strong>aws</strong>');
    expect(markup).not.toContain('Agentes Wazuh</strong>');
  });

  it('el expediente conserva el veredicto y los motivos por fuente', () => {
    const detail = normalizeRunDetail({
      id: '11111111-1111-4111-8111-111111111111',
      status: 'completed',
      evidence: {
        complete: true,
        sources: [
          {
            id: 'm365',
            label: 'Microsoft 365',
            state: 'healthy',
            fresh: true,
            verdict: 'quiet',
            reasons: ['NO_RECENT_EVENTS'],
          },
          { id: 'old', label: 'Antigua', state: 'healthy', fresh: true },
        ],
      },
    });
    const sources = detail?.evidence?.sources ?? [];
    expect(sources[0]).toMatchObject({ verdict: 'quiet', reasons: ['NO_RECENT_EVENTS'] });
    expect(sources[1]).toMatchObject({ verdict: null, reasons: [] });
  });
});
