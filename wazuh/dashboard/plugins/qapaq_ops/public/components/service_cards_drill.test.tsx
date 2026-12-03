import { linkedMetrics } from './service_cards';

describe('linkedMetrics', () => {
  it('convierte el conteo con consulta en un enlace a las alertas contadas', () => {
    const [critical, plain] = linkedMetrics(
      [
        {
          label: 'Críticas',
          value: '3',
          drill: { kql: 'rule.groups: "qapaq_sophos" and rule.level >= 12', from: 'now-30d' },
        },
        { label: 'Eventos 24 h', value: '2' },
      ],
      '/base',
    );
    expect(critical.href).toContain('/base/app/data-explorer/discover#?');
    expect(decodeURIComponent(critical.href as string)).toContain('qapaq_sophos');
    expect(decodeURIComponent(critical.href as string)).toContain('now-30d');
    expect(plain.href).toBeUndefined();
  });
});
