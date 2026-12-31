/** Mounts the tax year screens and their ways in, for the mocked browser spec only. */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import "../../../src/index.css";
import { AuthProvider } from "../../../src/hub/contexts/AuthContext";
import { HubTheme } from "../../../src/hub/components/layout/HubTheme";
import AccountantGate from "../../../src/hub/features/account/AccountantGate";
import { TwoStepLayout } from "../../../src/hub/components/layout/TwoStepLayout";
import DuePage from "../../../src/hub/features/payroll/due/DuePage";
import { YearCheckRow, YearNotice } from "../../../src/hub/features/payroll/year/Entry";
import YearPage from "../../../src/hub/features/payroll/year/YearPage";

const start = new URLSearchParams(location.search).get("at") ?? "/hub/team/payroll/year/2027";
const screen = (path: string, element: JSX.Element) => ({ path: `/hub/team/payroll/${path}`, element: <><HubTheme />{element}</> });
// The same wrapping as App.tsx.
const router = createMemoryRouter(
  [
    { element: <TwoStepLayout />, children: [screen("year/:year", <YearPage />), screen("due", <DuePage />)] },
    screen("accountant", <AccountantGate />),
    screen("entry", <div><YearNotice /><ul><YearCheckRow /></ul></div>),
  ],
  { initialEntries: [start] },
);

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  </QueryClientProvider>,
);
