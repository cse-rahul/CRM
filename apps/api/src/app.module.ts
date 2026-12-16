import { Global, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AccessService } from './core/access/access.service';
import { AuditController } from './core/audit/audit.controller';
import { AuditService } from './core/audit/audit.service';
import { CustomFieldsAdminController, CustomFieldsAdminService, CustomFieldsController } from './core/custom-fields/custom-fields.admin';
import { CustomFieldsService } from './core/custom-fields/custom-fields.service';
import { SearchController, SearchService } from './core/search/search.service';
import { ApiKeysController, AuthController } from './core/auth/auth.controller';
import { AuthService } from './core/auth/auth.service';
import { AuthGuard, PermissionGuard } from './core/auth/guards';
import { RequestContextMiddleware } from './core/context/request-context.middleware';
import { DatabaseService } from './core/database/database.service';
import { AllExceptionsFilter } from './core/errors/exception.filter';
import { HealthController } from './core/health/health.controller';
import { NumberingService } from './core/numbering/numbering.service';
import { AccountsController } from './modules/accounts/accounts.controller';
import { AccountsService } from './modules/accounts/accounts.service';
import {
  DocumentSeriesController, IssuingEntitiesController,
} from './modules/issuing-entities/issuing-entities.controller';
import { IssuingEntitiesService } from './modules/issuing-entities/issuing-entities.service';

/** Cross-cutting services every module depends on. */
@Global()
@Module({
  providers: [DatabaseService, AccessService, AuditService, AuthService, NumberingService, CustomFieldsService, SearchService],
  exports: [DatabaseService, AccessService, AuditService, AuthService, NumberingService, CustomFieldsService, SearchService],
})
export class CoreModule {}

@Module({
  imports: [CoreModule],
  controllers: [
    HealthController, AuthController, ApiKeysController, AuditController, SearchController,
    CustomFieldsAdminController, CustomFieldsController,
    IssuingEntitiesController, DocumentSeriesController, AccountsController,
  ],
  providers: [
    AccountsService,
    CustomFieldsAdminService,
    IssuingEntitiesService,
    // Guards run in this order: authenticate, then check module/system permissions.
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
