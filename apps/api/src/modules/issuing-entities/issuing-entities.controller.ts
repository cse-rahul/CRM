import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequireSystemPermission } from '../../core/access/decorators';
import { ZodPipe } from '../../core/validation/zod';
import { CreateEntity, SetUsers, UpdateEntity, UpsertSeries } from './issuing-entities.dto';
import { IssuingEntitiesService } from './issuing-entities.service';

@Controller('admin/issuing-entities')
@RequireSystemPermission('settings.manage')
export class IssuingEntitiesController {
  constructor(private readonly entities: IssuingEntitiesService) {}

  @Get()
  list() {
    return this.entities.list();
  }

  @Post()
  create(@Body(new ZodPipe(CreateEntity)) body: CreateEntity) {
    return this.entities.create(body);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.entities.get(id);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(UpdateEntity)) body: UpdateEntity) {
    return this.entities.update(id, body);
  }

  @Put(':id/users')
  setUsers(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SetUsers)) body: z.infer<typeof SetUsers>) {
    return this.entities.setUsers(id, body.userIds);
  }
}

@Controller('admin/document-series')
@RequireSystemPermission('settings.manage')
export class DocumentSeriesController {
  constructor(private readonly entities: IssuingEntitiesService) {}

  @Get()
  list(@Query('entityId') entityId?: string) {
    return this.entities.listSeries(entityId);
  }

  @Put()
  upsert(@Body(new ZodPipe(UpsertSeries)) body: z.infer<typeof UpsertSeries>) {
    return this.entities.upsertSeries(body);
  }
}
