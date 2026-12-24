import { capturePasswordSetupLink } from "./hub/lib/password-setup-link";
import { createRoot } from "react-dom/client";
import "./index.css";
import { paymentRoute, validPaymentAccess } from "./shared/payment-client";
import { bootstrapEstimateDecisionAccess } from "./shared/estimate-decision-public-api";
import { bootstrapProcedureAuthorizationAccess } from "./shared/ProcedureAuthorizationAccess";
import { bootstrapPrescriptionVerification } from "./shared/PrescriptionVerificationAccess";
import { practice } from "./config/practice";

// Strip private access before importing a page, staff auth or marketing.
const verificationAccess = bootstrapPrescriptionVerification(window, {
  baseUrl: import.meta.env.VITE_SUPABASE_URL,
  publishableKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
});
const authorizationAccess = !verificationAccess && bootstrapProcedureAuthorizationAccess(window);
const estimateAccess = !verificationAccess && bootstrapEstimateDecisionAccess(window);

const paymentAccess = !verificationAccess && paymentRoute(
  window.location.pathname,
  window.location.hash,
);
if (verificationAccess) {
  const referrer = document.createElement("meta");
  referrer.name = "referrer";
  referrer.content = "no-referrer";
  document.head.appendChild(referrer);
  const robots = document.querySelector<HTMLMetaElement>('meta[name="robots"]') ?? document.createElement("meta");
  robots.name = "robots";
  robots.content = "noindex, nofollow, noarchive";
  document.head.appendChild(robots);
  document.title = `Prescription verification · ${practice.name}`;
  void import("./shared/PrescriptionVerificationPage.tsx").then(
    ({ default: PrescriptionVerificationPage }) => {
      createRoot(document.getElementById("root")!).render(
        <PrescriptionVerificationPage access={verificationAccess} />,
      );
    },
  ).catch(() => {
    verificationAccess.retire();
    const message = document.createElement("p");
    message.setAttribute("role", "alert");
    message.textContent = "Verification unavailable. Contact the practice using an independently confirmed number.";
    document.getElementById("root")?.replaceChildren(message);
  });
} else if (authorizationAccess) {
  const referrer = document.createElement("meta");
  referrer.name = "referrer";
  referrer.content = "no-referrer";
  document.head.appendChild(referrer);
  const robots = document.createElement("meta");
  robots.name = "robots";
  robots.content = "noindex, nofollow, noarchive";
  document.head.appendChild(robots);
  document.title = `Visit forms · ${practice.name}`;
  void import("./shared/ProcedureAuthorizationPage.tsx").then(
    ({ default: ProcedureAuthorizationPage }) => {
      createRoot(document.getElementById("root")!).render(
        <ProcedureAuthorizationPage access={authorizationAccess} />,
      );
    },
  ).catch(() => {
    authorizationAccess.retire();
    const message = document.createElement("p");
    message.setAttribute("role", "alert");
    message.textContent = "We couldn’t open your visit forms. Reopen the original link or contact the practice.";
    document.getElementById("root")?.replaceChildren(message);
  });
} else if (estimateAccess) {
  const referrer = document.createElement("meta");
  referrer.name = "referrer";
  referrer.content = "no-referrer";
  document.head.appendChild(referrer);
  const robots = document.createElement("meta");
  robots.name = "robots";
  robots.content = "noindex, nofollow, noarchive";
  document.head.appendChild(robots);
  document.title = `Your estimate · ${practice.name}`;
  void import("./shared/EstimateDecisionPage.tsx").then(
    ({ default: EstimateDecisionPage }) => {
      createRoot(document.getElementById("root")!).render(
        <EstimateDecisionPage access={estimateAccess} />,
      );
    },
  ).catch(() => {
    estimateAccess.retire();
    const root = document.getElementById("root");
    if (root) {
      const message = document.createElement("p");
      message.setAttribute("role", "alert");
      message.textContent = "Your estimate could not be opened. Please reopen the original link or contact the practice.";
      root.replaceChildren(message);
    }
  });
} else if (paymentAccess) {
  if (!validPaymentAccess(paymentAccess)) paymentAccess.token = "";
  window.addEventListener(
    "pagehide",
    () => {
      paymentAccess.token = "";
    },
    { once: true },
  );
  window.addEventListener("hashchange", () => {
    paymentAccess.token = "";
    window.history.replaceState(null, "", window.location.pathname);
  });
  window.history.replaceState(null, "", window.location.pathname);
  const referrer = document.createElement("meta");
  referrer.name = "referrer";
  referrer.content = "no-referrer";
  document.head.appendChild(referrer);
  const robots = document.createElement("meta");
  robots.name = "robots";
  robots.content = "noindex, nofollow, noarchive";
  document.head.appendChild(robots);
  document.title = `Your payment · ${practice.name}`;
  void import("./shared/PaymentPage.tsx").then(({ default: PaymentPage }) => {
    createRoot(document.getElementById("root")!).render(
      <PaymentPage access={paymentAccess} />,
    );
  });
} else if (window.location.pathname.startsWith("/shared/")) {
  // Client capabilities stay outside the staff router, auth storage and marketing imports.
  const grantId = window.location.pathname.slice("/shared/".length);
  const token = window.location.hash.slice(1);
  window.history.replaceState(null, "", window.location.pathname);
  const referrer = document.createElement("meta");
  referrer.name = "referrer";
  referrer.content = "no-referrer";
  document.head.appendChild(referrer);
  document.title = `Your documents · ${practice.name}`;
  void import("./shared/SharedDocumentsPage.tsx").then(
    ({ default: SharedDocumentsPage }) => {
      createRoot(document.getElementById("root")!).render(
        <SharedDocumentsPage grantId={grantId} token={token} />,
      );
    },
  );
} else {
  capturePasswordSetupLink(window);
  void import("./App.tsx").then(({ default: App }) => {
    createRoot(document.getElementById("root")!).render(<App />);
  });
}
