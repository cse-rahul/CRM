import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AccessService } from '../../core/access/access.service';
import { ConversionMappingService, copyFields } from '../../core/conversion/conversion-mapping';
import { RequirePermission, RequireSystemPermission } from '../../core/access/decorators';
import { DatabaseService } from '../../core/database/database.service';
import { AppError } from '../../core/errors/app-error';
import { RecordsService } from '../../core/records/records.service';
import { RequestContext } from '../../core/context/request-context';
import { zAmount, ZodPipe, zUuid } from '../../core/validation/zod';

// ─────────────── Lead conversion ───────────────

const ConvertLead = z.object({
  /** Attach to an existing account instead of creating one from the lead's company. */
  accountId: zUuid.optional(),
  deal: z.object({
    name: z.string().trim().min(1).max(200),
    amount: zAmount.optional(),
    closingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    stageId: zUuid.optional(),
  }).strict().optional(),
}).strict();

@Injectable()
export class LeadConversionService {
  constructor(
    private readonly db: DatabaseService, private readonly access: AccessService, private readonly records: RecordsService,
    private readonly mappings: ConversionMappingService,
  ) {}

  /**
   * Lead → account (new or existing) + contact (+ deal). One transaction: all of it happens or none.
   * Standard fields go across as SYSTEM_COPIES says; the organisation's conversion mapping fills custom fields.
   * An existing account is linked, never changed.
   */
  async convert(id: string, input: z.infer<typeof ConvertLead>) {
    await this.access.assertCan('CONTACT', 'create');
    if (!input.accountId) await this.access.assertCan('ACCOUNT', 'create');
    if (input.deal) await this.access.assertCan('DEAL', 'create');

    return this.db.tx(async (tx) => {
      const lead = await this.records.findVisible(this.records.def('LEAD'), id, 'edit');
      if (lead.convertedAt) throw AppError.conflict('LEAD_CONVERTED', 'This lead has already been converted');
      const s = (k: string) => (typeof lead[k] === 'string' && lead[k] ? (lead[k] as string) : undefined);
      const address = lead.address as { stateCode?: string } | null;
      // Account, contact and deal belong to the lead's owner, whoever converts it.
      const owner = { ownerFrom: lead.ownerId as string | null };
      const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

      const custom = async (target: 'ACCOUNT' | 'CONTACT' | 'DEAL') => {
        const values = await this.mappings.apply('LEAD', target, lead);
        return Object.keys(values).length ? { customFields: values } : {};
      };

      const accountId = input.accountId ?? ((await this.records.create('ACCOUNT', clean({
        ...copyFields(lead, 'LEAD>ACCOUNT'),
        name: s('company') ?? (lead.name as string),
        billingStateCode: address?.stateCode,
        ...(await custom('ACCOUNT')),
      }), owner)).id as string);
      if (input.accountId && !(await this.records.isVisible('ACCOUNT', input.accountId))) throw AppError.notFound('Account not found');

      const contact = await this.records.create('CONTACT', clean({
        ...copyFields(lead, 'LEAD>CONTACT'), accountId,
        ...(await custom('CONTACT')),
      }), owner);

      const deal = input.deal
        ? await this.records.create('DEAL', clean({
            ...copyFields(lead, 'LEAD>DEAL'), ...input.deal, accountId, contactId: contact.id,
            ...(await custom('DEAL')),
          }), owner)
        : null;

      await tx.lead.update({
        where: { id },
        data: {
          leadStatus: 'Converted', convertedAt: new Date(), convertedAccountId: accountId,
          convertedContactId: contact.id as string, convertedDealId: (deal?.id as string | undefined) ?? null,
          version: { increment: 1 },
        },
      });
      // The lead's tasks and meetings move to the contact, account and deal; its notes and invitations to the contact.
      const links = { leadId: null, contactId: contact.id as string, accountId, ...(deal ? { dealId: deal.id as string } : {}) };
      await tx.task.updateMany({ where: { leadId: id }, data: { ...links, version: { increment: 1 } } });
      await tx.meeting.updateMany({ where: { leadId: id }, data: { ...links, version: { increment: 1 } } });
      await tx.call.updateMany({ where: { leadId: id }, data: { ...links, version: { increment: 1 } } });
      await tx.note.updateMany({ where: { module: 'LEAD', recordId: id }, data: { module: 'CONTACT', recordId: contact.id as string } });
      const invited = await tx.meetingParticipant.findMany({ where: { kind: 'LEAD', refId: id } });
      for (const inv of invited) {
        const taken = await tx.meetingParticipant.count({ where: { meetingId: inv.meetingId, kind: 'CONTACT', refId: contact.id as string } });
        if (taken) await tx.meetingParticipant.delete({ where: { id: inv.id } });
        else await tx.meetingParticipant.update({ where: { id: inv.id }, data: { kind: 'CONTACT', refId: contact.id as string } });
      }
      return { accountId, contactId: contact.id, dealId: deal?.id ?? null };
    });
  }
}

@Controller('leads')
export class LeadConversionController {
  constructor(private readonly conversion: LeadConversionService) {}

  @Post(':id/convert')
  @HttpCode(200)
  @RequirePermission('LEAD', 'edit')
  convert(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ConvertLead)) body: z.infer<typeof ConvertLead>) {
    return this.conversion.convert(id, body);
  }
}

// ─────────────── Deal → quote ───────────────

/** Relations a quote draft carries for display: the lookup pickers show their names. */
const DRAFT_RELATIONS = ['deal', 'account', 'contact', 'endCustomer', 'cloudTenant'] as const;

@Injectable()
export class DealQuoteService {
  constructor(private readonly access: AccessService, private readonly records: RecordsService, private readonly mappings: ConversionMappingService) {}

  /**
   * What a quote started from a deal begins with: the deal's name as the subject, its account and contact, a
   * link back to it, and the custom fields the organisation's Deal → Quote mapping fills. Nothing is
   * saved: the quote form shows these values, and the person can change them before creating the quote.
   */
  async draft(dealId: string) {
    await this.access.assertCan('QUOTE', 'create');
    const deal = await this.records.get('DEAL', dealId);
    const values: Record<string, unknown> = { ...copyFields(deal, 'DEAL>QUOTE'), dealId: deal.id };
    const customFields = await this.mappings.apply('DEAL', 'QUOTE', deal);
    const relations: Record<string, unknown> = { deal: { id: deal.id, name: deal.name } };
    for (const k of DRAFT_RELATIONS) if (k !== 'deal' && deal[k] && values[`${k}Id`]) relations[k] = deal[k];
    return { ...values, ...relations, customFields };
  }
}

@Controller('deals')
export class DealQuoteController {
  constructor(private readonly quotes: DealQuoteService) {}

  @Get(':id/quote-draft')
  @RequirePermission('DEAL', 'view')
  draft(@Param('id', ParseUUIDPipe) id: string) {
    return this.quotes.draft(id);
  }
}

// ─────────────── Pipelines ───────────────

const StageInput = z.object({
  id: zUuid.optional(),
  name: z.string().trim().min(1).max(60),
  kind: z.enum(['OPEN', 'WON', 'LOST']).default('OPEN'),
  probability: z.number().int().min(0).max(100),
  requiredFields: z.array(z.string().regex(/^(customFields\.)?[A-Za-z_][A-Za-z0-9_]*$/)).max(30).default([]),
}).strict();

const PipelineInput = z.object({
  name: z.string().trim().min(1).max(60),
  isDefault: z.boolean().optional(),
  stages: z.array(StageInput).min(2).max(30)
    .refine((s) => new Set(s.map((x) => x.name.toLowerCase())).size === s.length, 'Stage names must be unique'),
}).strict();

@Controller()
export class PipelinesController {
  constructor(private readonly db: DatabaseService) {}

  /** Pipelines and their stages, for deal forms and the Kanban board. */
  @Get('pipelines')
  @RequirePermission('DEAL', 'view')
  list() {
    return this.db.tx((tx) =>
      tx.pipeline.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { stages: { orderBy: { sortOrder: 'asc' } } } }),
    );
  }

  @Post('admin/pipelines')
  @RequireSystemPermission('settings.manage')
  create(@Body(new ZodPipe(PipelineInput)) body: z.infer<typeof PipelineInput>) {
    const tenantId = RequestContext.principal().tenantId;
    return this.db.tx(async (tx) => {
      if (body.isDefault) await tx.pipeline.updateMany({ data: { isDefault: false } });
      const p = await tx.pipeline.create({ data: { tenantId, name: body.name, isDefault: !!body.isDefault } });
      await tx.pipelineStage.createMany({
        data: body.stages.map((s, i) => ({ tenantId, pipelineId: p.id, name: s.name, kind: s.kind, probability: s.probability, requiredFields: s.requiredFields, sortOrder: i + 1 })),
      });
      return tx.pipeline.findUniqueOrThrow({ where: { id: p.id }, include: { stages: { orderBy: { sortOrder: 'asc' } } } });
    });
  }

  /** Replace a pipeline's stages: existing ids are kept (deals stay on them), a stage in use cannot be removed. */
  @Put('admin/pipelines/:id')
  @RequireSystemPermission('settings.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PipelineInput)) body: z.infer<typeof PipelineInput>) {
    const tenantId = RequestContext.principal().tenantId;
    return this.db.tx(async (tx) => {
      const current = await tx.pipeline.findUnique({ where: { id }, include: { stages: true } });
      if (!current) throw AppError.notFound();
      const keep = new Set(body.stages.map((s) => s.id).filter(Boolean));
      const removed = current.stages.filter((s) => !keep.has(s.id));
      for (const s of removed) {
        const used = await tx.deal.count({ where: { stageId: s.id } });
        if (used) throw AppError.conflict('STAGE_IN_USE', `${used} deal(s) are in ${s.name}; move them first`);
      }
      if (body.isDefault) await tx.pipeline.updateMany({ where: { id: { not: id } }, data: { isDefault: false } });
      await tx.pipeline.update({ where: { id }, data: { name: body.name, ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}) } });
      if (removed.length) await tx.pipelineStage.deleteMany({ where: { id: { in: removed.map((s) => s.id) } } });
      // Rename in two steps so swapping two names does not hit the unique key.
      for (const s of current.stages.filter((x) => keep.has(x.id))) {
        await tx.pipelineStage.update({ where: { id: s.id }, data: { name: `~${s.id}` } });
      }
      for (const [i, s] of body.stages.entries()) {
        const data = { name: s.name, kind: s.kind, probability: s.probability, requiredFields: s.requiredFields, sortOrder: i + 1 };
        if (s.id && current.stages.some((x) => x.id === s.id)) await tx.pipelineStage.update({ where: { id: s.id }, data });
        else await tx.pipelineStage.create({ data: { ...data, tenantId, pipelineId: id } });
      }
      return tx.pipeline.findUniqueOrThrow({ where: { id }, include: { stages: { orderBy: { sortOrder: 'asc' } } } });
    });
  }
}

// ─────────────── Users and access, for pickers and Settings ───────────────

const UserQuery = z.object({ q: z.string().trim().max(100).optional() });

@Controller()
export class DirectoryController {
  constructor(private readonly db: DatabaseService, private readonly access: AccessService) {}

  /** GSTINs the caller may issue quotes, orders and invoices from (document forms). */
  @Get('issuing-entities/mine')
  async myEntities() {
    const ids = await this.access.grantedEntityIds();
    return this.db.tx((tx) =>
      tx.issuingEntity.findMany({
        where: { id: { in: ids }, isActive: true },
        select: { id: true, code: true, legalName: true, gstin: true, stateCode: true },
        orderBy: { code: 'asc' },
      }),
    );
  }

  /** Owner pickers: active users by name or email. */
  @Get('users/lookup')
  lookup(@Query(new ZodPipe(UserQuery)) q: z.infer<typeof UserQuery>) {
    return this.db.tx((tx) =>
      tx.user.findMany({
        where: {
          status: 'ACTIVE',
          ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }] } : {}),
        },
        select: { id: true, name: true, email: true },
        orderBy: { name: 'asc' },
        take: 20,
      }),
    );
  }

  @Get('admin/roles')
  @RequireSystemPermission('users.manage')
  roles() {
    return this.db.tx((tx) => tx.role.findMany({ select: { id: true, name: true, path: true, parentId: true }, orderBy: { path: 'asc' } }));
  }

  @Get('admin/profiles')
  @RequireSystemPermission('profiles.manage')
  profiles() {
    return this.db.tx((tx) =>
      tx.profile.findMany({
        include: {
          modules: { orderBy: { module: 'asc' } },
          fields: { orderBy: [{ module: 'asc' }, { field: 'asc' }] },
          _count: { select: { users: true } },
        },
        orderBy: { name: 'asc' },
      }),
    );
  }
}
