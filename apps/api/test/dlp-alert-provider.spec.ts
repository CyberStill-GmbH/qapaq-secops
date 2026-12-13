import { describe, expect, it } from 'vitest';

import { PROVIDERS, providerOf } from '../src/assistant/investigation-tools.js';

describe('DLP de endpoints como fuente de alertas (find_alerts, Analista IA)', () => {
  it.each([
    'QAPAQ DLP: Ferrispector encontró datos sensibles en un archivo del equipo ADRIAN (regla QAPAQ_PII_DNI).',
    'QAPAQ DLP: Ferrispector encontró una credencial guardada en un archivo del equipo ADRIAN (regla QAPAQ_CRED_GITHUB_TOKEN).',
    'QAPAQ DLP: apareció una copia exacta de un documento protegido en el equipo ADRIAN.',
  ])('clasifica «%s» como dlp', (title) => {
    expect(providerOf(title)).toBe('dlp');
  });

  it('dlp es un filtro válido y las demás detecciones de Wazuh no cambian', () => {
    expect(PROVIDERS).toContain('dlp');
    expect(providerOf('QAPAQ Windows: Outlook inició un proceso que requiere revisión')).toBe(
      'wazuh',
    );
    expect(providerOf('sshd: intento de autenticación fallido')).toBe('wazuh');
  });
});

describe('clasificación de Jira', () => {
  it('reconoce alertas de Jira como fuente propia', () => {
    expect(providerOf('Jira: permiso de proyecto cambiado')).toBe('jira');
  });
});
