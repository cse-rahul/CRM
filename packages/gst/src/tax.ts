import { Decimal, dec, percentOf, round, sum, type DecimalInput, type RoundingMode } from '@crm/money';
import { validateGstin } from './gstin.js';
import { isValidStateCode, OUTSIDE_INDIA } from './states.js';

export type CustomerKind = 'REGULAR' | 'SEZ' | 'OVERSEAS';

/** GSTR-1 / e-invoice supply type. */
export type SupplyType = 'B2B' | 'B2C' | 'SEZWP' | 'SEZWOP' | 'EXPWP' | 'EXPWOP';

/** How tax is charged on the document. ZERO_RATED: no tax charged (under LUT). */
export type TaxMode = 'INTRA' | 'INTER' | 'ZERO_RATED';

export interface TaxContext {
  /** State code of the issuing entity's GSTIN. */
  entityStateCode: string;
  customerKind: CustomerKind;
  /** Customer GSTIN, if any. Present but invalid is an error, not B2C. */
  customerGstin?: string | null;
  billingStateCode?: string | null;
  shippingStateCode?: string | null;
  /** True when the document has goods lines; place of supply then follows shipping. */
  hasGoods: boolean;
  /** Entity holds a valid LUT for the document date: SEZ / export without payment of tax. */
  lutActive: boolean;
  reverseCharge?: boolean;
}

export type TaxDetermination =
  | {
      ok: true;
      supplyType: SupplyType;
      taxMode: TaxMode;
      placeOfSupply: string;
      reverseCharge: boolean;
      customerGstin: string | null;
    }
  | { ok: false; error: 'INVALID_CUSTOMER_GSTIN' | 'MISSING_PLACE_OF_SUPPLY' | 'INVALID_ENTITY_STATE' | 'SEZ_NEEDS_GSTIN' };

/**
 * Pure tax determination, as set out in the design pack:
 * - GSTIN present and valid → B2B; place of supply = shipping state for goods, billing state for services.
 * - No GSTIN → B2C; same place-of-supply rule on the customer's address.
 * - SEZ → always inter-state; IGST, or zero-rated under LUT.
 * - Overseas → place of supply outside India; IGST, or zero-rated under LUT.
 * - Same state as the entity → CGST + SGST, otherwise IGST.
 */
export function determineTax(ctx: TaxContext): TaxDetermination {
  if (!isValidStateCode(ctx.entityStateCode)) return { ok: false, error: 'INVALID_ENTITY_STATE' };
  const reverseCharge = ctx.reverseCharge ?? false;

  let customerGstin: string | null = null;
  if (ctx.customerGstin && ctx.customerGstin.trim()) {
    const check = validateGstin(ctx.customerGstin);
    if (!check.valid) return { ok: false, error: 'INVALID_CUSTOMER_GSTIN' };
    customerGstin = check.gstin;
  }

  if (ctx.customerKind === 'OVERSEAS') {
    return {
      ok: true,
      supplyType: ctx.lutActive ? 'EXPWOP' : 'EXPWP',
      taxMode: ctx.lutActive ? 'ZERO_RATED' : 'INTER',
      placeOfSupply: OUTSIDE_INDIA,
      reverseCharge,
      customerGstin: null,
    };
  }

  const pos = (ctx.hasGoods ? ctx.shippingStateCode || ctx.billingStateCode : ctx.billingStateCode) ?? null;

  if (ctx.customerKind === 'SEZ') {
    if (!customerGstin) return { ok: false, error: 'SEZ_NEEDS_GSTIN' };
    return {
      ok: true,
      supplyType: ctx.lutActive ? 'SEZWOP' : 'SEZWP',
      taxMode: ctx.lutActive ? 'ZERO_RATED' : 'INTER',
      placeOfSupply: pos && isValidStateCode(pos) ? pos : customerGstin.slice(0, 2),
      reverseCharge,
      customerGstin,
    };
  }

  const placeOfSupply = pos && isValidStateCode(pos) ? pos : customerGstin ? customerGstin.slice(0, 2) : null;
  if (!placeOfSupply) return { ok: false, error: 'MISSING_PLACE_OF_SUPPLY' };

  return {
    ok: true,
    supplyType: customerGstin ? 'B2B' : 'B2C',
    taxMode: placeOfSupply === ctx.entityStateCode ? 'INTRA' : 'INTER',
    placeOfSupply,
    reverseCharge,
    customerGstin,
  };
}

export interface LineTax {
  taxable: Decimal;
  rate: Decimal;
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
  cess: Decimal;
  totalTax: Decimal;
  /** Tax that the customer pays to us. Zero under reverse charge. */
  collectedTax: Decimal;
  total: Decimal;
}

/**
 * Tax on one line. Each component is rounded on its own, as GST requires line-level values:
 * 16438.36 at 18% intra-state → CGST 1479.45 + SGST 1479.45.
 */
export function computeLineTax(
  taxable: DecimalInput,
  ratePercent: DecimalInput,
  mode: TaxMode,
  options: { cessPercent?: DecimalInput; reverseCharge?: boolean; rounding?: RoundingMode } = {},
): LineTax {
  const base = round(taxable, 2, options.rounding);
  const rate = dec(ratePercent);
  const r = (v: Decimal) => round(v, 2, options.rounding);
  const zero = new Decimal(0);
  let cgst = zero;
  let sgst = zero;
  let igst = zero;
  if (mode === 'INTRA') {
    cgst = r(percentOf(base, rate.dividedBy(2)));
    sgst = r(percentOf(base, rate.dividedBy(2)));
  } else if (mode === 'INTER') {
    igst = r(percentOf(base, rate));
  }
  const cess = mode === 'ZERO_RATED' ? zero : r(percentOf(base, options.cessPercent ?? 0));
  const totalTax = sum([cgst, sgst, igst, cess]);
  const collectedTax = options.reverseCharge ? zero : totalTax;
  return { taxable: base, rate, cgst, sgst, igst, cess, totalTax, collectedTax, total: base.plus(collectedTax) };
}

export interface DocumentTaxTotals {
  taxable: Decimal;
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
  cess: Decimal;
  totalTax: Decimal;
  grandTotal: Decimal;
}

export function totalDocument(lines: readonly LineTax[]): DocumentTaxTotals {
  const pick = (k: keyof LineTax) => sum(lines.map((l) => l[k]));
  return {
    taxable: pick('taxable'),
    cgst: pick('cgst'),
    sgst: pick('sgst'),
    igst: pick('igst'),
    cess: pick('cess'),
    totalTax: pick('totalTax'),
    grandTotal: pick('total'),
  };
}

/** Default B2C-large threshold: inter-state B2C invoices above this go to GSTR-1 table B2CL. */
export const DEFAULT_B2CL_LIMIT = '100000';

export type Gstr1Section = 'B2B' | 'B2CL' | 'B2CS' | 'EXP' | 'SEZ';

/** Which GSTR-1 table an invoice belongs to. */
export function gstr1Section(
  supplyType: SupplyType,
  taxMode: TaxMode,
  invoiceValue: DecimalInput,
  b2clLimit: DecimalInput = DEFAULT_B2CL_LIMIT,
): Gstr1Section {
  switch (supplyType) {
    case 'B2B':
      return 'B2B';
    case 'SEZWP':
    case 'SEZWOP':
      return 'SEZ';
    case 'EXPWP':
    case 'EXPWOP':
      return 'EXP';
    case 'B2C':
      return taxMode === 'INTER' && dec(invoiceValue).greaterThan(dec(b2clLimit)) ? 'B2CL' : 'B2CS';
  }
}
