import { z } from 'zod';
import type { FieldDef } from '../records/fields';
import { WEB_ADDRESS_MESSAGE } from '../records/web-address';

/**
 * Plain-language messages for form fields, so each error under a field says what to enter.
 * Messages written by a schema (refine, regex, min with a message) are kept as they are.
 */
export function fieldErrorMap(fields: readonly Pick<FieldDef, 'name' | 'label' | 'type'>[] = []): z.ZodErrorMap {
  const byName = new Map(fields.map((f) => [f.name, f]));
  return (issue, ctx) => {
    const f = byName.get(String(issue.path[0] ?? ''));
    const top = issue.path.length === 1 ? f : undefined;
    const required = top ? `${top.label} is required` : 'This field is required';
    switch (issue.code) {
      case z.ZodIssueCode.invalid_type:
        if (issue.received === 'undefined' || issue.received === 'null') return { message: required };
        if (issue.expected === 'number' || issue.expected === 'integer') return { message: 'Enter a number' };
        if (issue.expected === 'boolean') return { message: 'Choose yes or no' };
        if (issue.expected === 'string') return { message: 'Enter text' };
        return { message: ctx.defaultError };
      case z.ZodIssueCode.too_small:
        if (issue.type === 'string') return { message: Number(issue.minimum) <= 1 ? required : `Enter at least ${issue.minimum} characters` };
        if (issue.type === 'number') return { message: `Must be at least ${issue.minimum}` };
        if (issue.type === 'array') return { message: Number(issue.minimum) <= 1 ? required : `Add at least ${issue.minimum}` };
        return { message: ctx.defaultError };
      case z.ZodIssueCode.too_big:
        if (issue.type === 'string') return { message: `At most ${issue.maximum} characters` };
        if (issue.type === 'number') return { message: `Must be at most ${issue.maximum}` };
        return { message: ctx.defaultError };
      case z.ZodIssueCode.invalid_string:
        if (issue.validation === 'email') return { message: 'Enter an email address like name@company.com' };
        if (issue.validation === 'url') return { message: WEB_ADDRESS_MESSAGE };
        if (issue.validation === 'uuid') return { message: top ? `Choose a ${top.label.toLowerCase()} from the list` : 'Choose a value from the list' };
        if (issue.validation === 'datetime') return { message: 'Enter a date and time' };
        return { message: ctx.defaultError };
      case z.ZodIssueCode.invalid_enum_value:
        return { message: `Choose one of: ${issue.options.join(', ')}` };
      case z.ZodIssueCode.unrecognized_keys:
        return { message: `Not a field of this record: ${issue.keys.join(', ')}` };
      default:
        return { message: ctx.defaultError };
    }
  };
}
