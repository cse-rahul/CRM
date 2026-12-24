import { Injectable, type OnModuleInit } from '@nestjs/common';
import { alignLicenceFields, checkEndCustomer } from '../cloud-tenants/cloud-tenants';
import { AppError } from '../../core/errors/app-error';
import { moduleDef, type WriteContext } from '../../core/records/module-def';

const fullName = (first: unknown, last: unknown) => [first, last].filter((v) => typeof v === 'string' && v.trim()).join(' ').trim();

/** Merged view of a record during a write: new values over the stored ones. */
const merged = (ctx: WriteContext, key: string) => (key in ctx.data ? ctx.data[key] : ctx.existing?.[key]);

const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

/** Derived fields and business rules of leads, contacts and deals. */
@Injectable()
export class CrmHooks implements OnModuleInit {
  onModuleInit(): void {
    const people = async (ctx: WriteContext) => {
      if (ctx.mode === 'create' || 'firstName' in ctx.data || 'lastName' in ctx.data) {
        ctx.data.name = fullName(merged(ctx, 'firstName'), merged(ctx, 'lastName'));
      }
    };

    moduleDef('CONTACT')!.hooks = { beforeWrite: people };

    moduleDef('LEAD')!.hooks = {
      beforeWrite: async (ctx) => {
        if (ctx.existing?.convertedAt) {
          throw AppError.conflict('LEAD_CONVERTED', 'This lead has been converted; edit the account, contact or deal instead');
        }
        if (ctx.data.leadStatus === 'Converted') {
          throw AppError.badRequest('VALIDATION_FAILED', 'Use Convert to convert a lead', [{ path: 'leadStatus', message: 'Use Convert to convert a lead' }]);
        }
        await people(ctx);
      },
    };

    moduleDef('DEAL')!.hooks = {
      beforeWrite: async (ctx) => {
        const { tx } = ctx;
        alignLicenceFields(ctx.data, (k) => merged(ctx, k), !ctx.existing);
        await checkEndCustomer(tx, (k) => merged(ctx, k), (k) => k in ctx.data);
        // Pipeline: the given one, the deal's own, or the organisation's default.
        let pipelineId = merged(ctx, 'pipelineId') as string | undefined;
        if (!pipelineId) {
          const p = await tx.pipeline.findFirst({ where: { isDefault: true } }) ?? await tx.pipeline.findFirst({ orderBy: { sortOrder: 'asc' } });
          if (!p) throw AppError.unprocessable('NO_PIPELINE', 'Create a pipeline in Settings first');
          pipelineId = p.id;
          ctx.data.pipelineId = p.id;
        }
        const stages = await tx.pipelineStage.findMany({ where: { pipelineId }, orderBy: { sortOrder: 'asc' } });
        let stageId = merged(ctx, 'stageId') as string | undefined;
        if (!stageId || ('pipelineId' in ctx.data && !('stageId' in ctx.data) && !stages.some((s) => s.id === stageId))) {
          stageId = stages[0]?.id;
          ctx.data.stageId = stageId;
        }
        const stage = stages.find((s) => s.id === stageId);
        if (!stage) {
          throw AppError.badRequest('VALIDATION_FAILED', 'The stage does not belong to the pipeline', [{ path: 'stageId', message: 'Choose a stage of this pipeline' }]);
        }
        const stageChanged = ctx.mode === 'create' || stageId !== ctx.existing?.stageId;
        if (stageChanged) {
          // Stage gate: the deal cannot enter the stage while required fields are empty.
          const missing = stage.requiredFields.filter((f) => isEmpty(f.startsWith('customFields.')
            ? ((merged(ctx, 'customFields') ?? {}) as Record<string, unknown>)[f.slice('customFields.'.length)]
            : merged(ctx, f)));
          if (missing.length) {
            throw AppError.unprocessable('STAGE_REQUIREMENTS', `Fill in ${missing.join(', ')} before moving to ${stage.name}`, { stage: stage.name, fields: missing });
          }
          if (!('probability' in ctx.data) || ctx.data.probability === null) ctx.data.probability = stage.probability;
        }
      },
    };
  }
}
