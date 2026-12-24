// Registers the business modules with the record engine; must load before anything reads the registry.
import { MODULE_DEFS } from './modules/defs';
import { Global, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AccessService } from './core/access/access.service';
import { AuditController } from './core/audit/audit.controller';
import { AuditService } from './core/audit/audit.service';
import { CustomFieldsAdminController, CustomFieldsAdminService, CustomFieldsController } from './core/custom-fields/custom-fields.admin';
import { CustomFieldsService } from './core/custom-fields/custom-fields.service';
import { SearchController, SearchService } from './core/search/search.service';
import { AccountController, AccountService } from './core/auth/account.service';
import { ApiKeysController, AuthController } from './core/auth/auth.controller';
import { MailService } from './core/mail/mail.service';
import { AuthService } from './core/auth/auth.service';
import { AuthGuard, PermissionGuard } from './core/auth/guards';
import { RequestContextMiddleware } from './core/context/request-context.middleware';
import { DatabaseService } from './core/database/database.service';
import { AllExceptionsFilter } from './core/errors/exception.filter';
import { HealthController } from './core/health/health.controller';
import { NumberingService } from './core/numbering/numbering.service';
import { MetaController, recordController } from './core/records/records.controller';
import { RecordsService } from './core/records/records.service';
import { FieldRulesController, FieldRulesService } from './core/rules/field-rules';
import { ButtonRulesController, ButtonRulesService } from './core/rules/button-rules';
import { LayoutsController, LayoutsService } from './core/layouts/layouts';
import { ListColumnsController, ListColumnsService } from './core/layouts/list-columns';
import { ConversionMappingController, ConversionMappingService } from './core/conversion/conversion-mapping';
import { AccessAdminController, AccessAdminService } from './core/access/access-admin';
import { RecordIdsController, RecordIdsService } from './core/records/record-ids';
import { TransferColumnsService } from './core/transfer/columns';
import { ExportController, ExportService } from './core/transfer/export';
import { ImportsController, ImportsService } from './core/transfer/imports';
import { ImportRetention } from './core/transfer/retention';
import { CrmHooks } from './modules/crm/crm.hooks';
import { ActivityHooks } from './modules/activities/activity.hooks';
import { NotesController, NotesService } from './modules/activities/notes';
import { NotificationsController, NotificationsService } from './modules/activities/notifications';
import { ActivityScheduler } from './modules/activities/activity.scheduler';
import {
  DirectoryController, LeadConversionController, LeadConversionService, PipelinesController, DealQuoteController, DealQuoteService,
} from './modules/crm/crm.controller';
import { DocumentsController, DocumentsService } from './modules/documents/documents.service';
import { BackToBackController, BackToBackService } from './modules/documents/back-to-back';
import { VendorPerformanceController, VendorPerformanceService } from './modules/dashboard/vendor-performance';
import { CoverageController, CoverageService } from './modules/documents/coverage';
import { CloudTenantsController, CloudTenantsService } from './modules/cloud-tenants/cloud-tenants';
import { VisitReportController, VisitReportService } from './modules/activities/visit-report';
import { TargetsController, TargetsService } from './modules/targets/targets';
import { QuoteVersionsController, QuoteVersionsService } from './modules/documents/quote-versions';
import { DocumentEmailService, InvoiceEmailController, QuoteEmailController, SalesOrderPdfController } from './modules/documents/document-email';
import { PrintTemplatesController, PrintTemplatesService } from './modules/documents/print-templates';
import { SubscriptionsController, SubscriptionsService } from './modules/subscriptions/subscriptions.service';
import { InventoryController, InventoryService } from './modules/inventory/inventory.service';
import { DashboardController, DashboardService } from './modules/dashboard/dashboard.service';
import { LicencesController, LicencesService } from './modules/licences/licences.service';
import { BrandingAdminController, BrandingPublicController, BrandingService } from './modules/org/branding';
import { OrgController, OrgService } from './modules/org/org.service';
import {
  DocumentSeriesController, IssuingEntitiesController,
} from './modules/issuing-entities/issuing-entities.controller';
import { IssuingEntitiesService } from './modules/issuing-entities/issuing-entities.service';

/** Cross-cutting services every module depends on. */
@Global()
@Module({
  providers: [DatabaseService, AccessService, AuditService, AuthService, NumberingService, CustomFieldsService, SearchService, FieldRulesService, ButtonRulesService, LayoutsService, ListColumnsService, ConversionMappingService, RecordsService, AccessAdminService, RecordIdsService, TransferColumnsService, ExportService, ImportsService, ImportRetention],
  exports: [DatabaseService, AccessService, AuditService, AuthService, NumberingService, CustomFieldsService, SearchService, FieldRulesService, ButtonRulesService, LayoutsService, ListColumnsService, ConversionMappingService, RecordsService, AccessAdminService, RecordIdsService, TransferColumnsService, ExportService, ImportsService],
})
export class CoreModule {}

@Module({
  imports: [CoreModule],
  controllers: [
    HealthController, AuthController, AccountController, ApiKeysController, AuditController, SearchController,
    CustomFieldsAdminController, CustomFieldsController, FieldRulesController, ButtonRulesController, LayoutsController, ListColumnsController, ConversionMappingController, AccessAdminController,
    RecordIdsController, ExportController, ImportsController,
    IssuingEntitiesController, DocumentSeriesController, MetaController,
    // Specific routes (convert, issue) before the generic /:id ones.
    LeadConversionController, DealQuoteController, NotesController, NotificationsController, DocumentsController, BackToBackController, VendorPerformanceController, CoverageController, CloudTenantsController, TargetsController, VisitReportController, QuoteVersionsController, QuoteEmailController, InvoiceEmailController, SalesOrderPdfController, PrintTemplatesController, SubscriptionsController, LicencesController, InventoryController, DashboardController, OrgController, BrandingAdminController, BrandingPublicController, PipelinesController, DirectoryController,
    ...MODULE_DEFS.map(recordController),
  ],
  providers: [
    CrmHooks, ActivityHooks, NotesService, NotificationsService, ActivityScheduler, DocumentsService, BackToBackService, VendorPerformanceService, CoverageService, CloudTenantsService, TargetsService, VisitReportService, VisitReportService, QuoteVersionsService, DocumentEmailService, PrintTemplatesService, SubscriptionsService, LeadConversionService, DealQuoteService, LicencesService, InventoryService, DashboardService, OrgService, BrandingService,
    CustomFieldsAdminService, MailService, AccountService,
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
