import { describe, expect, it } from 'vitest';

import { ConfigurationError } from '../src/configuration.errors.js';
import { loadLearningEngine, loadSocLearningApprovers } from '../src/configuration-loader.js';
import { redactSecrets } from '../src/redaction/index.js';

const BASE = { QAPAQ_PROFILE: 'test' } as const;
const PRODUCTION = { QAPAQ_PROFILE: 'production' } as const;
const KEY = 'k'.repeat(40);

describe('Aprendizaje SOC · etapa D · aprobadores designados', () => {
  it('vacío por defecto (la activación queda bloqueada)', () => {
    expect(loadSocLearningApprovers(BASE)).toEqual({ approvers: [] });
  });

  it('lee personas separadas por coma', () => {
    expect(
      loadSocLearningApprovers({ ...BASE, QAPAQ_SOC_LEARNING_APPROVERS: 'lead-a, lead-b' }),
    ).toEqual({
      approvers: ['lead-a', 'lead-b'],
    });
  });

  it.each(['svc:qapaq-soc-learning', 'lead-a,lead-a', 'lead a'])('rechaza %s', (value) => {
    expect(() => loadSocLearningApprovers({ ...BASE, QAPAQ_SOC_LEARNING_APPROVERS: value })).toThrow(
      ConfigurationError,
    );
  });
});

describe('Aprendizaje SOC · etapa E · motor', () => {
  it('apagado por defecto, techo en sombra y topes conservadores', () => {
    expect(loadLearningEngine(BASE)).toMatchObject({
      enabled: false,
      maxMode: 'shadow',
      activeRules: [],
      killSwitch: false,
      samplingKey: undefined,
      samplingPercent: 10,
      hourlyCap: 10,
      dailyCap: 30,
      forcedReviewAfter: 20,
      changeCalendarAckUntil: null,
      refreshMinutes: 15,
    });
  });

  it('lee reglas activas, kill switch y calendario confirmado', () => {
    const config = loadLearningEngine({
      ...BASE,
      QAPAQ_LEARNING_ENABLED: 'true',
      QAPAQ_LEARNING_MAX_MODE: 'active',
      QAPAQ_LEARNING_ACTIVE_RULES: 'linux-process:100200, windows-security:4625',
      QAPAQ_LEARNING_KILLED_RULES: 'network:101830',
      QAPAQ_LEARNING_SAMPLING_KEY: KEY,
      QAPAQ_LEARNING_CHANGE_CALENDAR_ACK_UNTIL: '2026-12-20',
    });
    expect(config.activeRules).toEqual(['linux-process:100200', 'windows-security:4625']);
    expect(config.killedRules).toEqual(['network:101830']);
    expect(config.changeCalendarAckUntil?.toISOString()).toBe('2026-12-20T00:00:00.000Z');
    expect(config.samplingKey?.reveal()).toBe(KEY);
  });

  it('la clave de muestreo nunca aparece al redactar la configuración', () => {
    const config = loadLearningEngine({ ...BASE, QAPAQ_LEARNING_SAMPLING_KEY: KEY });
    expect(JSON.stringify(redactSecrets(config))).not.toContain(KEY);
  });

  it.each([
    ['QAPAQ_LEARNING_MAX_MODE', 'on'],
    ['QAPAQ_LEARNING_ENABLED', 'yes'],
    ['QAPAQ_LEARNING_ACTIVE_RULES', 'sin-dos-puntos'],
    ['QAPAQ_LEARNING_SAMPLING_KEY', 'corta'],
    ['QAPAQ_LEARNING_SAMPLING_PERCENT', '0'],
    ['QAPAQ_LEARNING_HOURLY_CAP', '0'],
    ['QAPAQ_LEARNING_REFRESH_MINUTES', '1'],
    ['QAPAQ_LEARNING_CHANGE_CALENDAR_ACK_UNTIL', 'mañana'],
  ])('rechaza %s=%s en vez de ignorarlo', (name, value) => {
    expect(() => loadLearningEngine({ ...BASE, [name]: value })).toThrow(ConfigurationError);
  });

  it('producción: dry_run/active exigen registro del cambio y clave de muestreo', () => {
    expect(() => loadLearningEngine({ ...PRODUCTION, QAPAQ_LEARNING_MAX_MODE: 'active' })).toThrow(
      ConfigurationError,
    );
    expect(() =>
      loadLearningEngine({
        ...PRODUCTION,
        QAPAQ_LEARNING_MAX_MODE: 'active',
        QAPAQ_LEARNING_PROMOTION_REF: 'docs/22#2026-12-01',
      }),
    ).toThrow(ConfigurationError);
    expect(
      loadLearningEngine({
        ...PRODUCTION,
        QAPAQ_LEARNING_MAX_MODE: 'active',
        QAPAQ_LEARNING_PROMOTION_REF: 'docs/22#2026-12-01',
        QAPAQ_LEARNING_SAMPLING_KEY: KEY,
      }).maxMode,
    ).toBe('active');
    expect(loadLearningEngine({ ...PRODUCTION, QAPAQ_LEARNING_MAX_MODE: 'shadow' }).maxMode).toBe(
      'shadow',
    );
  });
});

describe('fase 3 · identificador y emisión de la clave', () => {
  it('lee el identificador y la fecha; rechaza formatos inválidos', () => {
    const config = loadLearningEngine({
      ...BASE,
      QAPAQ_LEARNING_SAMPLING_KEY: KEY,
      QAPAQ_LEARNING_SAMPLING_KEY_ID: 'kid-2026-11',
      QAPAQ_LEARNING_SAMPLING_KEY_ISSUED_AT: '2026-11-01',
    });
    expect(config.samplingKeyId).toBe('kid-2026-11');
    expect(config.samplingKeyIssuedAt?.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(() =>
      loadLearningEngine({ ...BASE, QAPAQ_LEARNING_SAMPLING_KEY_ID: 'con espacio' }),
    ).toThrow(ConfigurationError);
    expect(() =>
      loadLearningEngine({ ...BASE, QAPAQ_LEARNING_SAMPLING_KEY_ISSUED_AT: 'ayer' }),
    ).toThrow(ConfigurationError);
  });
});
