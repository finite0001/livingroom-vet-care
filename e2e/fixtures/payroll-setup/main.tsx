/** Mounts the payroll setup screens under their suggested routes, for the mocked browser spec only. */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import "../../../src/index.css";
import { AuthProvider } from "../../../src/hub/contexts/AuthContext";
import { HubTheme } from "../../../src/hub/components/layout/HubTheme";
import { TwoStepLayout } from "../../../src/hub/components/layout/TwoStepLayout";
import ContractorsPage from "../../../src/hub/features/payroll/setup/ContractorsPage";
import MyPayDetailsPage from "../../../src/hub/features/payroll/setup/MyPayDetailsPage";
import PeoplePayPage from "../../../src/hub/features/payroll/setup/PeoplePayPage";
import SetupPage from "../../../src/hub/features/payroll/setup/SetupPage";

const pages = [
  ["setup", <SetupPage key="s" />],
  ["people-setup", <PeoplePayPage key="p" />],
  ["my-details", <MyPayDetailsPage key="m" />],
  ["contractors", <ContractorsPage key="c" />],
] as const;
const start = new URLSearchParams(location.search).get("at") ?? "/hub/team/payroll/setup";
const router = createMemoryRouter(
  [
    { element: <TwoStepLayout />, children: pages.map(([path, element]) => ({ path: `/hub/team/payroll/${path}`, element: <><HubTheme />{element}</> })) },
    // Stands in for the authenticator setup page, where someone without one is led.
    { path: "/hub/account/two-step", element: <h1>Two-step setup page</h1> },
  ],
  { initialEntries: [start] },
);
Object.assign(window, { harnessRouter: router });

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  </QueryClientProvider>,
);
