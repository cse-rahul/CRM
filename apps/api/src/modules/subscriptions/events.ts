import type { Prisma } from '@prisma/client';
import { RequestContext } from '../../core/context/request-context';
import type { Tx } from '../../core/database/database.service';

/**
 * A business event on a record's timeline (e.g. a quote version saved, an upsell created), next to the field changes
 * the audit trigger records. Same table, same transaction.
 */
export async function recordEvent(tx: Tx, module: string, recordId: string, action: string, metadata: Record<string, unknown>): Promise<void> {
  const state = RequestContext.get();
  const p = state?.principal;
  await tx.auditEvent.create({
    data: {
      tenantId: p?.tenantId ?? RequestContext.tenantId()!, module, recordId, action,
      actorType: p?.actorType ?? 'SYSTEM', actorId: p?.userId ?? null, requestId: state?.requestId ?? null, ip: state?.ip ?? null,
      metadata: metadata as Prisma.InputJsonValue,
    },
  });
}
