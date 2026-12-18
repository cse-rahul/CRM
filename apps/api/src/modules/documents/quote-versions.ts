import { Controller, Get, Header, HttpCode, Injectable, Param, ParseIntPipe, ParseUUIDPipe, Post, StreamableFile } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RequirePermission } from '../../core/access/decorators';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { RecordsService } from '../../core/records/records.service';
import { recordEvent } from '../subscriptions/events';
import { renderQuotePdf, type QuoteSnapshot } from './quote-pdf';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

/**
 * Quote versions: a frozen copy of the quote (header, lines, totals) with its PDF, numbered 1, 2, 3… per quote.
 * Saving a version puts an entry on the quote's timeline. Old versions never change, whatever happens to the
 * quote, its customer or the subscription it prices.
 */
@Injectable()
export class QuoteVersionsService {
  constructor(private readonly db: DatabaseService, private readonly records: RecordsService) {}

  async create(quoteId: string): Promise<{ id: string; revision: number; createdAt: Date; size: number }> {
    const quote = await this.records.get('QUOTE', quoteId);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.tx((tx) => this.save(tx, quote));
      } catch (e) {
        // Two saves at once: the second takes the next number.
        if (attempt < 2 && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
        throw e;
      }
    }
  }

  private async save(tx: Tx, quote: Row) {
    const id = quote.id as string;
    const last = await tx.quoteVersion.aggregate({ where: { quoteId: id }, _max: { revision: true } });
    const revision = (last._max.revision ?? 0) + 1;
    const entity = quote.entityId ? await tx.issuingEntity.findUnique({ where: { id: quote.entityId as string } }) : null;
    const account = quote.account as { id: string; name: string } | null;
    const snapshot: QuoteSnapshot = {
      revision, generatedAt: new Date().toISOString(),
      quote: {
        id, number: str(quote.number), subject: String(quote.subject ?? ''), quoteDate: str(quote.quoteDate), validUntil: str(quote.validUntil),
        status: str(quote.status), category: str(quote.category), subscriptionStart: str(quote.subscriptionStart), subscriptionEnd: str(quote.subscriptionEnd),
        customerGstin: str(quote.customerGstin), placeOfSupply: str(quote.placeOfSupply), taxMode: str(quote.taxMode),
        billingAddress: (quote.billingAddress as QuoteSnapshot['quote']['billingAddress']) ?? null,
        shippingAddress: (quote.shippingAddress as QuoteSnapshot['quote']['shippingAddress']) ?? null,
        subTotal: String(quote.subTotal ?? '0.00'), discountTotal: String(quote.discountTotal ?? '0.00'), taxableTotal: String(quote.taxableTotal ?? '0.00'),
        cgstTotal: String(quote.cgstTotal ?? '0.00'), sgstTotal: String(quote.sgstTotal ?? '0.00'), igstTotal: String(quote.igstTotal ?? '0.00'),
        grandTotal: String(quote.grandTotal ?? '0.00'), terms: str(quote.terms), notes: str(quote.notes),
      },
      account: account ? { id: account.id, name: account.name } : null,
      entity: entity ? {
        legalName: entity.legalName, gstin: entity.gstin,
        address: [entity.addressLine1, entity.addressLine2, `${entity.city} ${entity.pincode}`].filter(Boolean).join(', '),
      } : null,
      lines: ((quote.lines as Row[]) ?? []).map((l) => ({
        description: String(l.description), hsnSac: str(l.hsnSac), quantity: String(l.quantity), unit: str(l.unit), unitPrice: String(l.unitPrice),
        discountPercent: String(l.discountPercent ?? '0'), taxRate: String(l.taxRate), taxable: String(l.taxable), total: String(l.total),
        billingTerm: str(l.billingTerm), serviceStart: str(l.serviceStart), termEnd: str(l.termEnd), snapshot: (l.snapshot as Row | null) ?? null,
      })),
    };
    const pdf = await renderQuotePdf(snapshot);
    const row = await tx.quoteVersion.create({
      data: {
        tenantId: RequestContext.principal().tenantId, quoteId: id, revision, snapshot: snapshot as unknown as Prisma.InputJsonValue,
        pdf: new Uint8Array(pdf), createdBy: RequestContext.principal().userId,
      },
      select: { id: true, revision: true, createdAt: true },
    });
    await recordEvent(tx, 'QUOTE', id, 'QUOTE_VERSION', { revision, versionId: row.id, grandTotal: snapshot.quote.grandTotal });
    return { ...row, size: pdf.length };
  }

  async list(quoteId: string) {
    await this.records.get('QUOTE', quoteId);
    return this.db.tx((tx) => tx.quoteVersion.findMany({
      where: { quoteId }, orderBy: { revision: 'desc' },
      select: { id: true, revision: true, createdAt: true, createdBy: true, snapshot: true },
    })).then((rows) => rows.map(({ snapshot, ...r }) => {
      const s = snapshot as unknown as QuoteSnapshot;
      return { ...r, grandTotal: s.quote.grandTotal, lineCount: s.lines.length };
    }));
  }

  async pdf(quoteId: string, revision: number): Promise<{ pdf: Buffer; filename: string }> {
    const quote = await this.records.get('QUOTE', quoteId);
    const row = await this.db.tx((tx) => tx.quoteVersion.findUnique({ where: { quoteId_revision: { quoteId, revision } } }));
    if (!row) throw AppError.notFound('Quote version not found');
    const name = String(quote.number ?? 'quote').replace(/[^\w.-]+/g, '-');
    return { pdf: Buffer.from(row.pdf), filename: `${name}-v${revision}.pdf` };
  }
}

@Controller('quotes/:id/versions')
export class QuoteVersionsController {
  constructor(private readonly versions: QuoteVersionsService) {}

  @Get()
  @RequirePermission('QUOTE', 'view')
  list(@Param('id', ParseUUIDPipe) id: string) { return this.versions.list(id); }

  @Post()
  @HttpCode(201)
  @RequirePermission('QUOTE', 'edit')
  create(@Param('id', ParseUUIDPipe) id: string) { return this.versions.create(id); }

  @Get(':revision/pdf')
  @RequirePermission('QUOTE', 'view')
  @Header('Content-Type', 'application/pdf')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Param('revision', ParseIntPipe) revision: number) {
    const { pdf, filename } = await this.versions.pdf(id, revision);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="${filename}"` });
  }
}
