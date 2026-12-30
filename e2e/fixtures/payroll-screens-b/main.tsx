/** Mounts the pay run and paystub screens under their suggested routes, for the mocked browser spec only. */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import "../../../src/index.css";
import { AuthProvider } from "../../../src/hub/contexts/AuthContext";
import { ProtectedRoute } from "../../../src/hub/components/layout/ProtectedRoute";
import { HubTheme } from "../../../src/hub/components/layout/HubTheme";
import { TwoStepLayout } from "../../../src/hub/components/layout/TwoStepLayout";
import ApprovePage from "../../../src/hub/features/payroll/run/ApprovePage";
import FinishRunPage from "../../../src/hub/features/payroll/run/FinishRunPage";
import MorePayPage from "../../../src/hub/features/payroll/run/MorePayPage";
import MyPaystubsPage from "../../../src/hub/features/payroll/stubs/MyPaystubsPage";
import RunPaystubsPage from "../../../src/hub/features/payroll/stubs/RunPaystubsPage";

const pages = [
  ["run/:runId", <FinishRunPage key="f" />],
  ["run/:runId/paystubs", <RunPaystubsPage key="r" />],
  ["approve/:kind/:id", <ApprovePage key="a" />],
  ["more", <MorePayPage key="m" />],
  ["paystubs", <MyPaystubsPage key="p" />],
] as const;
const start = new URLSearchParams(location.search).get("at") ?? "/hub/team/payroll/paystubs";
const screen = ([path, element]: (typeof pages)[number]) => ({ path: `/hub/team/payroll/${path}`, element: <><HubTheme />{element}</> });
const router = createMemoryRouter(
  [
    {
      element: <ProtectedRoute />,
      // As in App.tsx: the paystub screens save nothing, so they carry no two-step strip.
      children: [
        { element: <TwoStepLayout />, children: pages.filter(([path]) => !path.endsWith("paystubs")).map(screen) },
        ...pages.filter(([path]) => path.endsWith("paystubs")).map(screen),
      ],
    },
    // Stands in for the authenticator setup page, where someone without one is led.
    { path: "/hub/account/two-step", element: <h1>Two-step setup page</h1> },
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
