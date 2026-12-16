import { Injectable } from '@nestjs/common';
import type { DocumentType } from '@prisma/client';
import { validateGstin } from '@crm/gst';
import { RequestContext } from '../../core/context/request-context';
import { DatabaseService } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { DEFAULT_SERIES_FORMATS, NumberingService } from '../../core/numbering/numbering.service';
import type { CreateEntity, UpdateEntity } from './issuing-entities.dto';

/** Issuing entities (legal entity + GSTIN), user grants, and their document series. */
@Injectable()
export class IssuingEntitiesService {
  constructor(private readonly db: DatabaseService) {}

  list() {
    return this.db.tx((tx) => tx.issuingEntity.findMany({ orderBy: { code: 'asc' } }));
  }

  async get(id: string) {
    const row = await this.db.tx((tx) =>
      tx.issuingEntity.findUnique({ where: { id }, include: { users: { select: { userId: true } } } }),
    );
    if (!row) throw AppError.notFound();
    return { ...row, users: undefined, userIds: row.users.map((u) => u.userId) };
  }

  async create(input: CreateEntity) {
    const g = validateGstin(input.gstin);
    if (!g.valid) throw AppError.badRequest('INVALID_GSTIN', `Invalid GSTIN (${g.error})`);
    // Every default series must fit GST's 16-character limit with this entity code.
    for (const format of Object.values(DEFAULT_SERIES_FORMATS)) NumberingService.checkFormat(format, input.code);
    const tenantId = RequestContext.principal().tenantId;
    return this.db.tx((tx) =>
      tx.issuingEntity.create({
        data: { ...input, gstin: g.gstin, stateCode: g.stateCode, pan: g.pan, tenantId },
      }),
    );
  }

  async update(id: string, input: UpdateEntity) {
    await this.get(id);
    return this.db.tx((tx) => tx.issuingEntity.update({ where: { id }, data: input }));
  }

  /** Replace the users allowed to issue documents from this entity. */
  async setUsers(id: string, userIds: string[]) {
    await this.get(id);
    const tenantId = RequestContext.principal().tenantId;
    return this.db.tx(async (tx) => {
      const found = await tx.user.count({ where: { id: { in: userIds } } });
      if (found !== new Set(userIds).size) throw AppError.unprocessable('UNKNOWN_USER', 'One or more users do not exist');
      await tx.userIssuingEntity.deleteMany({ where: { entityId: id, userId: { notIn: userIds } } });
      await tx.userIssuingEntity.createMany({
        data: userIds.map((userId) => ({ userId, entityId: id, tenantId })),
        skipDuplicates: true,
      });
      return { entityId: id, userIds };
    });
  }

  listSeries(entityId?: string) {
    return this.db.tx((tx) =>
      tx.documentSeries.findMany({
        where: entityId ? { entityId } : {},
        orderBy: [{ entityId: 'asc' }, { docType: 'asc' }, { fyStartYear: 'desc' }],
      }),
    );
  }

  /** Create or change a series format. Refused once a number has been issued from it. */
  async upsertSeries(input: { entityId: string; docType: DocumentType; fyStartYear: number; format: string }) {
    const entity = await this.get(input.entityId);
    NumberingService.checkFormat(input.format, entity.code);
    const tenantId = RequestContext.principal().tenantId;
    return this.db.tx(async (tx) => {
      const key = { entityId_docType_fyStartYear: { entityId: input.entityId, docType: input.docType, fyStartYear: input.fyStartYear } };
      const existing = await tx.documentSeries.findUnique({ where: key });
      if (existing && existing.nextSeq > 1) {
        throw AppError.conflict('SERIES_IN_USE', 'Numbers have already been issued from this series; its format can no longer change');
      }
      return tx.documentSeries.upsert({
        where: key,
        create: { ...input, tenantId },
        update: { format: input.format },
      });
    });
  }
}
