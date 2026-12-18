import { computeLineTax, determineTax, totalDocument, type TaxMode } from '@crm/gst';
import { Decimal, percentOf, round } from '@crm/money';
import { Plus, Trash2 } from 'lucide-react';
import { LookupInput } from '@/components/records/LookupInput';
import { Badge, Button, Input, Select } from '@/components/ui';
import { inr, formatCalendarDate } from '@/lib/format';
import type { DocLine } from '@/lib/types';

export const emptyLine = (): DocLine => ({
  description: '', hsnSac: '', isService: true, quantity: '1', unit: '', unitPrice: '', discountPercent: '0', taxRate: '18', productId: null,
});

type Term = 'Monthly' | 'Annual';
type LineProduct = NonNullable<DocLine['product']>;
const termPrice = (p: LineProduct | null | undefined, term: Term) => (term === 'Monthly' ? p?.monthlyPrice : p?.annualPrice) ?? null;
const money2 = (v: unknown) => (v == null || v === '' ? null : Number(v).toFixed(2));

/** Recurring products (software, AMC): the terms that have a price. Old lines without prices offer both. */
function termsFor(p: LineProduct | null | undefined): Term[] {
  const t = (['Monthly', 'Annual'] as const).filter((x) => termPrice(p, x) != null);
  return t.length ? [...t] : ['Monthly', 'Annual'];
}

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
  lines, onChange, tax, disabled, error, period,
}: {
  lines: DocLine[];
  /** The document's subscription period (licences and AMC): every new recurring line runs over it. */
  period?: { start: string | null; end: string | null } | null;
  onChange: (lines: DocLine[]) => void;
  tax: TaxInputs;
  disabled?: boolean;
  error?: string;
}) {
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
                    target="PRODUCT" path="products" value={l.productId ?? null} text={l.product?.name} disabled={disabled} placeholder="Find product"
                    onChange={(id, o) => {
                      const p = o?.row;
                      const product: LineProduct | null = id && o ? {
                        id, name: o.text, category: p?.category as string | undefined, billingType: p?.billingType as string | undefined,
                        monthlyPrice: money2(p?.monthlyPrice), annualPrice: money2(p?.annualPrice),
                      } : null;
                      const recurring = product?.billingType === 'Recurring';
                      const term: Term | null = recurring ? (p?.billingFrequency === 'Monthly' ? 'Monthly' : 'Annual') : null;
                      set(i, {
                        productId: id, product, billingTerm: term, serviceEnd: null, termEnd: null,
                        ...(p ? {
                          description: l.description || String(p.description ?? p.name ?? ''),
                          hsnSac: (p.hsnSac as string | null) ?? l.hsnSac,
                          unitPrice: (term && termPrice(product, term)) || money2(p.unitPrice) || l.unitPrice,
                          taxRate: String(Number(p.taxRate ?? l.taxRate)), unit: (p.unit as string | null) ?? l.unit, isService: p.productType !== 'GOODS',
                        } : {}),
                      });
                    }}
                  />
                </td>
                <td className="px-2 py-1.5">
                  <Input aria-label={`Line ${i + 1} description`} disabled={disabled} value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                    {l.product?.category && <Badge tone={l.product.category === 'Hardware' ? 'slate' : 'sky'}>{l.product.category}</Badge>}
                    {l.billingTerm ? (
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                        Billing term
                        <Select aria-label={`Line ${i + 1} billing term`} disabled={disabled || !!l.parentLineId} className="h-7 w-28 py-0 text-xs" value={l.billingTerm}
                          onChange={(e) => {
                            const term = e.target.value as Term;
                            set(i, { billingTerm: term, unitPrice: termPrice(l.product, term) ?? l.unitPrice, serviceEnd: null, termEnd: null });
                          }}>
                          {termsFor(l.product).map((t) => <option key={t} value={t}>{t}</option>)}
                        </Select>
                      </label>
                    ) : (
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                        <input type="checkbox" className="accent-brand-600" disabled={disabled} checked={!l.isService} onChange={(e) => set(i, { isService: !e.target.checked })} /> Goods
                      </label>
                    )}
                    {l.parentLineId && <span className="text-xs text-slate-500">Add-on, billed pro rata</span>}
                    {l.snapshot?.remainingDays && l.snapshot.cycleDays && (
                      <span className="text-xs text-slate-500">{inr(l.snapshot.listPrice)} × {l.snapshot.remainingDays}/{l.snapshot.cycleDays} days, until {formatCalendarDate(l.snapshot.endDate)}</span>
                    )}
                    {l.billingTerm && !l.parentLineId && !l.snapshot && period?.end && (
                      <span className="text-xs text-slate-500">{period.start ? `${formatCalendarDate(period.start)} to ` : 'Until '}{formatCalendarDate(period.end)}</span>
                    )}
                  </div>
                </td>
                <td className="px-2 py-1.5"><Input aria-label={`Line ${i + 1} HSN or SAC`} disabled={disabled} inputMode="numeric" maxLength={8} value={l.hsnSac ?? ''} onChange={(e) => set(i, { hsnSac: e.target.value.replace(/\D/g, '') })} /></td>
                <td className="px-2 py-1.5"><Input aria-label={`Line ${i + 1} quantity`} disabled={disabled} className="text-right" inputMode="decimal" value={l.quantity} onChange={(e) => set(i, { quantity: dec(e.target.value) })} /></td>
                <td className="px-2 py-1.5">
                  <Input aria-label={`Line ${i + 1} price`} disabled={disabled || l.subscriptionAction === 'ADD_SEATS' || l.snapshot?.kind === 'CO_TERM'} className="text-right" inputMode="decimal" value={l.unitPrice} onChange={(e) => set(i, { unitPrice: dec(e.target.value) })} />
                  {l.billingTerm && <p className="mt-1 text-right text-[11px] text-slate-500">per {l.billingTerm === 'Monthly' ? 'month' : 'year'}</p>}
                </td>
                <td className="px-2 py-1.5"><Input aria-label={`Line ${i + 1} discount`} disabled={disabled} className="text-right" inputMode="decimal" value={l.discountPercent} onChange={(e) => set(i, { discountPercent: dec(e.target.value) })} /></td>
                <td className="px-2 py-1.5"><Input aria-label={`Line ${i + 1} GST rate`} disabled={disabled} className="text-right" inputMode="decimal" value={l.taxRate} onChange={(e) => set(i, { taxRate: dec(e.target.value) })} /></td>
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
        {!disabled ? <Button variant="outline" size="sm" onClick={() => onChange([...lines, emptyLine()])}><Plus className="size-4" /> Add line</Button> : <span />}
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
