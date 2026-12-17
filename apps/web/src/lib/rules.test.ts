import { describe, expect, it } from 'vitest';
import { evaluateRules, ruleMatches } from './rules';
import type { FieldRule } from './types';

const rule = (over: Partial<FieldRule>): FieldRule => ({
  id: 'r', name: 'r', conditionField: 'leadStatus', operator: 'IN', values: [], requiredFields: [], showFields: [], hideFields: [], askInPopup: true, ...over,
});

describe('ruleMatches', () => {
  it('handles each operator', () => {
    expect(ruleMatches({ operator: 'IN', values: ['Lost Lead'] }, 'Lost Lead')).toBe(true);
    expect(ruleMatches({ operator: 'IN', values: ['Lost Lead'] }, 'Contacted')).toBe(false);
    expect(ruleMatches({ operator: 'NOT_IN', values: ['Lost Lead'] }, null)).toBe(true);
    expect(ruleMatches({ operator: 'EMPTY', values: [] }, '')).toBe(true);
    expect(ruleMatches({ operator: 'NOT_EMPTY', values: [] }, [])).toBe(false);
    expect(ruleMatches({ operator: 'IN', values: ['true'] }, true)).toBe(true);
    expect(ruleMatches({ operator: 'IN', values: ['B'] }, ['A', 'B'])).toBe(true);
  });
});

describe('evaluateRules', () => {
  const meta = {
    fieldRules: [
      rule({ values: ['Lost Lead'], requiredFields: ['customFields.lost_reason'], showFields: ['customFields.competitor'], hideFields: ['rating'] }),
    ],
  };

  it('makes the reason mandatory and reports it missing only when the lead is lost', () => {
    const open = evaluateRules(meta, { leadStatus: 'Contacted' }, {});
    expect(open.required.size).toBe(0);
    expect(open.missing()).toEqual([]);

    const lost = evaluateRules(meta, { leadStatus: 'Lost Lead' }, {});
    expect([...lost.required]).toEqual(['customFields.lost_reason']);
    expect(lost.missing()).toEqual(['customFields.lost_reason']);
    expect(evaluateRules(meta, { leadStatus: 'Lost Lead' }, { lost_reason: 'Price' }).missing()).toEqual([]);
  });

  it('shows gated fields and hides fields only while the rule matches', () => {
    const open = evaluateRules(meta, { leadStatus: 'Contacted' }, {});
    expect(open.isVisible('customFields.competitor')).toBe(false);
    expect(open.isVisible('rating')).toBe(true);
    expect(open.isVisible('customFields.lost_reason')).toBe(true);

    const lost = evaluateRules(meta, { leadStatus: 'Lost Lead' }, {});
    expect(lost.isVisible('customFields.competitor')).toBe(true);
    expect(lost.isVisible('rating')).toBe(false);
  });

  it('works without rules', () => {
    const none = evaluateRules({}, {}, {});
    expect(none.isVisible('anything')).toBe(true);
    expect(none.missing()).toEqual([]);
  });
});
