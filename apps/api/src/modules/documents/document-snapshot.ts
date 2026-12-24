import type { Tx } from '../../core/database/database.service';
import type { QuoteSnapshot } from './quote-pdf';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** A quote, invoice or order as printed: header, customer, issuer, lines and totals, frozen. */
export async function documentSnapshot(tx: Tx, quote: Row, revision: number): Promise<QuoteSnapshot> {
  const id = quote.id as string;
  const dateOf = (q: Row) => q.quoteDate ?? q.invoiceDate ?? q.orderDate;
  const untilOf = (q: Row) => q.validUntil ?? q.dueDate ?? null;
  const entity = quote.entityId ? await tx.issuingEntity.findUnique({ where: { id: quote.entityId as string } }) : null;
  const account = quote.account as { id: string; name: string } | null;
  const snapshot: QuoteSnapshot = {
    revision, generatedAt: new Date().toISOString(),
    quote: {
      id, number: str(quote.number), subject: String(quote.subject ?? ''), quoteDate: str(dateOf(quote)), validUntil: str(untilOf(quote)),
      status: str(quote.status), category: str(quote.category), subscriptionStart: str(quote.subscriptionStart), subscriptionEnd: str(quote.subscriptionEnd),
      customerGstin: str(quote.customerGstin), placeOfSupply: str(quote.placeOfSupply), taxMode: str(quote.taxMode),
      billingAddress: (quote.billingAddress as QuoteSnapshot['quote']['billingAddress']) ?? null,
      shippingAddress: (quote.shippingAddress as QuoteSnapshot['quote']['shippingAddress']) ?? null,
      billTo: str(quote.billTo), shipTo: str(quote.shipTo),
      subTotal: String(quote.subTotal ?? '0.00'), discountTotal: String(quote.discountTotal ?? '0.00'), taxableTotal: String(quote.taxableTotal ?? '0.00'),
      cgstTotal: String(quote.cgstTotal ?? '0.00'), sgstTotal: String(quote.sgstTotal ?? '0.00'), igstTotal: String(quote.igstTotal ?? '0.00'),
      grandTotal: String(quote.grandTotal ?? '0.00'), terms: str(quote.terms), notes: str(quote.notes),
    },
    account: account ? { id: account.id, name: account.name } : null,
    endCustomer: (quote.endCustomer as { id: string; name: string } | null) ? { id: (quote.endCustomer as { id: string }).id, name: (quote.endCustomer as { name: string }).name } : null,
    cloudTenant: (quote.cloudTenant as { primaryDomain?: string } | null)?.primaryDomain
      ? { primaryDomain: (quote.cloudTenant as { primaryDomain: string }).primaryDomain, directoryId: str((quote.cloudTenant as { directoryId?: string | null }).directoryId) }
      : null,
    entity: entity ? {
      legalName: entity.legalName, gstin: entity.gstin,
      address: [entity.addressLine1, entity.addressLine2, `${entity.city} ${entity.pincode}`].filter(Boolean).join(', '),
    } : null,
    lines: ((quote.lines as Row[]) ?? []).map((l) => ({
      description: String(l.description), hsnSac: str(l.hsnSac), quantity: String(l.quantity), unit: str(l.unit), unitPrice: String(l.unitPrice),
      discountPercent: String(l.discountPercent ?? '0'), taxRate: String(l.taxRate), taxable: String(l.taxable), total: String(l.total),
      billingTerm: str(l.billingTerm), serviceStart: str(l.serviceStart), termEnd: str(l.termEnd), snapshot: (l.snapshot as Row | null) ?? null,
      coverageType: str(l.coverageType), coverageStart: str(l.coverageStart), coverageEnd: str(l.coverageEnd),
    })),
  };
  return snapshot;
}

/**
 * Same document apart from when it was printed, its version number and its status (sending moves Draft to Sent).
 * The template counts: printing with another one makes a new version.
 */
export function sameDocument(a: QuoteSnapshot, b: QuoteSnapshot): boolean {
  const strip = ({ revision: _r, generatedAt: _g, quote, merge, ...rest }: QuoteSnapshot) => {
    const { Today: _t, Version: _v, 'Document.status': _s, ...kept } = merge ?? {};
    return { ...rest, merge: kept, quote: { ...quote, status: null } };
  };
  return canonical(strip(a)) === canonical(strip(b));
}

/** JSON with object keys sorted: a snapshot read back from jsonb comes with its keys in another order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
