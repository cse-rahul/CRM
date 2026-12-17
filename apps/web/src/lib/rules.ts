import type { FieldRule, ModuleMeta } from './types';

const empty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const text = (v: unknown) => String(v);

/** A field's value by rule name: a standard field, or customFields.<apiName>. */
export function ruleValue(name: string, values: Record<string, unknown>, custom: Record<string, unknown>): unknown {
  return name.startsWith('customFields.') ? custom[name.slice('customFields.'.length)] : values[name];
}

/** Same test as the server: multi-picklists match when any value does. */
export function ruleMatches(rule: Pick<FieldRule, 'operator' | 'values'>, value: unknown): boolean {
  if (rule.operator === 'EMPTY') return empty(value);
  if (rule.operator === 'NOT_EMPTY') return !empty(value);
  const have = Array.isArray(value) ? value.map(text) : empty(value) ? [] : [text(value)];
  const hit = have.some((v) => rule.values.includes(v));
  return rule.operator === 'IN' ? hit : !hit;
}

export interface RuleState {
  matching: FieldRule[];
  required: Set<string>;
  isVisible: (name: string) => boolean;
  /** Mandatory fields of matching rules that are still empty. */
  missing: (rules?: FieldRule[]) => string[];
}

/**
 * Apply a module's field rules to the form's values. A field listed under "show" in any rule stays hidden until
 * a matching rule shows it; a matching "hide" hides it; a mandatory field is always shown.
 */
export function evaluateRules(meta: Pick<ModuleMeta, 'fieldRules'>, values: Record<string, unknown>, custom: Record<string, unknown>): RuleState {
  const rules = meta.fieldRules ?? [];
  const matching = rules.filter((r) => ruleMatches(r, ruleValue(r.conditionField, values, custom)));
  const required = new Set(matching.flatMap((r) => r.requiredFields));
  const shownByRule = new Set(matching.flatMap((r) => r.showFields));
  const hidden = new Set(matching.flatMap((r) => r.hideFields));
  const gated = new Set(rules.flatMap((r) => r.showFields));
  return {
    matching, required,
    isVisible: (name) => required.has(name) || (!hidden.has(name) && (!gated.has(name) || shownByRule.has(name))),
    missing: (subset = matching) => [...new Set(subset.flatMap((r) => r.requiredFields))].filter((f) => empty(ruleValue(f, values, custom))),
  };
}
