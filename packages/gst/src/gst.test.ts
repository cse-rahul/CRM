import { describe, expect, it } from 'vitest';
import {
  validateGstin, gstinCheckDigit, isValidStateCode, GST_STATES,
  validateHsnSac, determineTax, computeLineTax, totalDocument, gstr1Section,
  financialYearOf, financialYear, renderDocumentNumber, validateSeriesFormat, DEFAULT_INVOICE_FORMAT,
  type TaxContext,
} from './index.js';

// Published GSTINs (Reliance Industries; the GSTN sample) — both checksum-valid.
const MH_GSTIN = '27AAACR5055K1Z7';
const MH_GSTIN_2 = '27AAPFU0939F1ZV';
const withCheck = (first14: string) => first14 + gstinCheckDigit(first14);
const KA_GSTIN = withCheck('29AAACR5055K1Z');

describe('validateGstin', () => {
  it('accepts valid GSTINs and normalises them', () => {
    expect(validateGstin(MH_GSTIN)).toEqual({ valid: true, gstin: MH_GSTIN, stateCode: '27', pan: 'AAACR5055K' });
    expect(validateGstin(' 27aapfu0939f1zv ')).toMatchObject({ valid: true, gstin: MH_GSTIN_2 });
  });
  it('reports why a GSTIN is invalid', () => {
    expect(validateGstin('')).toEqual({ valid: false, error: 'EMPTY' });
    expect(validateGstin(null)).toEqual({ valid: false, error: 'EMPTY' });
    expect(validateGstin(undefined)).toEqual({ valid: false, error: 'EMPTY' });
    expect(validateGstin('27AAACR5055K1Y7')).toEqual({ valid: false, error: 'FORMAT' });
    expect(validateGstin(withCheck('25AAACR5055K1Z'))).toEqual({ valid: false, error: 'STATE_CODE' });
    expect(validateGstin('27AAACR5055K1Z8')).toEqual({ valid: false, error: 'CHECKSUM' });
  });
  it('knows the state list', () => {
    expect(isValidStateCode('27')).toBe(true);
    expect(isValidStateCode('25')).toBe(false);
    expect(GST_STATES['29']!.name).toBe('Karnataka');
  });
});

describe('validateHsnSac', () => {
  it('accepts HSN for goods and SAC for services', () => {
    expect(validateHsnSac('8471', true)).toEqual({ valid: true, kind: 'HSN', code: '8471' });
    expect(validateHsnSac('84713010', true)).toMatchObject({ valid: true });
    expect(validateHsnSac(' 997331 ', false)).toEqual({ valid: true, kind: 'SAC', code: '997331' });
  });
  it('refuses the wrong shapes', () => {
    expect(validateHsnSac('', true)).toMatchObject({ valid: false });
    expect(validateHsnSac(null, false)).toMatchObject({ valid: false });
    expect(validateHsnSac('84A1', true)).toMatchObject({ valid: false });
    expect(validateHsnSac('997331', true)).toMatchObject({ valid: false });
    expect(validateHsnSac('84713', true)).toMatchObject({ valid: false });
    expect(validateHsnSac('847130', false)).toMatchObject({ valid: false });
    expect(validateHsnSac('99733', false)).toMatchObject({ valid: false });
  });
});

describe('determineTax', () => {
  const base: TaxContext = { entityStateCode: '27', customerKind: 'REGULAR', hasGoods: false, lutActive: false };

  it('B2B same state is intra-state, billing state for services', () => {
    const r = determineTax({ ...base, customerGstin: MH_GSTIN, billingStateCode: '27', shippingStateCode: '29' });
    expect(r).toEqual({ ok: true, supplyType: 'B2B', taxMode: 'INTRA', placeOfSupply: '27', reverseCharge: false, customerGstin: MH_GSTIN });
  });
  it('goods follow the shipping state', () => {
    const r = determineTax({ ...base, hasGoods: true, customerGstin: MH_GSTIN, billingStateCode: '27', shippingStateCode: '29' });
    expect(r).toMatchObject({ ok: true, taxMode: 'INTER', placeOfSupply: '29' });
    const fallback = determineTax({ ...base, hasGoods: true, billingStateCode: '29' });
    expect(fallback).toMatchObject({ ok: true, placeOfSupply: '29' });
  });
  it('falls back to the GSTIN state when no address state is known', () => {
    expect(determineTax({ ...base, customerGstin: KA_GSTIN })).toMatchObject({ ok: true, supplyType: 'B2B', taxMode: 'INTER', placeOfSupply: '29' });
  });
  it('B2C uses the customer address and needs one', () => {
    expect(determineTax({ ...base, billingStateCode: '27' })).toMatchObject({ ok: true, supplyType: 'B2C', taxMode: 'INTRA' });
    expect(determineTax({ ...base, customerGstin: '  ', billingStateCode: '07' })).toMatchObject({ supplyType: 'B2C', taxMode: 'INTER' });
    expect(determineTax({ ...base })).toEqual({ ok: false, error: 'MISSING_PLACE_OF_SUPPLY' });
    expect(determineTax({ ...base, billingStateCode: '99' })).toEqual({ ok: false, error: 'MISSING_PLACE_OF_SUPPLY' });
  });
  it('refuses an invalid customer GSTIN or entity state', () => {
    expect(determineTax({ ...base, customerGstin: '27AAACR5055K1Z8' })).toEqual({ ok: false, error: 'INVALID_CUSTOMER_GSTIN' });
    expect(determineTax({ ...base, entityStateCode: '00' })).toEqual({ ok: false, error: 'INVALID_ENTITY_STATE' });
  });
  it('SEZ is always inter-state, zero-rated under LUT', () => {
    const sez = { ...base, customerKind: 'SEZ' as const, customerGstin: MH_GSTIN, billingStateCode: '27' };
    expect(determineTax(sez)).toMatchObject({ ok: true, supplyType: 'SEZWP', taxMode: 'INTER', placeOfSupply: '27' });
    expect(determineTax({ ...sez, lutActive: true })).toMatchObject({ supplyType: 'SEZWOP', taxMode: 'ZERO_RATED' });
    expect(determineTax({ ...sez, billingStateCode: null })).toMatchObject({ placeOfSupply: '27' });
    expect(determineTax({ ...base, customerKind: 'SEZ' })).toEqual({ ok: false, error: 'SEZ_NEEDS_GSTIN' });
  });
  it('exports go outside India', () => {
    const exp = { ...base, customerKind: 'OVERSEAS' as const, reverseCharge: true };
    expect(determineTax(exp)).toEqual({ ok: true, supplyType: 'EXPWP', taxMode: 'INTER', placeOfSupply: '96', reverseCharge: true, customerGstin: null });
    expect(determineTax({ ...exp, lutActive: true })).toMatchObject({ supplyType: 'EXPWOP', taxMode: 'ZERO_RATED' });
  });
});

describe('computeLineTax', () => {
  it('matches the design pack acceptance example', () => {
    const t = computeLineTax('16438.36', '18', 'INTRA');
    expect(t.cgst.toFixed(2)).toBe('1479.45');
    expect(t.sgst.toFixed(2)).toBe('1479.45');
    expect(t.igst.toFixed(2)).toBe('0.00');
    expect(t.total.toFixed(2)).toBe('19397.26');
  });
  it('charges IGST inter-state, with cess', () => {
    const t = computeLineTax('1000', '28', 'INTER', { cessPercent: '12' });
    expect(t.igst.toFixed(2)).toBe('280.00');
    expect(t.cess.toFixed(2)).toBe('120.00');
    expect(t.total.toFixed(2)).toBe('1400.00');
  });
  it('charges nothing when zero-rated', () => {
    const t = computeLineTax('1000', '18', 'ZERO_RATED', { cessPercent: '1' });
    expect(t.totalTax.toFixed(2)).toBe('0.00');
    expect(t.total.toFixed(2)).toBe('1000.00');
  });
  it('shows but does not collect tax under reverse charge', () => {
    const t = computeLineTax('1000', '18', 'INTER', { reverseCharge: true, rounding: 'HALF_EVEN' });
    expect(t.totalTax.toFixed(2)).toBe('180.00');
    expect(t.collectedTax.toFixed(2)).toBe('0.00');
    expect(t.total.toFixed(2)).toBe('1000.00');
  });
  it('totals a document line by line', () => {
    const doc = totalDocument([computeLineTax('16438.36', '18', 'INTRA'), computeLineTax('100', '18', 'INTRA')]);
    expect(doc.taxable.toFixed(2)).toBe('16538.36');
    expect(doc.cgst.toFixed(2)).toBe('1488.45');
    expect(doc.grandTotal.toFixed(2)).toBe('19515.26');
    expect(doc.igst.toFixed(2)).toBe('0.00');
    expect(doc.cess.toFixed(2)).toBe('0.00');
    expect(doc.totalTax.toFixed(2)).toBe('2976.90');
  });
});

describe('gstr1Section', () => {
  it('routes invoices to GSTR-1 tables', () => {
    expect(gstr1Section('B2B', 'INTRA', '5')).toBe('B2B');
    expect(gstr1Section('SEZWP', 'INTER', '5')).toBe('SEZ');
    expect(gstr1Section('SEZWOP', 'ZERO_RATED', '5')).toBe('SEZ');
    expect(gstr1Section('EXPWP', 'INTER', '5')).toBe('EXP');
    expect(gstr1Section('EXPWOP', 'ZERO_RATED', '5')).toBe('EXP');
    expect(gstr1Section('B2C', 'INTER', '100000.01')).toBe('B2CL');
    expect(gstr1Section('B2C', 'INTER', '100000')).toBe('B2CS');
    expect(gstr1Section('B2C', 'INTRA', '500000')).toBe('B2CS');
    expect(gstr1Section('B2C', 'INTER', '60000', '50000')).toBe('B2CL');
  });
});

describe('financial year', () => {
  it('runs April to March', () => {
    expect(financialYearOf('2026-12-16')).toEqual({ startYear: 2026, label: '2026-27', compact: '2627', startDate: '2026-04-01', endDate: '2027-03-31' });
    expect(financialYearOf('2027-03-31').label).toBe('2026-27');
    expect(financialYearOf('2027-04-01').label).toBe('2027-28');
    expect(financialYear(2099).compact).toBe('9900');
    expect(() => financialYearOf('16/12/2026')).toThrow(RangeError);
  });
});

describe('document numbering', () => {
  const fy = financialYear(2026);
  it('renders the default format', () => {
    expect(renderDocumentNumber(DEFAULT_INVOICE_FORMAT, { entityCode: 'MH', fy, seq: 1 })).toBe('INVMH/2627/00001');
    expect(renderDocumentNumber('{YYYY}{FY}{SEQ:4}', { entityCode: 'MH', fy, seq: 7 })).toBe('20262026-270007');
  });
  it('accepts the default format at 16 characters', () => {
    expect(validateSeriesFormat(DEFAULT_INVOICE_FORMAT, 'MH')).toEqual({ valid: true, capacity: 99999, sample: 'INVMH/2627/00001' });
  });
  it('refuses formats GST does not allow', () => {
    const long = validateSeriesFormat('INV/{ENTITY}/{FY}/{SEQ:4}', 'MH');
    expect(long.valid).toBe(false);
    expect(validateSeriesFormat('INV{SEQ:3}', 'MH')).toMatchObject({ valid: false });
    expect(validateSeriesFormat('INV_{SEQ:5}', 'MH')).toMatchObject({ valid: false });
    expect(validateSeriesFormat('INV{SEQ:5}{SEQ:5}', 'MH')).toMatchObject({ valid: false });
    expect(validateSeriesFormat('INV', 'MH')).toMatchObject({ valid: false });
    expect(validateSeriesFormat('{FOO}{SEQ:5}', 'MH')).toMatchObject({ valid: false });
  });
});
