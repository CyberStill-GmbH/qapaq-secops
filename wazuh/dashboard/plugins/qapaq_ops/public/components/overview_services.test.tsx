/*
 * Copyright QAPAQ. SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { attentionQuery } from './service_attention';
import { integrationSpec, INTEGRATIONS } from '../../common/integrations';
import { integrationLinks } from './overview_parts';
import type { ServiceModel } from './service_cards';
import { orderServices, ServicesSection } from './overview_view';

function model(
  id: string,
  tone: ServiceModel['status']['tone'],
  critical24h?: number,
): ServiceModel {
  const spec = INTEGRATIONS.find((item) => item.id === id)!;
  return {
    spec,
    status: {
      tone,
      label: tone === 'ok' ? 'Funciona' : tone === 'fail' ? 'Caída' : 'Con problemas',
      detail: null,
    },
    metrics: [],
    lastEventAt: undefined,
    events24h: null,
    loading: false,
    critical24h,
  };
}

describe('Servicios en el inicio', () => {
  const models = [
    model('wazuh', 'ok', 3),
    model('cato', 'warn', 0),
    model('aws', 'fail', 1),
    model('sophos', 'ok', 0),
  ];

  it('muestra TODOS los servicios, también los que funcionan', () => {
    const html = renderToStaticMarkup(<ServicesSection models={models} basePath="/b" />);
    for (const item of models) expect(html).toContain(`aria-label="${item.spec.name}"`);
    expect(html).toContain('Servicios integrados');
  });

  it('filtra los eventos de cada proveedor por todos sus grupos de regla', () => {
    expect(attentionQuery('cato', true)).toBe('rule.level >= 12 and rule.groups: ("cato" or "qapaq_cato")');
    expect(attentionQuery('activeDirectory', false)).toBe(
      'rule.level >= 8 and rule.groups: ("qapaq_ad" or "qapaq_identity")',
    );
    expect(attentionQuery('wazuh', false)).toBe('rule.level >= 8');
    expect(integrationLinks(integrationSpec('sophos'), '/b')[0]).toEqual({
      label: 'Ver dashboard',
      href: '/b/app/dashboards#/view/qapaq-dashboard-sophos',
    });
  });

  it('el catálogo ofrece solo las integraciones vigentes; OpenShift sale sin colector', () => {
    expect(INTEGRATIONS.map((item) => item.id)).toEqual([
      'wazuh', 'office365', 'sharepoint', 'activeDirectory', 'cato', 'sophos', 'aws', 'openshift',
      'respond', 'qapaqzito', 'alertMail',
    ]);
    expect(integrationSpec('openshift')).toMatchObject({ ruleRange: null, ruleGroup: null });
    expect(integrationLinks(integrationSpec('openshift'), '/b')).toEqual([]);
  });

  it('los que necesitan atención primero; con igual estado, más eventos críticos primero', () => {
    expect(orderServices(models).map((item) => item.spec.id)).toEqual([
      'aws',
      'cato',
      'wazuh',
      'sophos',
    ]);
  });

  it('cada tarjeta dice sus eventos críticos de 24 h y enlaza a verlos', () => {
    const html = renderToStaticMarkup(<ServicesSection models={models} basePath="/b" />);
    expect(html).toContain('3 eventos críticos en 24 h →');
    expect(html).toContain('1 evento crítico en 24 h →');
    expect(html).toContain('Sin eventos críticos en 24 h');
    expect(html).toMatch(
      /class="qapaqService__critical"[^>]*href="\/b\/app\/data-explorer\/discover/u,
    );
  });
});
