/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

/**
 * Alertas DLP dentro de la pantalla DLP: responde «¿qué encontró RabbitDLP que alguien tenga que
 * mirar?» sin obligar a saber que existe la cola del SOC ni cómo filtrarla. Cada alerta lleva a su
 * detalle, a la investigación y a Qapaqzito; la sección entera puede pedirle a Qapaqzito un informe DLP.
 *
 * Las alertas son las de la cola (`GET /alerts?q=QAPAQ DLP`), las mismas que tría el SOC: aquí no se
 * cambia su estado, solo se muestran y se enlazan.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { EuiButton, EuiButtonEmpty, EuiCallOut, EuiLoadingContent } from '@elastic/eui';
import type { Alert, Page } from '../../common/api_contract';
import { alertQuestion } from '../../common/qapaqzito_bridge';
import { QapaqApiError } from '../api/client';
import { askQapaqzito } from '../qapaqzito_bridge';
import { useChanges, useConsole } from './console_context';
import { alertInvestigationHref } from './investigation_links';
import { PriorityMark, Timestamp } from './primitives';

/** Texto con que la cola encuentra las alertas DLP: el prefijo del título de las reglas 101110-101122. */
export const DLP_ALERT_QUERY = 'QAPAQ DLP';
const PAGE_SIZE = 10;

export type DlpAlertsState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'error'; readonly error: unknown }
  | { readonly kind: 'ok'; readonly items: readonly Alert[]; readonly more: boolean };

const STATUS_LABEL: Record<Alert['status'], string> = {
  new: 'Nueva',
  acknowledged: 'En revisión',
  triaged: 'Triada',
  escalated: 'Escalada',
  closed: 'Cerrada',
};

/** «QAPAQ DLP: Credencial reconocible en PC-01» → «Credencial reconocible en PC-01». */
export function dlpAlertTitle(title: string): string {
  return title.replace(/^\s*QAPAQ DLP\s*[:·-]\s*/iu, '').trim() || title;
}

/** Equipo de la alerta, si viene como entidad. */
export function dlpAlertHost(alert: Pick<Alert, 'entities'>): string | null {
  const host = alert.entities.find((entity) => /host|device|endpoint|agent/iu.test(entity.kind));
  return host?.label ?? null;
}

export function alertDetailHref(basePath: string, alertId: string): string {
  return `${basePath}/app/qapaq-alerts?${new URLSearchParams({ id: alertId })}`;
}

export function dlpQueueHref(basePath: string): string {
  return `${basePath}/app/qapaq-alerts?${new URLSearchParams({ q: DLP_ALERT_QUERY })}`;
}

/** Borrador para Qapaqzito: un informe DLP del periodo con lo que la consola ya sabe de la flota. */
export function dlpReportPrompt(context: {
  readonly openAlerts: number | null;
  readonly endpoints: number | null;
  readonly attention: number | null;
}): string {
  const lines = [
    'Prepara un informe de DLP (RabbitDLP) de los últimos 7 días para el equipo de seguridad.',
    'Incluye: 1) alertas «QAPAQ DLP» de la cola por prioridad y estado; 2) hallazgos por tipo (dato personal, credencial, documento protegido) y por equipo; 3) equipos con fallas del agente, sin conexión o con la política desactualizada; 4) qué conviene hacer ahora y qué reglas ajustar.',
    'Usa la cola de alertas y los eventos del SIEM (reglas 101110 a 101122). No incluyas contenido de archivos ni datos personales completos.',
  ];
  const facts: string[] = [];
  if (context.openAlerts !== null) facts.push(`${context.openAlerts} alertas DLP abiertas`);
  if (context.endpoints !== null) facts.push(`${context.endpoints} equipos conectados`);
  if (context.attention) facts.push(`${context.attention} necesitan atención`);
  if (facts.length) lines.push(`Lo que muestra la consola ahora: ${facts.join(', ')}.`);
  return lines.join('\n');
}

/** Pasos para investigar una alerta DLP, de lo más rápido a lo más profundo. */
const INVESTIGATION_STEPS = [
  'Abre la alerta: dice qué regla saltó, en qué equipo y el tipo de archivo. Nunca muestra el contenido.',
  'Pulsa «Investigar» para ver la actividad del equipo y de la persona alrededor de ese momento.',
  'Si el archivo tiene huella, búscala en «Monitoreo» o en el SIEM para saber si se copió a otros equipos.',
  'Pide a Qapaqzito un resumen o un informe; luego cierra la alerta en la cola con su veredicto.',
];

export function DlpAlertsPanel({
  state,
  basePath,
  qapaqzitoUnavailable,
  onRetry,
  onAskAlert,
  onReport,
}: {
  state: DlpAlertsState;
  basePath: string;
  /** Qapaqzito no respondió al último pedido (sin permiso o desactivado en esta página). */
  qapaqzitoUnavailable: boolean;
  onRetry: () => void;
  onAskAlert: (alert: Alert) => void;
  onReport: () => void;
}) {
  const count = state.kind === 'ok' ? state.items.length : null;
  return (
    <section className="qapaqPanel qapaqDlpAlerts" aria-labelledby="qapaq-dlp-alerts">
      <div className="qapaqPanel__header">
        <div>
          <h2 id="qapaq-dlp-alerts">Alertas DLP abiertas</h2>
          <p className="qapaqDlp__sub">
            Cada hallazgo de RabbitDLP abre una alerta en la cola del SOC: dato personal como P3;
            credencial o copia de un documento protegido como P2.
          </p>
        </div>
        <div className="qapaqDlp__inlineActions qapaqDlpAlerts__actions">
          <EuiButton size="s" iconType="discuss" onClick={onReport}>
            Pedir informe a Qapaqzito
          </EuiButton>
          <EuiButtonEmpty size="s" href={dlpQueueHref(basePath)} iconType="popout" iconSide="right">
            Abrir en la cola
          </EuiButtonEmpty>
        </div>
      </div>
      {qapaqzitoUnavailable && (
        <EuiCallOut
          color="warning"
          size="s"
          iconType="help"
          title="Qapaqzito no está disponible en esta página"
        >
          <p>
            Tu rol no tiene acceso al asistente o está desactivado. Pide acceso a Qapaqzito al
            administrador.
          </p>
        </EuiCallOut>
      )}

      {state.kind === 'loading' ? (
        <div role="status" aria-label="Cargando alertas DLP">
          <EuiLoadingContent lines={3} />
        </div>
      ) : state.kind === 'forbidden' ? (
        <p className="qapaqDlp__hint">
          Tu rol puede ver DLP pero no la cola de alertas, así que aquí no se listan. Pide el
          permiso de lectura de alertas para investigarlas desde esta pantalla.
        </p>
      ) : state.kind === 'error' ? (
        <EuiCallOut
          color="warning"
          size="s"
          iconType="alert"
          title="No se pudo leer la cola de alertas"
        >
          <p>Los equipos y la política no se ven afectados. Se reintenta solo cada minuto.</p>
          <EuiButtonEmpty size="xs" flush="left" onClick={onRetry}>
            Reintentar ahora
          </EuiButtonEmpty>
        </EuiCallOut>
      ) : state.items.length === 0 ? (
        <p className="qapaqDlp__empty" role="status">
          No hay alertas DLP abiertas. Las cerradas siguen en la cola del SOC.
        </p>
      ) : (
        <>
          <ul
            className="qapaqDlpAlerts__list"
            aria-label={count === 1 ? '1 alerta DLP abierta' : `${count} alertas DLP abiertas`}
          >
            {state.items.map((alert) => {
              const host = dlpAlertHost(alert);
              return (
                <li key={alert.id} className="qapaqDlpAlerts__item" data-priority={alert.priority}>
                  <PriorityMark priority={alert.priority} />
                  <div className="qapaqDlpAlerts__main">
                    <a href={alertDetailHref(basePath, alert.id)} className="qapaqDlpAlerts__title">
                      {dlpAlertTitle(alert.title)}
                    </a>
                    <small>
                      {host && (
                        <>
                          <span data-qapaq-no-translate="">{host}</span>
                          {' · '}
                        </>
                      )}
                      <Timestamp iso={alert.occurredAt} focusable={false} />
                      {' · '}
                      {STATUS_LABEL[alert.status]}
                    </small>
                  </div>
                  <div className="qapaqDlpAlerts__rowActions">
                    <EuiButtonEmpty size="xs" href={alertInvestigationHref(basePath, alert.id)}>
                      Investigar
                    </EuiButtonEmpty>
                    <EuiButtonEmpty
                      size="xs"
                      onClick={() => onAskAlert(alert)}
                      aria-label={`Preguntar a Qapaqzito por ${dlpAlertTitle(alert.title)}`}
                    >
                      Preguntar a Qapaqzito
                    </EuiButtonEmpty>
                  </div>
                </li>
              );
            })}
          </ul>
          {state.more && (
            <a className="qapaqInlineLink" href={dlpQueueHref(basePath)}>
              Ver todas en la cola del SOC
            </a>
          )}
        </>
      )}

      <details className="qapaqGuide__details qapaqDlp__more">
        <summary>Cómo investigar una alerta DLP</summary>
        <ol className="qapaqDlp__installSteps">
          {INVESTIGATION_STEPS.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </details>
    </section>
  );
}

/** Carga las alertas DLP abiertas y se actualiza con el feed de cambios (y cada minuto). */
export function DlpAlertsSection({
  fleet,
}: {
  fleet: { readonly endpoints: number; readonly attention: number } | null;
}) {
  const { api, basePath } = useConsole();
  const [state, setState] = useState<DlpAlertsState>({ kind: 'loading' });
  const [qapaqzitoUnavailable, setQapaqzitoUnavailable] = useState(false);

  const load = useCallback(async () => {
    try {
      const page = await api.get<Page<Alert>>('/alerts', {
        q: DLP_ALERT_QUERY,
        status: 'active',
        pageSize: PAGE_SIZE,
      });
      setState({ kind: 'ok', items: page.items, more: page.nextCursor !== null });
    } catch (error) {
      // Sin `alerts.read` la API responde RESOURCE_UNAVAILABLE (no revela que la cola existe).
      if (
        error instanceof QapaqApiError &&
        (error.code === 'RESOURCE_UNAVAILABLE' || error.status === 403)
      ) {
        setState({ kind: 'forbidden' });
      } else {
        // Se conservan las alertas ya mostradas si solo falló un refresco.
        setState((previous) => (previous.kind === 'ok' ? previous : { kind: 'error', error }));
      }
    }
  }, [api]);

  useEffect(() => {
    let active = true;
    void load();
    const timer = globalThis.setInterval(() => {
      if (active) void load();
    }, 60_000);
    return () => {
      active = false;
      globalThis.clearInterval(timer);
    };
  }, [load]);
  useChanges(['alert'], () => void load());

  const ask = (prompt: string, context?: Readonly<Record<string, string>>) => {
    const opened = askQapaqzito({ prompt, ...(context ? { context } : {}) });
    setQapaqzitoUnavailable(!opened);
  };

  return (
    <DlpAlertsPanel
      state={state}
      basePath={basePath}
      qapaqzitoUnavailable={qapaqzitoUnavailable}
      onRetry={() => {
        setState({ kind: 'loading' });
        void load();
      }}
      onAskAlert={(alert) =>
        ask(
          alertQuestion({
            id: alert.id,
            title: alert.title,
            priority: alert.priority,
            occurredAt: alert.occurredAt,
            ruleId: alert.ruleId ?? null,
            entities: alert.entities.map((entity) => ({ kind: entity.kind, value: entity.label })),
          }),
          { alertId: alert.id },
        )
      }
      onReport={() =>
        ask(
          dlpReportPrompt({
            openAlerts: state.kind === 'ok' && !state.more ? state.items.length : null,
            endpoints: fleet?.endpoints ?? null,
            attention: fleet?.attention ?? null,
          }),
        )
      }
    />
  );
}
