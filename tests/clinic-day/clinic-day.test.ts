import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import { endOfDayLines } from "../../src/hub/features/clinic-day/end-of-day-lines.ts";
import { stoppedBeforeSending } from "../../src/hub/features/communications/delivery-status.ts";
import { refreshConsent } from "../../src/hub/features/communications/refresh-consent.ts";
import { missingToSign } from "../../src/hub/features/clinical/editor-state.ts";
import { missingClientAddress } from "../../src/hub/features/prescriptions/sign-problem.ts";
import { patientRecordChanged } from "../../src/hub/features/patient-360/patient-record-changed.ts";
import { requestActionError, signoffMissing } from "../../src/hub/features/records-requests/request-action-error.ts";
import { printedQuantity, printedTime } from "../../supabase/functions/_shared/native-prescription-renderer.ts";
import { renderNativePrescriptionV4 } from "../../supabase/functions/_shared/native-return-reconciliation.ts";
import { reconciliationFixture } from "../prescriptions/reconciliation-fixture.ts";

const paths = { invoice: (id: string) => `/client/${id}`, notes: (id: string) => `/pet/${id}`, time: () => "8:00 AM" };
const quiet = {
  open_shift: null, draft_invoices: { count: 0, oldest: [] }, unpaid_invoices: { count: 0, oldest: [] },
  open_tickets: 0, unsigned_notes: { count: 0, oldest_pet_id: null }, records_requests: 0,
};
test("end of day lists only what is open, your own shift first", () => {
  assert.deepEqual(endOfDayLines(quiet, paths), { yours: [], practice: [] });
  const { yours, practice } = endOfDayLines({
    open_shift: { id: "s", clock_in_at: "2026-12-24T15:00:00Z" },
    draft_invoices: { count: 1, oldest: [{ id: "i", client_id: "c1", client_name: "Synthetic One" }] },
    unpaid_invoices: { count: 5, oldest: [{ id: "j", client_id: "c2", client_name: "Synthetic Two", amount_cents: "17500" }] },
    open_tickets: 2, unsigned_notes: { count: 1, oldest_pet_id: "p" }, records_requests: 1,
  }, paths);
  assert.deepEqual(yours.map((line) => line.text), ["You're still clocked in, since 8:00 AM."]);
  assert.deepEqual(practice.map((line) => line.text), ["1 note is not signed", "1 draft invoice", "5 unpaid invoices", "2 open tickets", "1 records request"]);
  assert.deepEqual(practice[2].links, [{ label: "Synthetic Two, $175.00", path: "/client/c2" }]);
});

test("labels print whole quantities, safe plurals and the Boulder date", () => {
  for (const [amount, unit, expected] of [
    ["20.000", "tablet", "20 tablets"], ["1.000", "tablet", "1 tablet"], ["1", "tablets", "1 tablet"], ["0.500", "tablet", "0.5 tablet"],
    ["1.5", "Tablet", "1.5 tablets"], ["2", "patch", "2 patches"], ["10.000", "mL", "10 mL"], ["100", "tablet", "100 tablets"], ["3.250", "test units", "3.25 test units"],
  ]) assert.equal(printedQuantity(amount, unit), expected);
  // 7:30 PM on December 24 in Boulder is already December 25 in UTC.
  assert.equal(printedTime("2026-12-25T02:30:00.123456+00:00"), "Dec 24, 2026, 7:30 PM Boulder time");
});

test("the current label uses them and leaves the recorded snapshot alone", () => {
  const value = reconciliationFixture(), before = structuredClone(value), html = renderNativePrescriptionV4(value);
  assert.deepEqual(value, before);
  assert.ok(html.includes("Boulder time"));
  assert.doesNotMatch(html, /<dd>\d{4}-\d{2}-\d{2}T/);
});

test("a stopped reminder never reads as sent, and a real failure keeps its own words", () => {
  for (const reason of ["recipient_suppressed", "reminder_source_or_recipient_ineligible", "invoice_reminder_superseded"])
    assert.match(stoppedBeforeSending(reason) ?? "", /^Not sent\./);
  for (const reason of ["provider_http_422", "", null, undefined]) assert.equal(stoppedBeforeSending(reason), null);
});

test("an incomplete note names what is missing in plain words", () => {
  assert.equal(missingToSign({ assessment: "a", plan: "b" }), null);
  assert.match(missingToSign({ assessment: " ", plan: "" }) ?? "", /Assessment and Plan/);
  assert.match(missingToSign({ assessment: "a", plan: "" }) ?? "", /Fill in Plan,/);
});

test("only the missing-address refusal offers the address link", () => {
  assert.equal(missingClientAddress({ code: "23514", message: "Household name and address required for signing" }), true);
  assert.equal(missingClientAddress({ code: "23514", message: "Prescription order has expired" }), false);
  assert.equal(missingClientAddress(null), false);
});

test("the shared refreshes reach refills, allowance, Home and who can be texted", async () => {
  for (const [refresh, keys] of [
    [patientRecordChanged, ["native-refills", "prescription-allowance", "today", "patient-360"]],
    [refreshConsent, ["sms-consent", "today", "saved-appointment-reminders", "website-inquiries"]],
  ] as const) {
    const cache = new QueryClient();
    for (const key of keys) cache.setQueryData([key, "scope"], 1);
    await refresh(cache);
    for (const key of keys) assert.equal(cache.getQueryState([key, "scope"])?.isInvalidated, true, key);
  }
});

test("a records release names the missing practice sign-off, not the person's account", () => {
  for (const message of ["Clinical acceptance of the release form and workflow is required before confirmation", "Clinical release acceptance is not active"])
    {
    assert.match(requestActionError({ code: "42501", message }), /practice has not signed off/);
    assert.equal(requestActionError({ code: "42501", message }), signoffMissing, "The screen adds the link for this exact message");
  }
  assert.match(requestActionError({ code: "42501", message: "Active staff access required" }), /Your current account/);
  assert.match(requestActionError({ code: "23514", message: "No eligible sources in the requested subset; no partial package was created" }), /nothing to send/);
});
