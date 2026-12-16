import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequireSystemPermission } from '../access/decorators';
import { ZodPipe } from '../validation/zod';
import { AuditService } from './audit.service';

export const TimelineQuery = z.object({
  action: z.string().optional().transform((v) => (v ? v.split(',') : undefined)),
  actorId: z.string().uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  cursor: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const AuditQuery = TimelineQuery.extend({ module: z.string().optional() });

@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequireSystemPermission('audit.view')
  search(@Query(new ZodPipe(AuditQuery)) q: z.infer<typeof AuditQuery>) {
    return this.audit.search({ ...q, actions: q.action });
  }
}
