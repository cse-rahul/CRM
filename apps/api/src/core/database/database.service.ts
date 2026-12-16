import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { RequestContext } from '../context/request-context';

export type Tx = Prisma.TransactionClient;

interface TxOptions {
  /** Use this tenant instead of the one in the request context (login, seed, jobs). */
  tenantId?: string;
  isolationLevel?: Prisma.TransactionIsolationLevel;
  timeoutMs?: number;
}

/**
 * The only way modules reach tenant data. Every call runs in a transaction that first sets
 * app.tenant_id / app.user_id / app.request_id / app.ip, which row-level security and the audit
 * trigger read. Nested calls join the outer transaction, so a service can call another service
 * and both commit or roll back together.
 */
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  readonly client = new PrismaClient();
  private readonly current = new AsyncLocalStorage<{ tx: Tx; tenantId: string }>();

  async onModuleInit(): Promise<void> {
    await this.client.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }

  async tx<T>(fn: (tx: Tx) => Promise<T>, options: TxOptions = {}): Promise<T> {
    const outer = this.current.getStore();
    const tenantId = options.tenantId ?? RequestContext.tenantId();
    if (!tenantId) throw new Error('DatabaseService.tx needs a tenant: none in request context or options');
    if (outer) {
      if (outer.tenantId !== tenantId) throw new Error('Nested transaction for a different tenant');
      return fn(outer.tx);
    }

    const ctx = RequestContext.get();
    const p = ctx?.principal;
    return this.client.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT
          set_config('app.tenant_id', ${tenantId}, true),
          set_config('app.user_id', ${p?.userId ?? ''}, true),
          set_config('app.actor_type', ${p?.actorType ?? 'SYSTEM'}, true),
          set_config('app.request_id', ${ctx?.requestId ?? ''}, true),
          set_config('app.ip', ${ctx?.ip ?? ''}, true)`;
        return this.current.run({ tx, tenantId }, () => fn(tx));
      },
      { isolationLevel: options.isolationLevel, timeout: options.timeoutMs ?? 15_000, maxWait: 10_000 },
    );
  }

  /** Tenant table lookups happen before a tenant is known (login). Tenant has no RLS. */
  findTenantBySlug(slug: string) {
    return this.client.tenant.findUnique({ where: { slug } });
  }
}
