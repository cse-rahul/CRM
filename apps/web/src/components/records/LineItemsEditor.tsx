import { computeLineTax, determineTax, totalDocument, type TaxMode } from '@crm/gst';
import { Decimal, percentOf, round } from '@crm/money';
import { Plus, Trash2 } from 'lucide-react';
import { LookupInput } from '@/components/records/LookupInput';
import { Badge, Button, Input, Select } from '@/components/ui';
import { inr, formatCalendarDate, unitName } from '@/lib/format';
import { isTerm, periodWord, PRICE_FIELD, termPrice, TERMS, termsFor, type Term } from '@/lib/billing';
import type { DocLine } from '@/lib/types';
import { coverageOf, CoverageFields } from './coverage';

export const emptyLine = (): DocLine => ({
  description: '', hsnSac: '', isService: true, quantity: '1', unit: '', unitPrice: '', discountPercent: '0', taxRate: '18', productId: null,
});

type LineProduct = NonNullable<DocLine['product']>;
const money2 = (v: unknown) => (v == null || v === '' ? null : Number(v).toFixed(2));

const num = (s: string | undefined | null) => (s && /^\d+(\.\d+)?$/.test(s) ? s : '0');

export interface TaxInputs {
  entityStateCode?: string;
  customerKind?: string;
  customerGstin?: string | null;
  billingStateCode?: string | null;
  shippingStateCode?: string | null;
  lutActive?: boolean;
}

/** Client-side estimate with the same @crm/gst code the server uses; the saved figures come from the server. */
export function estimate(lines: DocLine[], t: TaxInputs) {
  const det = t.entityStateCode
    ? determineTax({
        entityStateCode: t.entityStateCode,
        customerKind: (t.customerKind as 'REGULAR' | 'SEZ' | 'OVERSEAS') ?? 'REGULAR',
        customerGstin: t.customerGstin ?? null,
        billingStateCode: t.billingStateCode ?? null,
        shippingStateCode: t.shippingStateCode ?? null,
        hasGoods: lines.some((l) => !l.isService),
        lutActive: !!t.lutActive,
      })
    : null;
  const mode: TaxMode = det?.ok ? det.taxMode : 'INTER';
  const taxes = lines.map((l) => {
    const gross = round(new Decimal(num(l.quantity)).times(num(l.unitPrice)), 2);
    const taxable = gross.minus(round(percentOf(gross, num(l.discountPercent)), 2));
    return { gross, tax: computeLineTax(taxable, num(l.taxRate), mode) };
  });
  const totals = totalDocument(taxes.map((x) => x.tax));
  const subTotal = taxes.reduce((a, x) => a.plus(x.gross), new Decimal(0));
  return { determination: det, mode, taxes, totals, subTotal };
}

/** Line items table for quotes, sales orders and invoices: pick a product to fill the line, edit freely. */
export function LineItemsEditor({
  lines, onChange, tax, disabled, error, period, fromOrder, coverage,
}: {
  lines: DocLine[];
  /** The document's subscription period (licences and AMC): every new recurring line runs over it. */
  period?: { start: string | null; end: string | null } | null;
  onChange: (lines: DocLine[]) => void;
  tax: TaxInputs;
  disabled?: boolean;
  /** An invoice of a sales order: its lines are the order's, at the order's prices. Only the quantity changes (part billing), lines can be dropped, none added. */
  fromOrder?: boolean;
  /** Invoice lines: warranty, AMC, subscription or support cover, with dates. */
  coverage?: boolean;
  error?: string;
}) {
  const locked = disabled || fromOrder;
  const est = estimate(lines, tax);
  const set = (i: number, patch: Partial<DocLine>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const dec = (v: string) => v.replace(/[^\d.]/g, '');

  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600">
            <tr>
              <th className="w-8 px-2 py-2 text-left font-medium">#</th>
              <th className="w-56 px-2 py-2 text-left font-medium">Product</th>
              <th className="px-2 py-2 text-left font-medium">Description</th>
              <th className="w-24 px-2 py-2 text-left font-medium">HSN/SAC</th>
              <th className="w-20 px-2 py-2 text-right font-medium">Qty</th>
              <th className="w-28 px-2 py-2 text-right font-medium">Price</th>
              <th className="w-20 px-2 py-2 text-right font-medium">Disc %</th>
              <th className="w-20 px-2 py-2 text-right font-medium">GST %</th>
              <th className="w-32 px-2 py-2 text-right font-medium">Amount</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l, i) => (
              <tr key={l.id ?? `new-${i}`} className="align-top">
                <td className="px-2 py-2 text-slate-500">{i + 1}</td>
                <td className="px-2 py-1.5">
                  <LookupInput
                    target="PRODUCT" path="products" value={l.productId ?? null} text={l.product?.name} disabled={locked} placeholder="Find product"
                    onChange={(id, o) => {
                      const p = o?.row;
                      const product: LineProduct | null = id && o ? {
                        id, name: o.text, category: p?.category as string | undefined, billingType: p?.billingType as string | undefined,
                        warrantyMonths: (p?.warrantyMonths as number | null | undefined) ?? null,
                        licencePublisher: (p?.licencePublisher as string | null | undefined) ?? null,
                        ...Object.fromEntries(TERMS.map((t) => [PRICE_FIELD[t], money2(p?.[PRICE_FIELD[t]])])),
                      } : null;
                      const recurring = product?.billingType === 'Recurring';
                      const term: Term | null = recurring ? (isTerm(p?.billingFrequency) ? p.billingFrequency : 'Annual') : null;
                      set(i, {
                        productId: id, product, billingTerm: term, serviceEnd: null, termEnd: null,
                        ...(p ? {
                          description: l.description || String(p.description ?? p.name ?? ''),
                          hsnSac: (p.hsnSac as string | null) ?? l.hsnSac,
                          unitPrice: (term && termPrice(product, term)) || money2(p.unitPrice) || l.unitPrice,
                          taxRate: String(Number(p.taxRate ?? l.taxRate)), unit: unitName(p.unit as string | null) || null, isService: p.productType !== 'GOODS',
                          ...(coverage && !l.coverageType && p.warrantyMonths ? { coverageType: 'Warranty' } : {}),
                        } : {}),
                      });
                    }}
                  />
                </td>
                <td className="px-2 py-1.5">
                  <Input aria-label={`Line ${i + 1} description`} disabled={locked} value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                    {l.product?.category && <Badge tone={l.product.category === 'Hardware' ? 'slate' : 'sky'}>{l.product.category}</Badge>}
                    {l.billingTerm ? (
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                        Billing term
                        <Select aria-label={`Line ${i + 1} billing term`} disabled={locked || !!l.parentLineId} className="h-7 w-32 py-0 text-xs" value={l.billingTerm}
                          onChange={(e) => {
                            const term = e.target.value as Term;
                            set(i, { billingTerm: term, unitPrice: termPrice(l.product, term) ?? l.unitPrice, serviceEnd: null, termEnd: null });
                          }}>
                          {termsFor(l.product).map((t) => <option key={t} value={t}>{t}</option>)}
                        </Select>
                      </label>
                    ) : (
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                        <input type="checkbox" className="accent-brand-600" disabled={locked} checked={!l.isService} onChange={(e) => set(i, { isService: !e.target.checked })} /> Goods
                      </label>
                    )}
                    {l.parentLineId && <span className="text-xs text-slate-500">Add-on, billed pro rata</span>}
                    {l.snapshot?.remainingDays && l.snapshot.cycleDays && (
                      <span className="text-xs text-slate-500">{l.snapshot.priceSource === 'CONTRACT' ? 'Contract rate ' : ''}{inr(l.snapshot.listPrice)} × {l.snapshot.remainingDays}/{l.snapshot.cycleDays} days, until {formatCalendarDate(l.snapshot.endDate)}</span>
                    )}
                    {l.billingTerm && !l.parentLineId && !l.snapshot && period?.end && (
                      <span className="text-xs text-slate-500">{period.start ? `${formatCalendarDate(period.start)} to ` : 'Until '}{formatCalendarDate(period.end)}</span>
                    )}
                  </div>
                  {coverage && (
                    <div className="mt-1.5">
                      <CoverageFields compact label={`Line ${i + 1}`} disabled={disabled} value={coverageOf(l)} warrantyMonths={l.product?.warrantyMonths ?? null}
                        onChange={(c) => set(i, c)} />
                    </div>
                  )}
                </td>
                <td className="px-2 py-1.5"><Input aria-label={`Line ${i + 1} HSN or SAC`} disabled={locked} inputMode="numeric" maxLength={8} value={l.hsnSac ?? ''} onChange={(e) => set(i, { hsnSac: e.target.value.replace(/\D/g, '') })} /></td>
                <td className="px-2 py-1.5"><Input aria-label={`Line ${i + 1} quantity`} disabled={disabled} className="text-right" inputMode="decimal" value={l.quantity} onChange={(e) => set(i, { quantity: dec(e.target.value) })} /></td>
                <td className="px-2 py-1.5">
                  <Input aria-label={`Line ${i + 1} price`} disabled={locked || l.subscriptionAction === 'ADD_SEATS' || l.snapshot?.kind === 'CO_TERM'} className="text-right" inputMode="decimal" value={l.unitPrice} onChange={(e) => set(i, { unitPrice: dec(e.target.value) })} />
                  {l.billingTerm && <p className="mt-1 text-right text-[11px] text-slate-500">per {periodWord(l.billingTerm)}</p>}
                </td>
                <td className="px-2 py-1.5"><Input aria-label={`Line ${i + 1} discount`} disabled={locked} className="text-right" inputMode="decimal" value={l.discountPercent} onChange={(e) => set(i, { discountPercent: dec(e.target.value) })} /></td>
                <td className="px-2 py-1.5"><Input aria-label={`Line ${i + 1} GST rate`} disabled={locked} className="text-right" inputMode="decimal" value={l.taxRate} onChange={(e) => set(i, { taxRate: dec(e.target.value) })} /></td>
                <td className="px-2 py-2 text-right whitespace-nowrap text-slate-900">{inr(est.taxes[i]!.tax.total.toFixed(2))}</td>
                <td className="px-1 py-1.5">
                  {!disabled && (
                    <Button variant="ghost" size="icon" aria-label={`Remove line ${i + 1}`} onClick={() => onChange(lines.filter((_, j) => j !== i))}>
                      <Trash2 className="size-4 text-slate-400" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        {!locked ? <Button variant="outline" size="sm" onClick={() => onChange([...lines, emptyLine()])}><Plus className="size-4" /> Add line</Button>
          : fromOrder && !disabled ? <p className="text-xs text-slate-500">Lines, prices and tax come from the sales order. Change a quantity to bill part of it.</p> : <span />}
        <dl className="w-72 space-y-1 text-sm">
          <Row label="Sub total" value={est.subTotal.toFixed(2)} />
          <Row label="Discount" value={est.subTotal.minus(est.totals.taxable).toFixed(2)} />
          <Row label="Taxable value" value={est.totals.taxable.toFixed(2)} />
          {est.mode === 'INTRA' ? (
            <><Row label="CGST" value={est.totals.cgst.toFixed(2)} /><Row label="SGST" value={est.totals.sgst.toFixed(2)} /></>
          ) : est.mode === 'INTER' ? <Row label="IGST" value={est.totals.igst.toFixed(2)} /> : <Row label="Tax (zero-rated)" value="0.00" />}
          <div className="flex justify-between border-t border-slate-200 pt-1.5 font-semibold text-slate-900">
            <dt>Grand total</dt><dd>{inr(est.totals.grandTotal.toFixed(2))}</dd>
          </div>
          <p className="text-xs text-slate-500">
            {est.determination?.ok
              ? `Place of supply ${est.determination.placeOfSupply} · ${est.mode === 'INTRA' ? 'CGST + SGST' : est.mode === 'INTER' ? 'IGST' : 'zero-rated'}`
              : 'Choose the issuing GSTIN and account to see the tax split.'} Final figures are worked out on save.
          </p>
        </dl>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between text-slate-600"><dt>{label}</dt><dd>{inr(value)}</dd></div>;
}
