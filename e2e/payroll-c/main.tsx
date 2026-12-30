// Test-only page that mounts one payroll screen with the real sign-in and styles,
// so these screens can be checked before their routes are added to the app.
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "../../src/index.css";
import { AuthProvider } from "../../src/hub/contexts/AuthContext";
import { HubTheme } from "../../src/hub/components/layout/HubTheme";
import DuePage from "../../src/hub/features/payroll/due/DuePage";
import { DueSoon } from "../../src/hub/features/payroll/due/DueSoon";
import FilingsPage from "../../src/hub/features/payroll/filings/FilingsPage";
import BooksPage from "../../src/hub/features/payroll/books/BooksPage";
import AccountantGate from "../../src/hub/features/account/AccountantGate";
import { TwoStepLayout } from "../../src/hub/components/layout/TwoStepLayout";
import AccessPage from "../../src/hub/features/payroll/audit/AccessPage";

const screens = { due: DuePage, soon: DueSoon, filings: FilingsPage, books: BooksPage, accountant: AccountantGate, "accountant-access": AccessPage };
const name = new URLSearchParams(window.location.search).get("page") as keyof typeof screens;
const Screen = screens[name];
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[`/hub/team/payroll/${name}`]}>
      <AuthProvider>
        <HubTheme />
        {/* As in App.tsx: the accountant's view has its own gate, the home-page card sits alone. */}
        {name === "accountant" || name === "soon" ? <Screen /> : (
          <Routes><Route element={<TwoStepLayout />}><Route path="*" element={<Screen />} /></Route></Routes>
        )}
      </AuthProvider>
    </MemoryRouter>
  </QueryClientProvider>,
);
