import { Controller, Get, Header, HttpCode, Injectable, Param, ParseIntPipe, ParseUUIDPipe, Post, StreamableFile } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RequirePermission } from '../../core/access/decorators';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService, type Tx } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { RecordsService } from '../../core/records/records.service';
import { recordEvent } from '../subscriptions/events';
import { documentSnapshot, sameDocument } from './document-snapshot';
import { PrintTemplatesService } from './print-templates';
import type { QuoteSnapshot } from './quote-pdf';

export { documentSnapshot, sameDocument } from './document-snapshot';

type Row = Record<string, unknown>;
type Print = { merge: Record<string, string>; template: QuoteSnapshot['template']; logo: Awaited<ReturnType<PrintTemplatesService['logo']>> };

/**
 * Quote versions: a frozen copy of the quote (header, lines, totals) with its PDF, numbered 1, 2, 3… per quote.
 * Saving a version puts an entry on the quote's timeline. Old versions never change, whatever happens to the
 * quote, its customer or the subscription it prices.
 */
@Injectable()
export class QuoteVersionsService {
  constructor(private readonly db: DatabaseService, private readonly records: RecordsService, private readonly templates: PrintTemplatesService) {}

  async create(quoteId: string, templateId?: string | null): Promise<{ id: string; revision: number; createdAt: Date; size: number }> {
    const quote = await this.records.get('QUOTE', quoteId);
    const print = await this.print(quote, templateId);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.tx((tx) => this.save(tx, quote, print));
      } catch (e) {
        // Two saves at once: the second takes the next number.
        if (attempt < 2 && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
        throw e;
      }
    }
  }

  /** The merge values, template and logo a version prints with: read before the version's transaction. */
  private async print(quote: Row, templateId?: string | null): Promise<Print> {
    const [merge, template, logo] = await Promise.all([this.templates.mergeValues('QUOTE', quote), this.templates.resolve('QUOTE', templateId), this.templates.logo()]);
    return { merge, template, logo };
  }

  private async save(tx: Tx, quote: Row, print: Print, prebuilt?: QuoteSnapshot) {
    const id = quote.id as string;
    const last = await tx.quoteVersion.aggregate({ where: { quoteId: id }, _max: { revision: true } });
    const revision = (last._max.revision ?? 0) + 1;
    const snapshot = prebuilt ? { ...prebuilt, revision } : { ...(await documentSnapshot(tx, quote, revision)), merge: print.merge, template: print.template };
    snapshot.merge = { ...snapshot.merge, Version: String(revision) };
    const pdf = await this.templates.render('QUOTE', snapshot, print.logo);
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

  /**
   * The version to send: the latest one when the quote has not changed since (same header, lines and totals),
   * otherwise a new version saved now. So the customer always gets a PDF the quote's history can show again.
   */
  async current(quoteId: string, templateId?: string | null): Promise<{ revision: number; pdf: Buffer; filename: string; created: boolean }> {
    const quote = await this.records.get('QUOTE', quoteId);
    const name = String(quote.number ?? 'quote').replace(/[^\w.-]+/g, '-');
    const print = await this.print(quote, templateId);
    const out = await this.db.tx(async (tx) => {
      const latest = await tx.quoteVersion.findFirst({ where: { quoteId }, orderBy: { revision: 'desc' } });
      const fresh: QuoteSnapshot = { ...(await documentSnapshot(tx, quote, latest?.revision ?? 0)), merge: print.merge, template: print.template };
      if (latest && sameDocument(latest.snapshot as unknown as QuoteSnapshot, fresh)) {
        return { revision: latest.revision, pdf: Buffer.from(latest.pdf), created: false };
      }
      const row = await this.save(tx, quote, print, fresh);
      const saved = await tx.quoteVersion.findUniqueOrThrow({ where: { id: row.id }, select: { pdf: true } });
      return { revision: row.revision, pdf: Buffer.from(saved.pdf), created: true };
    });
    return { ...out, filename: `${name}-v${out.revision}.pdf` };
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

