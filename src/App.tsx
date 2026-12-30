import { lazy, Suspense } from "react";
import "./marketing-fonts.css";
import { HubTheme } from "./hub/components/layout/HubTheme";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, createRoutesFromElements, RouterProvider, Outlet, Route, Navigate } from "react-router-dom";
import ScrollToTop from "./components/ScrollToTop";
import { MarketingErrorBoundary } from "./components/MarketingErrorBoundary";
import NotFound from "./pages/NotFound";
import { ClinicDetailsLoader } from "@/shared/clinic-details-store";

// Marketing pages are lazy so the marketing site stays out of the hub's main
// bundle (matters on housecall mobile data). Each is its own code-split chunk.
const Index = lazy(() => import("./pages/Index"));
const Experience = lazy(() => import("./pages/Experience"));
const Services = lazy(() => import("./pages/Services"));
const WellnessCare = lazy(() => import("./pages/services/WellnessCare"));
const SeniorCare = lazy(() => import("./pages/services/SeniorCare"));
const LaserTherapy = lazy(() => import("./pages/services/LaserTherapy"));
const Surgery = lazy(() => import("./pages/services/Surgery"));
const Diagnostics = lazy(() => import("./pages/services/Diagnostics"));
const IllnessCare = lazy(() => import("./pages/services/IllnessCare"));
const About = lazy(() => import("./pages/About"));
const PaymentOptions = lazy(() => import("./pages/PaymentOptions"));
const Contact = lazy(() => import("./pages/Contact"));
const Privacy = lazy(() => import("./pages/Privacy"));
const Terms = lazy(() => import("./pages/Terms"));
const Vaccinations = lazy(() => import("./pages/services/Vaccinations"));

// Hub imports
import { AuthProvider } from "@/hub/contexts/AuthContext";
import { ProtectedRoute } from "@/hub/components/layout/ProtectedRoute";
import { SignedInShell } from "@/hub/components/layout/SignedInShell";
import { TwoStepLayout } from "@/hub/components/layout/TwoStepLayout";
import { AppShell } from "@/hub/components/layout/AppShell";
import { CloudTalkPhoneDock } from "@/hub/features/cloudtalk/CloudTalkPhoneDock";
import { cloudtalkEnabled } from "@/config/cloudtalk";

const HubLoginPage = lazy(() => import("@/hub/pages/LoginPage"));
const ResetPasswordPage = lazy(() => import("@/hub/pages/ResetPasswordPage"));
const UnavailableToolPage = lazy(() => import("@/hub/pages/UnavailableToolPage"));
const HubHomePage = lazy(() => import("@/hub/pages/HubHomePage"));
const HubNotFoundPage = lazy(() => import("@/hub/pages/HubNotFoundPage"));
const WebsiteInquiriesPage = lazy(() => import("@/hub/features/inquiries/WebsiteInquiriesPage"));
const ProcessingQueuePage = lazy(() => import("@/hub/features/inbound-review/ProcessingQueuePage"));
const InboxReviewPage = lazy(() => import("@/hub/features/inbound-review/InboxReviewPage"));
const ConversationsPage = lazy(() => import("@/hub/pages/ConversationsPage"));
const ConversationDetailPage = lazy(() => import("@/hub/pages/ConversationDetailPage"));
const DeliveriesPage = lazy(() => import("@/hub/pages/DeliveriesPage"));
const CloudTalkActivityPage = lazy(() => import("@/hub/features/cloudtalk/CloudTalkActivityPage"));
const ClientsPage = lazy(() => import("@/hub/pages/ClientsPage"));
const EzyVetImportPage = lazy(() => import("./hub/features/imports/EzyVetImportPage").then(module => ({ default: module.EzyVetImportPage })));
const InventoryPage = lazy(() => import("./hub/features/inventory/InventoryPage").then(module => ({ default: module.InventoryPage })));
const ProceduresPage = lazy(() => import("./hub/features/procedures/ProceduresPage").then(module => ({ default: module.ProceduresPage })));
const RecordReviewScopeChooser = lazy(() => import("./hub/features/controlled-drugs/record-review/RecordReviewScopeChooser").then(module => ({ default: module.RecordReviewScopeChooser })));
const RecordReviewPage = lazy(() => import("./hub/features/controlled-drugs/record-review/RecordReviewPage").then(module => ({ default: module.RecordReviewPage })));
const NarcoticsLogPage = lazy(() => import("./hub/features/controlled-drugs/count/NarcoticsLogPage").then(module => ({ default: module.NarcoticsLogPage })));
const NarcoticsRegisterPage = lazy(() => import("./hub/features/controlled-drugs/register/RegisterPage").then(module => ({ default: module.RegisterPage })));
const NarcoticsRecoveryPage = lazy(() => import("./hub/features/controlled-drugs/recovery/RecoveryPage").then(module => ({ default: module.RecoveryPage })));
const NarcoticsOperationalBoundary = lazy(() => import("./hub/features/controlled-drugs/recovery/NarcoticsOperationalBoundary").then(module => ({ default: module.NarcoticsOperationalBoundary })));
const ControlledStockWitnessPage = lazy(() => import("./hub/features/controlled-drugs/witness/WitnessWorkspace"));
const NarcoticsAdministrationPage = lazy(() => import("./hub/features/controlled-drugs/administration/AdministrationPage").then(module => ({ default: module.AdministrationPage })));
const OutboxRetryPage = lazy(() => import("@/hub/features/outbox-retry/OutboxRetryPage"));
const OperationsPage = lazy(() => import("@/hub/features/operations/OperationsPage"));
const RecordsRequestsPage = lazy(() => import("@/hub/features/records-requests/RecordsRequestsPage").then(module => ({ default: module.RecordsRequestsPage })));
const CareRemindersPage = lazy(() => import("@/hub/features/care-reminders/CareRemindersPage").then(module => ({ default: module.CareRemindersPage })));
const SchedulePage = lazy(() => import("./hub/features/scheduling/SchedulePage"));
const OperationalTaskTemplatesPage = lazy(() => import("./hub/features/daily-tasks/OperationalTaskTemplatesPage"));
const DailyTasksPage = lazy(() => import("./hub/features/daily-tasks/DailyTasksPanel"));
const FormLibraryPage = lazy(() => import("./hub/features/form-library/FormLibraryPage").then(module => ({ default: module.FormLibraryPage })));
const AppointmentCatalogPage = lazy(() => import("./hub/features/scheduling/AppointmentCatalogPage"));
const PatientPage = lazy(() => import("@/hub/features/patients/PatientPage"));
const ClientProfilePage = lazy(() => import("@/hub/pages/ClientProfilePage"));
const AdminStaffPage = lazy(() => import("@/hub/pages/AdminStaffPage"));
const AdminDashboardPage = lazy(() => import("@/hub/pages/AdminDashboardPage"));
const ClinicSettingsPage = lazy(() => import("@/hub/features/clinic-settings/ClinicSettingsPage"));
const SettingsPage = lazy(() => import("@/hub/pages/SettingsPage"));
const PayrollPage = lazy(() => import("@/hub/features/payroll/PayrollPage"));
const PayrollSetupPage = lazy(() => import("@/hub/features/payroll/setup/SetupPage"));
const PeoplePayPage = lazy(() => import("@/hub/features/payroll/setup/PeoplePayPage"));
const MyPayDetailsPage = lazy(() => import("@/hub/features/payroll/setup/MyPayDetailsPage"));
const ContractorsPage = lazy(() => import("@/hub/features/payroll/setup/ContractorsPage"));
const FinishRunPage = lazy(() => import("@/hub/features/payroll/run/FinishRunPage"));
const ApprovePage = lazy(() => import("@/hub/features/payroll/run/ApprovePage"));
const MorePayPage = lazy(() => import("@/hub/features/payroll/run/MorePayPage"));
const MyPaystubsPage = lazy(() => import("@/hub/features/payroll/stubs/MyPaystubsPage"));
const RunPaystubsPage = lazy(() => import("@/hub/features/payroll/stubs/RunPaystubsPage"));
const PayrollYearPage = lazy(() => import("@/hub/features/payroll/year/YearPage"));
const PayrollDuePage = lazy(() => import("@/hub/features/payroll/due/DuePage"));
const FilingsPage = lazy(() => import("@/hub/features/payroll/filings/FilingsPage"));
const BooksPage = lazy(() => import("@/hub/features/payroll/books/BooksPage"));
const AccountantAccessPage = lazy(() => import("@/hub/features/payroll/audit/AccessPage"));
const AccountantGate = lazy(() => import("@/hub/features/account/AccountantGate"));
const TwoStepPage = lazy(() => import("@/hub/features/account/TwoStepPage"));
const PeoplePage = lazy(() => import("@/hub/features/workforce/PeoplePage"));
const WorkforcePage = lazy(() => import("@/hub/features/workforce/WorkforcePage"));
const TimeClockPage = lazy(() => import("@/hub/pages/TimeClockPage"));
const TemplatesPage = lazy(() => import("@/hub/pages/TemplatesPage"));
const MyTimePage = lazy(() => import("@/hub/pages/MyTimePage"));
const TicketsPage = lazy(() => import("@/hub/pages/TicketsPage"));
const TicketDetailPage = lazy(() => import("@/hub/pages/TicketDetailPage"));
const RefillsPage = lazy(() => import("@/hub/pages/RefillsPage"));
const PharmacyPage = lazy(() => import("./hub/features/pharmacy/PharmacyPage"));
const WhogotSourcePage = lazy(() => import("@/hub/features/whogot/WhogotSourcePage"));
const WhogotPage = lazy(() => import("@/hub/features/whogot/WhogotPage"));
const PatientsPage = lazy(() => import("@/hub/pages/PatientsPage"));

function HubLoader() {
  return (
    <div className="flex h-[50vh] items-center justify-center">
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
    </div>
  );
}

const queryClient = new QueryClient();

function RootShell() {
  return <><HubTheme /><ClinicDetailsLoader /><ScrollToTop /><Suspense fallback={<HubLoader />}><Outlet /></Suspense>{cloudtalkEnabled && <CloudTalkPhoneDock />}</>;
}

// Data-router navigation supports the clinical editor's unsaved-change blocker,
// including back/forward navigation, while retaining the existing route tree.
const router = createBrowserRouter(createRoutesFromElements(
  <Route element={<RootShell />}>
              {/* Marketing site routes */}
              <Route path="/" element={<MarketingErrorBoundary><Index /></MarketingErrorBoundary>} />
              <Route path="/experience" element={<MarketingErrorBoundary><Experience /></MarketingErrorBoundary>} />
              <Route path="/services" element={<MarketingErrorBoundary><Services /></MarketingErrorBoundary>} />
              <Route path="/services/wellness" element={<MarketingErrorBoundary><WellnessCare /></MarketingErrorBoundary>} />
              <Route path="/services/senior-care" element={<MarketingErrorBoundary><SeniorCare /></MarketingErrorBoundary>} />
              <Route path="/services/laser-therapy" element={<MarketingErrorBoundary><LaserTherapy /></MarketingErrorBoundary>} />
              <Route path="/services/surgery" element={<MarketingErrorBoundary><Surgery /></MarketingErrorBoundary>} />
              <Route path="/services/diagnostics" element={<MarketingErrorBoundary><Diagnostics /></MarketingErrorBoundary>} />
              <Route path="/services/illness-care" element={<MarketingErrorBoundary><IllnessCare /></MarketingErrorBoundary>} />
              <Route path="/services/vaccinations" element={<MarketingErrorBoundary><Vaccinations /></MarketingErrorBoundary>} />
              <Route path="/about" element={<MarketingErrorBoundary><About /></MarketingErrorBoundary>} />
              <Route path="/contact" element={<MarketingErrorBoundary><Contact /></MarketingErrorBoundary>} />
              <Route path="/payment-options" element={<MarketingErrorBoundary><PaymentOptions /></MarketingErrorBoundary>} />
              <Route path="/privacy" element={<MarketingErrorBoundary><Privacy /></MarketingErrorBoundary>} />
              <Route path="/terms" element={<MarketingErrorBoundary><Terms /></MarketingErrorBoundary>} />

              {/* Hub public routes */}
              <Route path="/hub/login" element={<HubLoginPage />} />
              <Route path="/hub/reset-password" element={<ResetPasswordPage />} />

              {/* Signed in, staff or not: two-step sign-in, and the outside accountant's read-only view. */}
              <Route element={<SignedInShell />}>
                <Route path="/hub/account/two-step" element={<TwoStepPage />} />
              </Route>
              <Route element={<SignedInShell bare />}>
                <Route path="/hub/team/payroll/accountant" element={<AccountantGate />} />
              </Route>

              {/* Hub protected routes */}
              <Route element={<ProtectedRoute />}>
                <Route element={<AppShell />}>
                  <Route path="/hub" element={<HubHomePage />} />
                  <Route path="/hub/inquiries" element={<WebsiteInquiriesPage />} />
                  <Route path="/hub/contact-submissions" element={<Navigate to="/hub/inquiries" replace />} />
                  <Route path="/hub/chats" element={<ConversationsPage />} />
                  <Route path="/hub/inbox/review" element={<InboxReviewPage />} />
                  <Route path="/hub/inbox/processing" element={<ProcessingQueuePage />} />
                  <Route path="/hub/conversation/:id" element={<ConversationDetailPage />} />
                  <Route path="/hub/schedule" element={<SchedulePage />} />
          <Route path="/hub/tools/task-templates" element={<OperationalTaskTemplatesPage />} />
          <Route path="/hub/tasks" element={<DailyTasksPage />} />
                  <Route path="/hub/tools/form-library" element={<FormLibraryPage />} />
                  <Route path="/hub/tools/appointment-catalog" element={<AppointmentCatalogPage />} />
                  <Route path="/hub/appointments" element={<Navigate to="/hub/schedule" replace />} />
                  <Route path="/hub/deliveries" element={<DeliveriesPage />} />
                  <Route path="/hub/inventory" element={<InventoryPage />} />
                  <Route path="/hub/procedures" element={<ProceduresPage />} />
                  <Route path="/hub/inventory/narcotics/recovery/*" element={<NarcoticsRecoveryPage />} />
                  <Route path="/hub/inventory/narcotics/reports/*" element={<NarcoticsRegisterPage />} />
                  <Route element={<NarcoticsOperationalBoundary />}>
                  <Route path="/hub/inventory/narcotics/records" element={<RecordReviewScopeChooser />} />
                  <Route path="/hub/inventory/narcotics/records/:productId/exceptions" element={<RecordReviewPage exceptions />} />
                  <Route path="/hub/inventory/narcotics" element={<NarcoticsLogPage />} />
                  <Route path="/hub/inventory/narcotics/setup" element={<NarcoticsAdministrationPage />} />
                  <Route path="/hub/inventory/narcotics/witness" element={<ControlledStockWitnessPage />} />
                  <Route path="/hub/inventory/narcotics/:productId/:siteId" element={<NarcoticsLogPage />} />
                  <Route path="/hub/inventory/narcotics/:productId/:siteId/settings" element={<NarcoticsLogPage view="settings" />} />
                  <Route path="/hub/inventory/narcotics/:productId/:siteId/records/:eventKind" element={<RecordReviewPage />} />
                  <Route path="/hub/inventory/narcotics/:productId/:siteId/corrections" element={<NarcoticsLogPage view="corrections" />} />
                  </Route>
                  <Route path="/hub/clients" element={<ClientsPage />} />
                  <Route path="/hub/whogot/source/:eventType/:id" element={<WhogotSourcePage />} />
                  <Route path="/hub/whogot" element={<WhogotPage />} />
                  <Route path="/hub/patients" element={<PatientsPage />} />
                  <Route path="/hub/client/:id" element={<ClientProfilePage />} />
                  <Route path="/hub/patient/:id" element={<PatientPage />} />
                  <Route path="/hub/tickets" element={<TicketsPage />} />
                  <Route path="/hub/ticket/:id" element={<TicketDetailPage />} />
                  <Route path="/hub/call" element={cloudtalkEnabled ? <CloudTalkActivityPage /> : <UnavailableToolPage />} />
                  <Route path="/hub/voicemails" element={cloudtalkEnabled ? <CloudTalkActivityPage voicemailOnly /> : <UnavailableToolPage />} />
                  <Route path="/hub/settings" element={<SettingsPage />} />
                  <Route path="/hub/clinic-settings" element={<ClinicSettingsPage />} />
                  <Route path="/hub/time" element={<TimeClockPage />} />
                  <Route path="/hub/team/time-off" element={<WorkforcePage />} />
                  <Route path="/hub/team/people" element={<PeoplePage />} />
                  <Route path="/hub/team/payroll" element={<PayrollPage />} />
                  <Route element={<TwoStepLayout />}>
                    <Route path="/hub/team/payroll/setup" element={<PayrollSetupPage />} />
                    <Route path="/hub/team/payroll/people-setup" element={<PeoplePayPage />} />
                    <Route path="/hub/team/payroll/my-details" element={<MyPayDetailsPage />} />
                    <Route path="/hub/team/payroll/contractors" element={<ContractorsPage />} />
                    <Route path="/hub/team/payroll/run/:runId" element={<FinishRunPage />} />
                    <Route path="/hub/team/payroll/approve/:kind/:id" element={<ApprovePage />} />
                    <Route path="/hub/team/payroll/more" element={<MorePayPage />} />
                    <Route path="/hub/team/payroll/due" element={<PayrollDuePage />} />
                    <Route path="/hub/team/payroll/filings" element={<FilingsPage />} />
                    <Route path="/hub/team/payroll/books" element={<BooksPage />} />
                    <Route path="/hub/team/payroll/year/:year" element={<PayrollYearPage />} />
                    <Route path="/hub/team/payroll/accountant-access" element={<AccountantAccessPage />} />
                  </Route>
                  <Route path="/hub/team/payroll/paystubs" element={<MyPaystubsPage />} />
                  <Route path="/hub/team/payroll/run/:runId/paystubs" element={<RunPaystubsPage />} />
                  <Route path="/hub/timesheet" element={<MyTimePage />} />
                  <Route path="/hub/tools/record-requests" element={<RecordsRequestsPage />} />
                  <Route path="/hub/tools/record-requests/:id" element={<RecordsRequestsPage />} />
                  <Route path="/hub/tools/care-reminders" element={<CareRemindersPage />} />
                  <Route path="/hub/tools/templates" element={<TemplatesPage />} />
                  <Route path="/hub/tools/campaigns" element={<UnavailableToolPage />} />
                  <Route path="/hub/tools/surveys" element={<UnavailableToolPage />} />
                  <Route path="/hub/tools/alerts" element={<UnavailableToolPage />} />
                  <Route path="/hub/tools/refills" element={<RefillsPage />} />
                  <Route path="/hub/tools/pharmacies" element={<PharmacyPage />} />
                  {/* Unknown hub URL: keep the staff session and the shell, so a stale
                      bookmark never lands on the public marketing 404. */}
                  <Route path="/hub/*" element={<HubNotFoundPage />} />
                </Route>
              </Route>

              {/* Hub admin routes */}
              <Route element={<ProtectedRoute requiredRole="ADMIN" />}>
                <Route element={<AppShell />}>
                  <Route path="/hub/tools/ezyvet" element={<EzyVetImportPage />} />
                  <Route path="/hub/admin" element={<AdminDashboardPage />} />
                  <Route path="/hub/admin/operations" element={<OperationsPage />} />
                  <Route path="/hub/admin/outbox/:id?" element={<OutboxRetryPage />} />
                  <Route path="/hub/admin/import" element={<UnavailableToolPage />} />
                  <Route path="/hub/admin/staff" element={<AdminStaffPage />} />
                </Route>
              </Route>


              {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
              <Route path="*" element={<NotFound />} />
  </Route>
));

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <AuthProvider>
        <Toaster />
        <Sonner position="top-right" closeButton />
        <RouterProvider router={router} />
      </AuthProvider>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
