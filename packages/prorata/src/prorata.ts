import { Decimal, round, type RoundingMode } from '@crm/money';
import { addDays, compareDates, days360, daysBetween, wholeMonthsBetween, type LocalDate } from './dates.js';

export type DayCountBasis = 'ACTUAL' | 'FIXED_365' | 'THIRTY_360';
export type ReductionPolicy = 'ANYTIME_WITH_CREDIT' | 'WINDOW_THEN_RENEWAL' | 'RENEWAL_ONLY';

export type ProrataScenario =
  | { kind: 'ADD'; qty: Decimal }
  | { kind: 'REDUCE'; qty: Decimal }
  | { kind: 'PLAN_CHANGE'; oldUnitPrice: Decimal; newUnitPrice: Decimal; oldQty: Decimal; newQty: Decimal }
  /** Move the term end to newEndDate. qty defaults to 1 (unitPrice is then the whole line's price). */
  | { kind: 'CO_TERM'; newEndDate: LocalDate; qty?: Decimal };

export interface ProrataInput {
  /** Per billing period, INR. */
  unitPrice: Decimal;
  /** First day of the current billing period. */
  periodStart: LocalDate;
  /** Last day of the current period (inclusive). The renewal date is the day after. */
  periodEnd: LocalDate;
  /** May be in the future. */
  effectiveDate: LocalDate;
  scenario: ProrataScenario;
  dayCount: DayCountBasis;
  rounding: RoundingMode;
  minimumCharge: Decimal;
  reductionPolicy: ReductionPolicy;
  /** Last day on which a WINDOW_THEN_RENEWAL reduction still earns a credit. */
  cancellationWindowEnds?: LocalDate;
  /** Under ANYTIME_WITH_CREDIT, no credit before this date. */
  commitmentEndDate?: LocalDate;
}

export interface ProrataLine {
  label: string;
  /** 1 = charge, -1 = credit. */
  sign: 1 | -1;
  /** The span this line covers: from the effective date to the last service day. */
  periodStart: LocalDate;
  periodEnd: LocalDate;
  remainingDays: number;
  periodDays: number;
  unitPrice: Decimal;
  qty: Decimal;
  /** remainingDays / periodDays, 10 dp, for display. The amount uses the unrounded ratio. */
  factor: Decimal;
  /** Rounded, signed: negative for credits. */
  amount: Decimal;
}

export type ProrataWarning = 'MINIMUM_CHARGE_APPLIED' | 'NO_CHANGE';

export type ProrataResult =
  | { ok: true; lines: ProrataLine[]; net: Decimal; warnings: ProrataWarning[] }
  | { ok: false; reason: 'CREDIT_NOT_ALLOWED' | 'EFFECTIVE_AFTER_PERIOD' | 'INVALID_PERIOD' };

interface Basis {
  periodDays: Decimal;
  /** Days from `from` (included) to `toExclusive` (excluded) under the basis. */
  count(from: LocalDate, toExclusive: LocalDate): number;
}

function basisFor(input: ProrataInput, renewal: LocalDate): Basis | null {
  const actualDays = daysBetween(input.periodStart, renewal);
  if (input.dayCount === 'ACTUAL') {
    return { periodDays: new Decimal(actualDays), count: daysBetween };
  }
  const months = wholeMonthsBetween(input.periodStart, renewal);
  if (months === null) return null;
  if (input.dayCount === 'FIXED_365') {
    return { periodDays: new Decimal(365).times(months).dividedBy(12), count: daysBetween };
  }
  return { periodDays: new Decimal(30 * months), count: days360 };
}

function creditAllowed(input: ProrataInput): boolean {
  switch (input.reductionPolicy) {
    case 'RENEWAL_ONLY':
      return false;
    case 'WINDOW_THEN_RENEWAL':
      return input.cancellationWindowEnds !== undefined && compareDates(input.effectiveDate, input.cancellationWindowEnds) <= 0;
    case 'ANYTIME_WITH_CREDIT':
      return input.commitmentEndDate === undefined || compareDates(input.effectiveDate, input.commitmentEndDate) >= 0;
  }
}

function assertPositive(value: Decimal, name: string): void {
  if (!value.isFinite() || value.lessThanOrEqualTo(0)) throw new RangeError(`${name} must be greater than zero`);
}

function assertNonNegative(value: Decimal, name: string): void {
  if (!value.isFinite() || value.isNegative()) throw new RangeError(`${name} must not be negative`);
}

/**
 * The pro-rata engine. Pure: no clock, no database, no floats.
 *
 * amount = round2(P × Q × d_remaining / d_period), where d_remaining runs from the effective date (included)
 * to the renewal date (excluded). Charges below the minimum charge are raised to it; credits never are.
 */
export function calculateProrata(input: ProrataInput): ProrataResult {
  assertNonNegative(input.unitPrice, 'unitPrice');
  assertNonNegative(input.minimumCharge, 'minimumCharge');
  if (compareDates(input.periodEnd, input.periodStart) < 0) return { ok: false, reason: 'INVALID_PERIOD' };
  if (compareDates(input.effectiveDate, input.periodStart) < 0) return { ok: false, reason: 'INVALID_PERIOD' };
  if (compareDates(input.effectiveDate, input.periodEnd) > 0) return { ok: false, reason: 'EFFECTIVE_AFTER_PERIOD' };

  const renewal = addDays(input.periodEnd, 1);
  const basis = basisFor(input, renewal);
  if (!basis) return { ok: false, reason: 'INVALID_PERIOD' };

  const warnings = new Set<ProrataWarning>();

  const line = (label: string, sign: 1 | -1, unitPrice: Decimal, qty: Decimal, from: LocalDate, toExclusive: LocalDate, cap: boolean): ProrataLine => {
    const remainingDays = basis.count(from, toExclusive);
    let ratio = new Decimal(remainingDays).dividedBy(basis.periodDays);
    if (cap && ratio.greaterThan(1)) ratio = new Decimal(1);
    let amount = round(unitPrice.times(qty).times(ratio), 2, input.rounding);
    if (sign === 1 && amount.greaterThan(0) && amount.lessThan(input.minimumCharge)) {
      amount = round(input.minimumCharge, 2, input.rounding);
      warnings.add('MINIMUM_CHARGE_APPLIED');
    }
    return {
      label,
      sign,
      periodStart: from,
      periodEnd: addDays(toExclusive, -1),
      remainingDays,
      periodDays: basis.periodDays.toNumber(),
      unitPrice,
      qty,
      factor: ratio.toDecimalPlaces(10),
      amount: sign === 1 ? amount : amount.negated(),
    };
  };

  const lines: ProrataLine[] = [];
  const s = input.scenario;
  const from = input.effectiveDate;

  switch (s.kind) {
    case 'ADD':
      assertPositive(s.qty, 'qty');
      lines.push(line(`Add ${s.qty.toString()}`, 1, input.unitPrice, s.qty, from, renewal, true));
      break;
    case 'REDUCE':
      assertPositive(s.qty, 'qty');
      if (!creditAllowed(input)) return { ok: false, reason: 'CREDIT_NOT_ALLOWED' };
      lines.push(line(`Reduce ${s.qty.toString()}`, -1, input.unitPrice, s.qty, from, renewal, true));
      break;
    case 'PLAN_CHANGE': {
      assertNonNegative(s.oldUnitPrice, 'oldUnitPrice');
      assertNonNegative(s.newUnitPrice, 'newUnitPrice');
      assertPositive(s.oldQty, 'oldQty');
      assertPositive(s.newQty, 'newQty');
      const credit = line(`Credit: old plan ${s.oldQty.toString()}`, -1, s.oldUnitPrice, s.oldQty, from, renewal, true);
      const charge = line(`Charge: new plan ${s.newQty.toString()}`, 1, s.newUnitPrice, s.newQty, from, renewal, true);
      if (credit.amount.plus(charge.amount).isNegative() && !creditAllowed(input)) {
        return { ok: false, reason: 'CREDIT_NOT_ALLOWED' };
      }
      lines.push(credit, charge);
      break;
    }
    case 'CO_TERM': {
      const qty = s.qty ?? new Decimal(1);
      assertPositive(qty, 'qty');
      const newRenewal = addDays(s.newEndDate, 1);
      const shift = compareDates(newRenewal, renewal);
      if (shift > 0) {
        lines.push(line(`Extend term to ${s.newEndDate}`, 1, input.unitPrice, qty, renewal, newRenewal, false));
      } else if (shift < 0) {
        if (compareDates(s.newEndDate, input.effectiveDate) < 0) return { ok: false, reason: 'INVALID_PERIOD' };
        if (!creditAllowed(input)) return { ok: false, reason: 'CREDIT_NOT_ALLOWED' };
        lines.push(line(`Shorten term to ${s.newEndDate}`, -1, input.unitPrice, qty, newRenewal, renewal, true));
      } else {
        warnings.add('NO_CHANGE');
      }
      break;
    }
  }

  const net = lines.reduce((acc, l) => acc.plus(l.amount), new Decimal(0));
  return { ok: true, lines, net, warnings: [...warnings] };
}
