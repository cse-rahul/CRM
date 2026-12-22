import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { config } from '../../config';
import { DatabaseService } from '../database/database.service';

const EVERY_MS = 60 * 60_000;
const BATCH = 50;

/** The day an import's rows go: retention days after it finished (or was undone); null while it has not finished. */
export function rowsKeptUntil(job: { finishedAt: Date | null; undoneAt: Date | null }, days = config().IMPORT_ROW_RETENTION_DAYS): Date | null {
  const end = job.undoneAt ?? job.finishedAt;
  return end ? new Date(end.getTime() + days * 86_400_000) : null;
}

/**
 * Import rows hold the uploaded file, people's names, phones and emails included. Once an import has finished,
 * they are kept IMPORT_ROW_RETENTION_DAYS (30) for its result sheets and Undo, then removed; an upload never run
 * is cancelled after IMPORT_ABANDONED_DAYS (7). The job stays in Recent imports with its counts. Hourly; each job
 * in its own organisation's transaction. Tests call tick().
 */
@Injectable()
export class ImportRetention implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('ImportRetention');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly db: DatabaseService) {}

  onApplicationBootstrap(): void {
    if (config().NODE_ENV === 'test') return;
    const run = () => void this.tick().catch((e) => this.log.error((e as Error).message));
    setTimeout(run, 60_000).unref();
    this.timer = setInterval(run, EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass: how many jobs lost their rows, and how many rows went. */
  async tick(): Promise<{ jobs: number; rows: number }> {
    if (this.running) return { jobs: 0, rows: 0 };
    this.running = true;
    try {
      const c = config();
      let jobs = 0, rows = 0;
      for (;;) {
        const due = await this.db.client.$queryRaw<{ tenant_id: string; id: string; abandoned: boolean }[]>`
          SELECT tenant_id, id, abandoned FROM due_import_purge(${c.IMPORT_ROW_RETENTION_DAYS}::int, ${c.IMPORT_ABANDONED_DAYS}::int, ${BATCH}::int)`;
        for (const d of due) {
          try {
            rows += await this.purge(d.tenant_id, d.id, d.abandoned);
            jobs++;
          } catch (e) {
            this.log.error(`import ${d.id}: ${(e as Error).message}`);
          }
        }
        if (due.length < BATCH) break;
      }
      if (jobs) this.log.log(`Removed the rows of ${jobs} import(s) (${rows} rows)`);
      return { jobs, rows };
    } finally {
      this.running = false;
    }
  }

  private purge(tenantId: string, id: string, abandoned: boolean): Promise<number> {
    return this.db.tx(async (tx) => {
      const now = new Date();
      // Claimed first, so two API instances never both work on it.
      const claimed = await tx.importJob.updateMany({
        where: { id, rowsPurgedAt: null },
        data: {
          rowsPurgedAt: now,
          ...(abandoned ? { status: 'CANCELLED', finishedAt: now, error: `Not run within ${config().IMPORT_ABANDONED_DAYS} days, so the uploaded rows were removed` } : {}),
        },
      });
      if (!claimed.count) return 0;
      const { count } = await tx.importRow.deleteMany({ where: { jobId: id } });
      return count;
    }, { tenantId });
  }
}
