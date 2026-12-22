import { PipeTransform } from '@nestjs/common';
import { validateGstin } from '@crm/gst';
import { z, ZodTypeAny } from 'zod';
import { fieldErrorMap } from './error-map';

const PLAIN = fieldErrorMap();

/** @Body(new ZodPipe(schema)): parses and strips unknown keys; errors become 400 VALIDATION_FAILED. */
export class ZodPipe<T extends ZodTypeAny> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T, private readonly errorMap: z.ZodErrorMap = PLAIN) {}
  transform(value: unknown): z.infer<T> {
    return this.schema.parse(value, { errorMap: this.errorMap });
  }
}

/** Amounts travel as decimal strings, never JSON numbers. */
export const zAmount = z
  .string()
  .regex(/^-?\d{1,12}(\.\d{1,2})?$/, 'Use a decimal string with up to 2 decimals, e.g. "16438.36"');

export const zGstin = z
  .string()
  .transform((v, ctx) => {
    const r = validateGstin(v);
    if (!r.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Invalid GSTIN (${r.error})` });
      return z.NEVER;
    }
    return r.gstin;
  });

export const zUuid = z.string().uuid();
