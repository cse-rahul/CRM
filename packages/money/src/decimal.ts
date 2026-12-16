import DecimalJs from 'decimal.js';

/**
 * A Decimal constructor isolated from the global decimal.js config, so no other
 * library can change our precision or rounding. 40 significant digits covers
 * any INR amount with room to spare for intermediate ratios.
 */
export const Decimal = DecimalJs.clone({ precision: 40, rounding: DecimalJs.ROUND_HALF_UP });
export type Decimal = InstanceType<typeof Decimal>;

export type DecimalInput = Decimal | string | number;

export type RoundingMode = 'HALF_UP' | 'HALF_EVEN';

const ROUNDING = {
  HALF_UP: DecimalJs.ROUND_HALF_UP,
  HALF_EVEN: DecimalJs.ROUND_HALF_EVEN,
} as const;

/**
 * Build a Decimal from a string, a Decimal or an integer.
 * Non-integer JavaScript numbers are refused: amounts must never pass through floats.
 */
export function dec(value: DecimalInput): Decimal {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`Refusing non-integer number ${value}: pass amounts as strings`);
    }
    return new Decimal(value);
  }
  if (typeof value === 'string') {
    if (!/^-?\d+(\.\d+)?$/.test(value.trim())) {
      throw new TypeError(`Not a decimal string: "${value}"`);
    }
    return new Decimal(value.trim());
  }
  return new Decimal(value);
}

/** Round to `places` decimals (2 for rupees and paise). Rounds away from zero on .5 with HALF_UP. */
export function round(value: DecimalInput, places = 2, mode: RoundingMode = 'HALF_UP'): Decimal {
  return dec(value).toDecimalPlaces(places, ROUNDING[mode]);
}

/** Rupee amount as the API's decimal string, always 2 decimals: "16438.36". */
export function toAmountString(value: DecimalInput, mode: RoundingMode = 'HALF_UP'): string {
  return round(value, 2, mode).toFixed(2);
}

export function sum(values: readonly DecimalInput[]): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(dec(v)), new Decimal(0));
}

/** Percentage of an amount, unrounded: pct('16438.36', '9') = 1479.4524. */
export function percentOf(amount: DecimalInput, rate: DecimalInput): Decimal {
  return dec(amount).times(dec(rate)).dividedBy(100);
}

export function isZero(value: DecimalInput): boolean {
  return dec(value).isZero();
}
