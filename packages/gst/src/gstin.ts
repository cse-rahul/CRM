import { isValidStateCode } from './states.js';

const CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Standard GSTIN: state(2) PAN(10) entity(1) 'Z' checksum(1). */
const GSTIN_FORMAT = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export type GstinError = 'EMPTY' | 'FORMAT' | 'STATE_CODE' | 'CHECKSUM';

export type GstinCheck =
  | { valid: true; gstin: string; stateCode: string; pan: string }
  | { valid: false; error: GstinError };

/** Checksum digit for the first 14 characters (mod-36 Luhn variant used by GSTN). */
export function gstinCheckDigit(first14: string): string {
  let total = 0;
  for (let i = 0; i < 14; i++) {
    const value = CHARSET.indexOf(first14[i]!);
    const product = value * (i % 2 === 0 ? 1 : 2);
    total += Math.floor(product / 36) + (product % 36);
  }
  return CHARSET[(36 - (total % 36)) % 36]!;
}

/** Offline validation: normalises case and whitespace, then checks format, state code and checksum. */
export function validateGstin(input: string | null | undefined): GstinCheck {
  const gstin = (input ?? '').replace(/\s+/g, '').toUpperCase();
  if (!gstin) return { valid: false, error: 'EMPTY' };
  if (!GSTIN_FORMAT.test(gstin)) return { valid: false, error: 'FORMAT' };
  const stateCode = gstin.slice(0, 2);
  if (!isValidStateCode(stateCode)) return { valid: false, error: 'STATE_CODE' };
  if (gstinCheckDigit(gstin.slice(0, 14)) !== gstin[14]) return { valid: false, error: 'CHECKSUM' };
  return { valid: true, gstin, stateCode, pan: gstin.slice(2, 12) };
}
