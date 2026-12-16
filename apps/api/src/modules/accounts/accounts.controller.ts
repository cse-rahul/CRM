import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../../core/access/decorators';
import { TimelineQuery } from '../../core/audit/audit.controller';
import { ListQuery } from '../../core/crud/list-query';
import { AppError } from '../../core/errors/app-error';
import { ZodPipe } from '../../core/validation/zod';
import { CreateAccount, UpdateAccount } from './accounts.dto';
import { AccountsService } from './accounts.service';

function parseIfMatch(header: string | undefined): number | undefined {
  if (!header) return undefined;
  const v = Number(header.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 1) throw AppError.badRequest('INVALID_IF_MATCH', 'If-Match must be the record version, e.g. "3"');
  return v;
}

@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @RequirePermission('ACCOUNT', 'view')
  list(@Query(new ZodPipe(ListQuery)) q: ListQuery) {
    return this.accounts.list(q);
  }

  @Post()
  @RequirePermission('ACCOUNT', 'create')
  create(@Body(new ZodPipe(CreateAccount)) body: CreateAccount) {
    return this.accounts.create(body);
  }

  @Get(':id')
  @RequirePermission('ACCOUNT', 'view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.accounts.get(id);
  }

  @Patch(':id')
  @RequirePermission('ACCOUNT', 'edit')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateAccount)) body: UpdateAccount,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.accounts.update(id, body, parseIfMatch(ifMatch));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('ACCOUNT', 'delete')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.accounts.remove(id);
  }

  @Get(':id/timeline')
  @RequirePermission('ACCOUNT', 'view')
  timeline(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(TimelineQuery)) q: z.infer<typeof TimelineQuery>) {
    return this.accounts.timeline(id, { ...q, actions: q.action });
  }
}
