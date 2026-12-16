import { Controller, Get } from '@nestjs/common';
import { Public } from '../access/decorators';
import { DatabaseService } from '../database/database.service';

@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get()
  async health() {
    const started = Date.now();
    await this.db.client.$queryRaw`SELECT 1`;
    return { status: 'ok', db: { ok: true, ms: Date.now() - started }, time: new Date().toISOString() };
  }
}
