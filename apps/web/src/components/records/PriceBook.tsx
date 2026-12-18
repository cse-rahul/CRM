import { BookOpen } from 'lucide-react';
import { Badge, Card, CardHeader } from '@/components/ui';
import { periodWord, PRICE_FIELD, termPrice, TERM_MONTHS, TERMS, type PriceBook } from '@/lib/billing';
import { inr } from '@/lib/format';
import type { RecordRow } from '@/lib/types';

/** A recurring product's price book: per user per month on each term, what a line on it is priced at, and a year's worth. */
export function PriceBookPanel({ product }: { product: RecordRow }) {
  const book = product as unknown as PriceBook;
  const sold = TERMS.filter((t) => termPrice(book, t) != null);
  if (!sold.length) return null;
  return (
    <Card>
      <CardHeader title="Price book" icon={<BookOpen />} description="Price per user. A quote or order line takes the price for its billing term." />
      <div className="overflow-x-auto px-5 pb-5">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500">
            <tr>
              <th className="py-2 pr-3 font-medium">Billing term</th>
              <th className="py-2 pr-3 text-right font-medium">Per month</th>
              <th className="py-2 pr-3 text-right font-medium">Line price (per billing period)</th>
              <th className="py-2 text-right font-medium">Per year</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 tabular">
            {sold.map((t) => {
              const rate = book[PRICE_FIELD[t]]!;
              return (
                <tr key={t}>
                  <td className="py-2 pr-3 text-slate-900">
                    {t}{product.billingFrequency === t && <Badge tone="brand" className="ml-2">Default</Badge>}
                  </td>
                  <td className="py-2 pr-3 text-right text-slate-900">{inr(rate)}</td>
                  <td className="py-2 pr-3 text-right text-slate-900">
                    {inr(termPrice(book, t)!)} <span className="text-xs text-slate-500">per {periodWord(t)}{TERM_MONTHS[t] > 1 ? ` (${TERM_MONTHS[t]} months)` : ''}</span>
                  </td>
                  <td className="py-2 text-right text-slate-600">{inr((Math.round(Number(rate) * 100) * 12 / 100).toFixed(2))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
