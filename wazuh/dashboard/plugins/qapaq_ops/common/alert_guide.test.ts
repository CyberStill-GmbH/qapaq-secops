import { describe, expect, it } from 'vitest';
import { GUIDED_RULE_IDS, guideForAlertTitle, guideForRule } from './alert_guide';

describe('alert guide', () => {
  it('explains a DLP credential alert from its title, with steps to confirm and act', () => {
    const guide = guideForAlertTitle(
      'QAPAQ DLP: credencial en un archivo del equipo (wazuh 101111)',
    );
    expect(guide?.urgency).toBe('act');
    expect(guide?.headline).toMatch(/credencial/u);
    expect(guide?.isItReal.length).toBeGreaterThan(0);
    expect(guide?.whatToDo.length).toBeGreaterThan(0);
  });

  it('separates DLP agent health notices from actionable findings', () => {
    expect(guideForRule('101112')?.urgency).toBe('act');
    expect(guideForRule('101113')?.urgency).toBe('info');
    expect(guideForRule('101110')?.whatHappened).toMatch(/Ferrispector/u);
  });

  it('returns null when there is no specific guide (no invented explanation)', () => {
    expect(guideForAlertTitle('QAPAQ Sophos: hallazgo (wazuh 101451)')).toBeNull();
    expect(guideForAlertTitle('Sin regla')).toBeNull();
    expect(guideForRule(null)).toBeNull();
  });

  it('every guide is complete and readable', () => {
    for (const id of GUIDED_RULE_IDS) {
      const guide = guideForRule(id)!;
      expect(guide.headline.length, id).toBeGreaterThan(10);
      expect(guide.whatHappened.length, id).toBeGreaterThan(20);
      expect(guide.isItReal.length, id).toBeGreaterThan(0);
      expect(guide.whatToDo.length, id).toBeGreaterThan(0);
    }
  });
});
