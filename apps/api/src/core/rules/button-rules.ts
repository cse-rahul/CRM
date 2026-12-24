import { Body, Controller, Get, Injectable, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import { MODULES, type ModuleName } from '../access/catalog';
import { RequireSystemPermission } from '../access/decorators';
import { RequestContext } from '../context/request-context';
import { DatabaseService } from '../database/database.service';
import { AppError } from '../errors/app-error';
import { allModuleDefs, moduleDef, type ModuleDef } from '../records/module-def';
import { ZodPipe } from '../validation/zod';

/** What each button is called in Settings. Module actions (features.actions) are buttons too. */
const LABELS: Record<string, string> = {
  new: 'New / Create', edit: 'Edit', clone: 'Clone', delete: 'Delete', import: 'Import', export: 'Export',
  email: 'Send email', pdf: 'PDF',
  convert: 'Convert', convertToSalesOrder: 'Convert to sales order', convertToInvoice: 'Proforma invoice (convert)',
  addLicences: 'Add licences', createPurchaseOrder: 'Create purchase order', deliver: 'Deliver', issue: 'Issue / finalise',
  receive: 'Receive goods', adjustStock: 'Adjust stock',
};
const EMAIL_MODULES = new Set(['QUOTE', 'INVOICE']);
const PDF_MODULES = new Set(['QUOTE', 'SALES_ORDER', 'INVOICE']);

/** The buttons a module shows, in the order they appear on its pages. */
export function moduleButtons(def: ModuleDef): string[] {
  return [
    'new', 'edit', 'clone', 'delete', ...(def.features?.lines ? [] : ['import']), 'export',
    ...(EMAIL_MODULES.has(def.module) ? ['email'] : []), ...(PDF_MODULES.has(def.module) ? ['pdf'] : []),
    ...(def.features?.actions ?? []),
  ];
}

const RuleBody = z.object({
  everyone: z.boolean(),
  profileIds: z.array(z.string().uuid()).max(100).default([]),
}).strict();
type RuleBody = z.infer<typeof RuleBody>;

/**
 * Buttons an organisation turns off, per module, for everyone or for some profiles: e.g. no direct "New" on quotes
 * while quotes should start from deals. Permissions still decide what a person may do; this only takes the button
 * away from the screen.
 */
@Injectable()
export class ButtonRulesService {
  constructor(private readonly db: DatabaseService) {}

  private def(module: string): ModuleDef {
    const m = z.enum(MODULES).safeParse(module.toUpperCase());
    const def = m.success ? moduleDef(m.data as ModuleName) : undefined;
    if (!def) throw AppError.notFound('Unknown module');
    return def;
  }

  /** Every module with its buttons and their rules, for Settings. */
  async list() {
    const rules = await this.db.tx((tx) => tx.buttonRule.findMany());
    const byKey = new Map(rules.map((r) => [`${r.module}:${r.button}`, r]));
    return allModuleDefs().map((def) => ({
      module: def.module, label: def.plural,
      buttons: moduleButtons(def).map((b) => {
        const r = byKey.get(`${def.module}:${b}`);
        return { button: b, label: LABELS[b] ?? b, everyone: r?.everyone ?? false, profileIds: r?.profileIds ?? [] };
      }),
    }));
  }

  /** Off for everyone, or for the given profiles; neither turns the button back on for all. */
  async set(module: string, button: string, body: RuleBody) {
    const def = this.def(module);
    if (!moduleButtons(def).includes(button)) throw AppError.badRequest('VALIDATION_FAILED', 'Unknown button', [{ path: 'button', message: `${def.plural} has no ${button} button` }]);
    const tenantId = RequestContext.principal().tenantId;
    const profileIds = [...new Set(body.profileIds)];
    return this.db.tx(async (tx) => {
      if (profileIds.length) {
        const known = await tx.profile.count({ where: { id: { in: profileIds } } });
        if (known !== profileIds.length) throw AppError.badRequest('VALIDATION_FAILED', 'Unknown profile', [{ path: 'profileIds', message: 'Choose profiles of this organisation' }]);
      }
      const where = { tenantId_module_button: { tenantId, module: def.module, button } };
      if (!body.everyone && !profileIds.length) {
        await tx.buttonRule.deleteMany({ where: { module: def.module, button } });
      } else {
        await tx.buttonRule.upsert({
          where, create: { tenantId, module: def.module, button, everyone: body.everyone, profileIds: body.everyone ? [] : profileIds },
          update: { everyone: body.everyone, profileIds: body.everyone ? [] : profileIds },
        });
      }
      return { button, label: LABELS[button] ?? button, everyone: body.everyone, profileIds: body.everyone ? [] : profileIds };
    });
  }

  /** The module's buttons for the person asking: false for those turned off for them. */
  async forMe(def: ModuleDef): Promise<Record<string, boolean>> {
    const { profileId } = RequestContext.principal();
    const rules = await this.db.tx((tx) => tx.buttonRule.findMany({ where: { module: def.module } }));
    const off = new Set(rules.filter((r) => r.everyone || r.profileIds.includes(profileId)).map((r) => r.button));
    return Object.fromEntries(moduleButtons(def).map((b) => [b, !off.has(b)]));
  }
}

@Controller('admin/button-rules')
export class ButtonRulesController {
  constructor(private readonly rules: ButtonRulesService) {}

  @Get()
  @RequireSystemPermission('settings.manage')
  list() { return this.rules.list(); }

  @Put(':module/:button')
  @RequireSystemPermission('settings.manage')
  set(@Param('module') module: string, @Param('button') button: string, @Body(new ZodPipe(RuleBody)) body: RuleBody) {
    return this.rules.set(module, button, body);
  }
}
