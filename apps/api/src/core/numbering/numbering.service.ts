import { Injectable } from '@nestjs/common';
import type { DocumentType } from '@prisma/client';
import { financialYearOf, renderDocumentNumber, validateSeriesFormat } from '@crm/gst';
import { RequestContext } from '../context/request-context';
import { DatabaseService, type Tx } from '../database/database.service';
import { AppError } from '../errors/app-error';

/** Defaults fit 16 characters with a 2-letter entity code: INVMH/2627/00001. */
export const DEFAULT_SERIES_FORMATS: Record<DocumentType, string> = {
  INVOICE: 'INV{ENTITY}/{FYC}/{SEQ:5}',
  CREDIT_NOTE: 'CN{ENTITY}/{FYC}/{SEQ:5}',
  DEBIT_NOTE: 'DN{ENTITY}/{FYC}/{SEQ:5}',
  RECEIPT: 'RCT{ENTITY}/{FYC}/{SEQ:5}',
  QUOTE: 'QT{ENTITY}/{FYC}/{SEQ:5}',
  SALES_ORDER: 'SO{ENTITY}/{FYC}/{SEQ:5}',
  PURCHASE_ORDER: 'PO{ENTITY}/{FYC}/{SEQ:5}',
  GOODS_RECEIPT: 'GR{ENTITY}/{FYC}/{SEQ:5}',
  DELIVERY_CHALLAN: 'DC{ENTITY}/{FYC}/{SEQ:5}',
  PROFORMA_INVOICE: 'PI{ENTITY}/{FYC}/{SEQ:5}',
};

export interface Allocation {
  number: string;
  seq: number;
  seriesId: string;
  fyStartYear: number;
}

/**
 * Gapless document numbers: one series per entity × document type × financial year.
 *
 * allocate() must run inside the caller's issue transaction. It locks the series row (SELECT … FOR UPDATE),
 * takes nextSeq, records the number and bumps the counter. Concurrent issues queue on the lock; if the issue
 * rolls back, so does the counter, so a number is never skipped or reused.
 */
@Injectable()
export class NumberingService {
  constructor(private readonly db: DatabaseService) {}

  async allocate(input: { entityId: string; docType: DocumentType; documentDate: string; recordId: string }): Promise<Allocation> {
    const tenantId = RequestContext.tenantId();
    if (!tenantId) throw new Error('No tenant in context');
    return this.db.tx(async (tx) => {
      const fy = financialYearOf(input.documentDate);
      const series = await this.lockSeries(tx, tenantId, input.entityId, input.docType, fy.startYear);
      const number = renderDocumentNumber(series.format, { entityCode: series.entityCode, fy, seq: series.nextSeq });
      await tx.documentNumber.create({
        data: {
          tenantId, seriesId: series.id, entityId: input.entityId, docType: input.docType,
          seq: series.nextSeq, number, recordId: input.recordId,
        },
      });
      await tx.$executeRaw`UPDATE "DocumentSeries" SET "nextSeq" = "nextSeq" + 1, "updatedAt" = now() WHERE id = ${series.id}::uuid`;
      return { number, seq: series.nextSeq, seriesId: series.id, fyStartYear: fy.startYear };
    });
  }

  private async lockSeries(tx: Tx, tenantId: string, entityId: string, docType: DocumentType, fyStartYear: number) {
    type Row = { id: string; nextSeq: number; format: string; entityCode: string };
    const select = () => tx.$queryRaw<Row[]>`
      SELECT s.id, s."nextSeq", s.format, e.code AS "entityCode"
      FROM "DocumentSeries" s JOIN "IssuingEntity" e ON e.id = s."entityId"
      WHERE s."entityId" = ${entityId}::uuid AND s."docType" = ${docType}::"DocumentType" AND s."fyStartYear" = ${fyStartYear}
      FOR UPDATE OF s`;
    let rows = await select();
    if (!rows.length) {
      // First document of the year: create the series (the unique key makes concurrent creators converge).
      const entity = await tx.issuingEntity.findUnique({ where: { id: entityId } });
      if (!entity) throw AppError.notFound('Issuing entity not found');
      const previous = await tx.documentSeries.findFirst({ where: { entityId, docType }, orderBy: { fyStartYear: 'desc' } });
      const format = previous?.format ?? DEFAULT_SERIES_FORMATS[docType];
      await tx.$executeRaw`
        INSERT INTO "DocumentSeries" (id, "tenantId", "entityId", "docType", "fyStartYear", format, "nextSeq", "updatedAt")
        VALUES (gen_random_uuid(), ${tenantId}::uuid, ${entityId}::uuid, ${docType}::"DocumentType", ${fyStartYear}, ${format}, 1, now())
        ON CONFLICT ("entityId", "docType", "fyStartYear") DO NOTHING`;
      rows = await select();
    }
    return rows[0]!;
  }

  /** Validate a series format for an entity before saving it. */
  static checkFormat(format: string, entityCode: string): void {
    const r = validateSeriesFormat(format, entityCode);
    if (!r.valid) throw AppError.unprocessable('INVALID_SERIES_FORMAT', r.errors.join('; '), { errors: r.errors });
  }
}
