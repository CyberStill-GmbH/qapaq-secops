import { describe, expect, it } from 'vitest';

import { PROVIDERS, providerOf } from '../src/assistant/investigation-tools.js';

describe('DLP de endpoints como fuente de alertas (find_alerts, Analista IA)', () => {
  it.each([
    'B89 DLP: Ferrispector encontró datos sensibles en un archivo del equipo ADRIAN (regla B89_PII_DNI).',
    'B89 DLP: Ferrispector encontró una credencial guardada en un archivo del equipo ADRIAN (regla B89_CRED_GITHUB_TOKEN).',
    'B89 DLP: apareció una copia exacta de un documento protegido en el equipo ADRIAN.',
  ])('clasifica «%s» como dlp', (title) => {
    expect(providerOf(title)).toBe('dlp');
  });

  it('dlp es un filtro válido y las demás detecciones de Wazuh no cambian', () => {
    expect(PROVIDERS).toContain('dlp');
    expect(providerOf('B89 Windows: Outlook inició un proceso que requiere revisión')).toBe('wazuh');
    expect(providerOf('sshd: intento de autenticación fallido')).toBe('wazuh');
  });
});

describe('clasificación de Sophos y Cato', () => {
  it('reconoce sus alertas como fuentes propias', () => {
    expect(providerOf('B89 Sophos: alerta de seguridad alta en PC-01')).toBe('sophos');
    expect(providerOf('B89 Cato: el SASE permitió tráfico con detección')).toBe('cato');
  });
});
