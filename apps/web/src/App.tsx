import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from '@/components/AppShell';
import { Spinner } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { AuthProvider, useAuth } from '@/lib/auth';
import { LoginPage } from '@/pages/LoginPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { InventoryPage } from '@/pages/InventoryPage';
import { VisitsReportPage } from '@/pages/VisitsReportPage';
import { CoverageReportPage } from '@/pages/CoverageReportPage';
import { TargetsPage } from '@/pages/TargetsPage';
import { SignupPage } from '@/pages/auth/SignupPage';
import { ForgotPasswordPage, OAuthCallbackPage, ResetPasswordPage, VerifyEmailPage } from '@/pages/auth/PasswordPages';
import { WarehousesPage } from '@/pages/settings/WarehousesPage';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { CalendarPage } from '@/pages/CalendarPage';
import { ModuleListPage } from '@/pages/records/ModuleListPage';
import { RecordDetailPage } from '@/pages/records/RecordDetailPage';
import { RecordFormPage } from '@/pages/records/RecordFormPage';
import { ImportPage } from '@/pages/records/ImportPage';
import { RecordIdsPage } from '@/pages/settings/RecordIdsPage';
import { EntitiesPage } from '@/pages/settings/EntitiesPage';
import { FieldRulesPage } from '@/pages/settings/FieldRulesPage';
import { ButtonsPage } from '@/pages/settings/ButtonsPage';
import { PrintTemplateEditorPage, PrintTemplatesPage } from '@/pages/settings/PrintTemplatesPage';
import { ConversionMappingPage } from '@/pages/settings/ConversionMappingPage';
import { LayoutsPage } from '@/pages/settings/LayoutsPage';
import { ModulesPage } from '@/pages/settings/ModulesPage';
import { PipelinesPage } from '@/pages/settings/PipelinesPage';
import { SettingsLayout } from '@/pages/settings/SettingsLayout';
import { OrganisationPage } from '@/pages/settings/OrganisationPage';
import { SubscriptionPage } from '@/pages/settings/SubscriptionPage';
import { ProfilesPage } from '@/pages/settings/AccessPage';
import { UsersPage } from '@/pages/settings/UsersPage';
import { ToastProvider } from '@/components/Toast';

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Client errors (403, 404, 422…) will not fix themselves; retry only network and server errors.
        retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
        refetchOnWindowFocus: false,
        staleTime: 30_000,
      },
    },
  });
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <div className="grid h-full place-items-center"><Spinner /></div>;
  if (status === 'anonymous') return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <>{children}</>;
}

function RequireSystem({ permission, children }: { permission: string; children: ReactNode }) {
  const { hasSystem } = useAuth();
  return hasSystem(permission) ? <>{children}</> : <NotFoundPage />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/auth/callback" element={<OAuthCallbackPage />} />
      <Route element={<RequireAuth><AppShell /></RequireAuth>}>
        <Route index element={<DashboardPage />} />
        <Route path="/inventory" element={<InventoryPage />} />
        <Route path="/reports/visits" element={<VisitsReportPage />} />
        <Route path="/reports/coverage" element={<CoverageReportPage />} />
        <Route path="/targets" element={<TargetsPage />} />
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/settings" element={<SettingsLayout />}>
          <Route path="organisation" element={<RequireSystem permission="settings.manage"><OrganisationPage /></RequireSystem>} />
          <Route path="subscription" element={<RequireSystem permission="users.manage"><SubscriptionPage /></RequireSystem>} />
          <Route path="modules" element={<RequireSystem permission="settings.manage"><ModulesPage /></RequireSystem>} />
          <Route path="modules/:module" element={<RequireSystem permission="settings.manage"><LayoutsPage /></RequireSystem>} />
          <Route path="custom-fields" element={<Navigate to="/settings/modules" replace />} />
          <Route path="field-rules" element={<RequireSystem permission="settings.manage"><FieldRulesPage /></RequireSystem>} />
          <Route path="buttons" element={<RequireSystem permission="settings.manage"><ButtonsPage /></RequireSystem>} />
          <Route path="print-templates" element={<RequireSystem permission="settings.manage"><PrintTemplatesPage /></RequireSystem>} />
          <Route path="print-templates/:id" element={<RequireSystem permission="settings.manage"><PrintTemplateEditorPage /></RequireSystem>} />
          <Route path="record-ids" element={<RequireSystem permission="settings.manage"><RecordIdsPage /></RequireSystem>} />
          <Route path="conversion-mapping" element={<RequireSystem permission="settings.manage"><ConversionMappingPage /></RequireSystem>} />
          <Route path="layouts" element={<Navigate to="/settings/modules" replace />} />
          <Route path="pipelines" element={<RequireSystem permission="settings.manage"><PipelinesPage /></RequireSystem>} />
          <Route path="warehouses" element={<RequireSystem permission="settings.manage"><WarehousesPage /></RequireSystem>} />
          <Route path="entities" element={<RequireSystem permission="settings.manage"><EntitiesPage /></RequireSystem>} />
          <Route path="users" element={<RequireSystem permission="users.manage"><UsersPage /></RequireSystem>} />
          <Route path="profiles" element={<RequireSystem permission="profiles.manage"><ProfilesPage /></RequireSystem>} />
        </Route>
        {/* Every business module: /leads, /leads/new, /leads/:id, /leads/:id/edit (unknown paths show 404). */}
        <Route path="/:modulePath" element={<ModuleListPage />} />
        <Route path="/:modulePath/new" element={<RecordFormPage />} />
        <Route path="/:modulePath/import" element={<ImportPage />} />
        <Route path="/:modulePath/:id" element={<RecordDetailPage />} />
        <Route path="/:modulePath/:id/edit" element={<RecordFormPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

export function App({ queryClient = createQueryClient() }: { queryClient?: QueryClient }) {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthProvider>
          <ToastProvider>
            <AppRoutes />
          </ToastProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
