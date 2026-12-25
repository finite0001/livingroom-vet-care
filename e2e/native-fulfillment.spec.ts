import { upgradeReturnPrint } from "../tests/prescriptions/reconciliation-fixture";
import type { NativePrescriptionPrintV3 } from "../supabase/functions/_shared/native-dispense-returns";
import { replayNativeReturnQuantities } from "../supabase/functions/_shared/native-return-quantity-replay";
import { test, expect, type Page } from "@playwright/test";
import { openMore } from "./open-more";
import { unmanagedStockProbe } from "./helpers/unmanaged-stock";
import {
  actor,
  pet,
  client,
  time,
  hash,
  id,
  signed,
  initialUsage,
  head,
  target,
  dispenseContext,
  slot,
  usedUsage,
  dispense,
} from "../tests/prescriptions/fulfillment-fixture";
// Synthetic server intentionally models several closed RPC envelopes.
interface Row {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}
async function fixture(
  page: Page,
  existing = false,
  additionalRefills = 0,
  dvm = false,
) {
  const authorization = signed(),
    draft = {
      ...authorization.context.draft,
      status: "signed",
      authorization_id: authorization.id,
    };
  authorization.artifact.refills_authorized = additionalRefills;
  authorization.context.draft.fields.refills_authorized = additionalRefills;
  const state = {
    records: existing ? [dispense() as Row] : ([] as Row[]),
    slots: existing ? [slot() as Row] : ([] as Row[]),
    closures: [] as Row[],
    pickups: [] as Row[],
    receipts: new Map<string, Row>(),
    events: [] as Row[],
    calls: [] as Row[],
    lost: false,
    absent: false,
    wrongRecovery: false,
    wrongPrint: false,
    status: "active",
    printReads: 0,
  };
  const user = {
    id: actor,
    aud: "authenticated",
    role: "authenticated",
    email: "synthetic@example.test",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    created_at: time,
  };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: actor, session_id: "99999999-9999-4999-8999-999999999999", exp, role: "authenticated", aud: "authenticated" })).toString("base64url")}.synthetic`,
    refresh_token: "synthetic",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: exp,
    user,
  };
  await page.addInitScript(
    (s) => localStorage.setItem("sb-127-auth-token", JSON.stringify(s)),
    session,
  );
  const currentHead = () => ({
    ...head(),
    state: state.status,
    head_id: ["cancelled", "replaced"].includes(state.status) ? id(90) : null,
    head_version: ["cancelled", "replaced"].includes(state.status) ? 1 : 0,
  });
  const openSlot = () => state.slots.find((s) => s.state === "open") ?? null;
  const usage = () => {
    const open = openSlot(),
      unopened = additionalRefills + 1 - state.slots.length;
    return {
      ...initialUsage(),
      dispensed_quantity: state.slots
        .reduce((sum, s) => sum + Number(s.dispensed_quantity), 0)
        .toFixed(3),
      used_fill_slots: state.slots.length,
      remaining_quantity: (
        Number(open?.remaining_quantity ?? 0) +
        2.5 * unopened
      ).toFixed(3),
      forfeited_quantity: state.closures
        .reduce((sum, c) => sum + Number(c.forfeited_quantity), 0)
        .toFixed(3),
      unopened_fill_slots: unopened,
      open_slot: open
        ? {
            id: open.id,
            index: open.index,
            version: open.version,
            remaining_quantity: open.remaining_quantity,
          }
        : null,
      fulfillment_head: {
        event_id: state.closures[0]?.id ?? state.records[0]?.id ?? null,
        version: state.slots.reduce((sum, s) => sum + s.version, 0),
      },
    };
  };
  const status = () => ({
    authorization_id: authorization.id,
    authorization_hash: hash,
    checked_at: time,
    state: state.status,
    reason: state.status === "cancelled" ? "DVM cancellation" : state.status === "replaced" ? "DVM replacement" : null,
    replacement_id: state.status === "replaced" ? id(91) : null,
  });
  const preview = (input: Row) => {
    const c: Row = dispenseContext();
    c.target = structuredClone(input);
    c.slot = openSlot();
    c.previous_slot = c.slot ? null : (state.slots.at(-1) ?? null);
    c.signed_artifact = authorization.artifact;
    c.usage = usage();
    c.lots = input.allocations.map((a: Row) => ({
      ...c.lots[0],
      id: a.lot_id,
      lot_number: a.lot_id === id(3) ? "LOT-1" : "LOT-2",
      quantity: Number(a.quantity).toFixed(3),
    }));
    c.charge = {
      quantity: Number(input.quantity).toFixed(3),
      unit_price_cents: "100",
      amount_cents: String(Math.round(Number(input.quantity) * 100)),
      projected_invoice_total_cents: String(
        Math.round(Number(input.quantity) * 100),
      ),
    };
    return c;
  };
  await page.route("**/*", (r) =>
    new URL(r.request().url()).origin === test.info().project.use.baseURL!
      ? r.continue()
      : r.abort(),
  );
  await page.route("http://127.0.0.1:54321/**", async (r) => {
    const path = new URL(r.request().url()).pathname,
      name = path.split("/").at(-1);
    const input =
      r.request().method() === "POST" ? r.request().postDataJSON() : {};
    if (name === "probe_controlled_stock_intent_v1")
      return r.fulfill({ contentType: "application/json", body: unmanagedStockProbe(input, "80000000-0000-4000-8000-000000000001") });
    if (path === "/auth/v1/token") return r.fulfill({ json: session });
    if (path === "/auth/v1/user") return r.fulfill({ json: user });
    if (path === "/rest/v1/profiles")
      return r.fulfill({
        json: [
          {
            id: actor,
            first_name: "Staff",
            last_name: "Test",
            full_name: "Staff Test",
            is_active: true,
          },
        ],
      });
    if (path === "/rest/v1/user_roles")
      return r.fulfill({
        json: dvm ? [{ role: "STAFF" }, { role: "DVM" }] : [{ role: "STAFF" }],
      });
    if (path === "/rest/v1/pets")
      return r.fulfill({
        json: {
          id: pet,
          client_id: client,
          name: "Patient",
          species: "Canine",
          breed: null,
          dob: null,
          birth_date_precision: "unknown",
          color: null,
          microchip_id: null,
          sex: "unknown",
          neuter_status: "unknown",
          archived_at: null,
          deceased_at: null,
          weight_lbs: null,
          allergies: null,
          version: 1,
        },
      });
    if (path === "/rest/v1/clients")
      return r.fulfill({
        json: {
          id: client,
          full_name: "Household",
          housecall_address: "Reviewed address",
        },
      });
    if (path === "/rest/v1/billing_invoices")
      return r.fulfill({ json: [{ id: id(2), created_at: time }] });
    if (name === "list_native_prescribers")
      return r.fulfill({
        json: { version: 1, entries: [], has_more: false, next_after_id: null },
      });
    if (name === "list_native_prescription_drafts")
      return r.fulfill({
        json: {
          version: 1,
          pet_id: pet,
          drafts: [draft],
          has_more: false,
          next_cursor: null,
        },
      });
    if (name === "read_native_prescription_draft")
      return r.fulfill({ json: draft });
    if (name === "read_native_prescription_authorization")
      return r.fulfill({ json: authorization });
    if (name === "read_native_prescription_status")
      return r.fulfill({
        json: {
          version: 1,
          pet_id: pet,
          status: status(),
          head_id: currentHead().head_id,
          head_version: currentHead().head_version,
          usage: usage(),
        },
      });
    if (name === "list_native_prescription_events")
      return r.fulfill({
        json: {
          version: 1,
          pet_id: pet,
          authorization_id: authorization.id,
          events: state.events,
          has_more: false,
          next_cursor: null,
        },
      });
    if (name === "read_native_fulfillment")
      return r.fulfill({
        json: {
          version: 1,
          authorization: currentHead(),
          usage: usage(),
          open_slot: openSlot(),
        },
      });
    if (name === "list_native_fill_slots")
      return r.fulfill({
        json: {
          version: 1,
          authorization_id: authorization.id,
          pet_id: pet,
          slots: state.slots,
          has_more: false,
          next_index: null,
        },
      });
    const histories: Record<string, [string, Row[]]> = {
      list_native_dispenses: ["dispenses", state.records],
      list_native_slot_closures: ["closures", state.closures],
      list_native_pickups: ["pickups", state.pickups],
    };
    if (name && histories[name]) {
      const [key, values] = histories[name];
      return r.fulfill({
        json: {
          version: 1,
          authorization_id: authorization.id,
          pet_id: pet,
          [key]: values,
          has_more: false,
          next_cursor: null,
        },
      });
    }
    if (name === "inventory_lot_balances")
      return r.fulfill({
        json: [3, 9].map((n) => ({
          id: id(n),
          product_id: authorization.context.product!.id,
          product_name: "Stock medication",
          kind: "medication",
          unit: "tablet",
          active: true,
          lot_number: n === 3 ? "LOT-1" : "LOT-2",
          expires_on: "2026-09-16",
          location: "Clinic",
          balance: 10,
        })),
      });
    if (name === "preview_native_prescription_cancel")
      return r.fulfill({
        json: {
          version: 1,
          actor_id: actor,
          pet_id: pet,
          context: {
            version: 1,
            authorization,
            head: {
              id: null,
              version: 0,
              state: "active",
              reason: null,
              replacement_id: null,
            },
            patient_current: {
              id: pet,
              client_id: client,
              version: 1,
              archived_at: null,
              deceased_at: null,
            },
            prescriber: authorization.context.prescriber,
            alerts: authorization.context.alerts,
            usage: usage(),
          },
          context_hash: hash,
          observed_at: time,
        },
      });
    if (name === "cancel_native_prescription") {
      const event = {
        version: 1,
        id: input.p_id,
        authorization_id: authorization.id,
        authorization_hash: hash,
        pet_id: pet,
        action: "cancel",
        prior_event_id: null,
        event_version: 1,
        replacement_id: null,
        actor_id: actor,
        reason: input.p_request.reason,
        reviewed_context: {
          version: 1,
          authorization,
          head: {
            id: null,
            version: 0,
            state: "active",
            reason: null,
            replacement_id: null,
          },
          patient_current: {
            id: pet,
            client_id: client,
            version: 1,
            archived_at: null,
            deceased_at: null,
          },
          prescriber: authorization.context.prescriber,
          alerts: authorization.context.alerts,
          usage: usage(),
        },
        reviewed_context_hash: hash,
        reconciliation: null,
        record_hash: hash,
        created_at: time,
      };
      state.status = "cancelled";
      state.events = [event];
      state.calls.push({ name, ...input });
      return r.fulfill({
        json: {
          version: 1,
          id: input.p_id,
          actor_id: actor,
          operation: "cancel",
          pet_id: pet,
          request: input.p_request,
          request_hash: hash,
          result: event,
          created_at: time,
        },
      });
    }
    if (name === "preview_native_dispense")
      return r.fulfill({
        json: {
          version: 1,
          actor_id: actor,
          context: preview(input.p_target),
          context_hash: hash,
          observed_at: time,
        },
      });
    if (name === "preview_native_slot_close")
      return r.fulfill({
        json: {
          version: 1,
          actor_id: actor,
          context: {
            version: 1,
            authorization: currentHead(),
            slot: openSlot(),
            usage: usage(),
          },
          context_hash: hash,
          observed_at: time,
        },
      });
    if (name === "preview_native_pickup")
      return r.fulfill({
        json: {
          version: 1,
          actor_id: actor,
          context: {
            version: 1,
            authorization: currentHead(),
            dispense: state.records.find((d) => d.id === input.p_dispense_id),
            existing_pickup_id:
              state.pickups.find((p) => p.dispense_id === input.p_dispense_id)
                ?.id ?? null,
            refill: null,
          },
          context_hash: hash,
          observed_at: time,
        },
      });
    if (name === "recover_native_fulfillment_operation") {
      const saved = state.receipts.get(input.p_id);
      return r.fulfill({
        json: state.absent
          ? null
          : saved && state.wrongRecovery
            ? { ...saved, actor_id: client }
            : (saved ?? null),
      });
    }
    if (
      [
        "record_native_dispense",
        "close_native_fill_slot",
        "record_native_pickup",
      ].includes(name!)
    ) {
      state.calls.push({ name, ...input });
      if (state.receipts.has(input.p_id))
        return r.fulfill({ json: state.receipts.get(input.p_id) });
      const request = input.p_request;
      let result: Row, kind: string;
      if (name === "record_native_dispense") {
        kind = "dispense";
        const {
          expected_context_hash: _h,
          reason: _r,
          attest_alert_review: _a,
          attest_dispense_review: _d,
          ...t
        } = request;
        const c = preview(t),
          d: Row = dispense();
        Object.assign(d, {
          id: input.p_id,
          reason: request.reason,
          quantity: c.charge.quantity,
          slot_index: t.slot_index,
          slot_id: c.slot?.id ?? id(40 + t.slot_index),
          amount_cents: c.charge.amount_cents,
          reviewed_context: c,
          slot_version_before: c.slot?.version ?? null,
          slot_version_after: (c.slot?.version ?? 0) + 1,
          allocations: c.lots.map((l: Row, i: number) => ({
            lot_id: l.id,
            quantity: l.quantity,
            movement_id: id(30 + i),
          })),
        });
        d.artifact = {
          ...d.artifact,
          id: d.id,
          fill_index: d.slot_index,
          quantity: d.quantity,
          lots: c.lots.map((l: Row) => ({
            id: l.id,
            number: l.lot_number,
            expires_on: l.expires_on,
            quantity: l.quantity,
          })),
        };
        const total =
            Number(c.slot?.dispensed_quantity ?? 0) + Number(d.quantity),
          s = {
            ...slot(),
            id: d.slot_id,
            index: d.slot_index,
            version: d.slot_version_after,
            dispensed_quantity: total.toFixed(3),
            remaining_quantity: (2.5 - total).toFixed(3),
            state: total === 2.5 ? "closed" : "open",
            closure_kind: total === 2.5 ? "filled" : null,
            closed_by: total === 2.5 ? actor : null,
            closed_at: total === 2.5 ? time : null,
          };
        state.records.unshift(d);
        state.records.sort((a, b) => b.id.localeCompare(a.id));
        state.slots = [
          ...state.slots.filter((old) => old.index !== s.index),
          s,
        ].sort((a, b) => a.index - b.index);
        result = { dispense: d, slot: s, refill_event: null };
      } else if (name === "close_native_fill_slot") {
        kind = "close_slot";
        const before = structuredClone(openSlot()!);
        const after = {
          ...before,
          version: before.version + 1,
          remaining_quantity: "0.000",
          state: "closed",
          closure_kind: "forfeited",
          closed_by: actor,
          closed_at: time,
          close_reason: request.reason,
        };
        result = {
          version: 1,
          id: input.p_id,
          authorization_id: authorization.id,
          pet_id: pet,
          slot_id: before.id,
          actor_id: actor,
          reason: request.reason,
          forfeited_quantity: before.remaining_quantity,
          before,
          after,
          reviewed_context: {
            version: 1,
            authorization: currentHead(),
            slot: before,
            usage: usage(),
          },
          reviewed_context_hash: hash,
          created_at: time,
        };
        state.closures.unshift(result);
        state.slots = state.slots.map((s) => (s.id === after.id ? after : s));
      } else {
        kind = "pickup";
        result = {
          version: 1,
          id: input.p_id,
          authorization_id: authorization.id,
          pet_id: pet,
          dispense_id: request.dispense_id,
          actor_id: actor,
          recipient_name: request.recipient_name,
          recipient_relationship: request.recipient_relationship,
          reason: request.reason,
          reviewed_context: {
            version: 1,
            authorization: currentHead(),
            dispense: state.records.find((d) => d.id === request.dispense_id),
            existing_pickup_id: null,
            refill: null,
          },
          reviewed_context_hash: hash,
          refill_id: null,
          refill_event_id: null,
          picked_up_at: time,
        };
        state.pickups.unshift(result);
      }
      const saved = {
        version: 1,
        id: input.p_id,
        actor_id: actor,
        operation: kind,
        request,
        request_hash: hash,
        result,
        created_at: time,
      };
      state.receipts.set(input.p_id, saved);
      if (state.lost) {
        state.lost = false;
        return r.abort();
      }
      return r.fulfill({ json: saved });
    }
    if (name === "read_native_prescription_print_v4") {
      state.printReads++;
      const d = state.records.find((d) => d.id === input.p_dispense_id);
      return r.fulfill({
        json: upgradeReturnPrint({
          version: 3,
          return_summary: {
            version: 1,
            event_count: 0,
            affected_dispense_count: 0,
            heads_hash:
              "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
          },
          dispense_returns: d
            ? {
                version: 1,
                head: { event_id: null, version: 0, record_hash: null },
                events: [],
                allocations: d.artifact.lots
                  .map((l: Row, i: number) => ({
                    allocation_id: id(800 + i),
                    lot_id: l.id,
                    lot_number: l.number,
                    expires_on: l.expires_on,
                    dispensed_quantity: l.quantity,
                    returned_quantity: "0.000",
                    remaining_returnable_quantity: l.quantity,
                    held_quantity: "0.000",
                    disposed_quantity: "0.000",
                    restocked_quantity: "0.000",
                  }))
                  .sort((a: Row, b: Row) =>
                    a.allocation_id.localeCompare(b.allocation_id),
                  ),
              }
            : null,
          correction_summary: {
            version: 1,
            event_count: 0,
            affected_dispense_count: 0,
            heads_hash:
              "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
          },
          dispense_corrections: d
            ? {
                version: 1,
                head: { event_id: null, version: 0, record_hash: null },
                events: [],
                latest_pickup_amendment: null,
              }
            : null,
          original_pickup: null,
          prescription: authorization.artifact,
          status: status(),
          dispense: d
            ? {
                ...d.artifact,
                quantity: state.wrongPrint ? "99.000" : d.artifact.quantity,
              }
            : null,
        } as NativePrescriptionPrintV3),
      });
    }
    return r.fulfill({ json: [] });
  });
  await page.goto(`/hub/patient/${pet}?tab=medical`);
  await page
    .getByRole("button", { name: "Open prescription", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Dispensing and pickup" }),
  ).toContainText("dispensed from practice stock");
  return state;
}
async function prepare(page: Page, multi = false, quantity = "1") {
  await page
    .getByRole("button", { name: "Record a dispense", exact: true })
    .click();
  await page
    .getByLabel("Draft invoice for this client", { exact: true })
    .selectOption(id(2));
  await page
    .getByLabel("Total quantity to dispense", { exact: true })
    .fill(quantity);
  await page.getByLabel("Lot 1", { exact: true }).selectOption(id(3));
  await page
    .getByLabel("Quantity from lot 1", { exact: true })
    .fill(multi ? "0.5" : quantity);
  if (multi) {
    await page.getByRole("button", { name: "Add another lot" }).click();
    await page.getByLabel("Lot 2", { exact: true }).selectOption(id(9));
    await page.getByLabel("Quantity from lot 2", { exact: true }).fill("0.5");
  }
  await page
    .getByLabel("Reason for this entry", { exact: true })
    .fill("Reviewed dispense");
  await page
    .getByRole("button", { name: "Review before saving" })
    .click();
  await expect(
    page.getByRole("region", { name: "Check before saving" }),
  ).toContainText(`charge $${Number(quantity).toFixed(2)}`);
}
test("staff reviews multiple lots and exact invoice, records partial fill and prints frozen label", async ({
  page,
}) => {
  const s = await fixture(page);
  await prepare(page, true);
  await expect(
    page.getByRole("button", { name: "Save dispense" }),
  ).toBeDisabled();
  await page
    .getByRole("checkbox", {
      name: /I reviewed patient identity, signed directions/,
    })
    .check();
  await page.getByRole("button", { name: "Save dispense" }).click();
  await expect(
    page.getByRole("region", { name: "Dispensing and pickup" }),
  ).toContainText("First fill is partly dispensed, with 1.5 tablets left in it.");
  expect(s.calls).toHaveLength(1);
  expect(s.calls[0].p_request.allocations).toEqual([
    { lot_id: id(3), quantity: "0.5" },
    { lot_id: id(9), quantity: "0.5" },
  ]);
  await page
    .getByRole("button", { name: "Preview label", exact: true })
    .click();
  await expect(
    page
      .frameLocator('iframe[title="Dispensing label"]')
      .locator("body"),
  ).toContainText("LOT-2");
  expect(s.printReads).toBe(1);
});
test("lost dispense response locks competing patient work and recovers only original operation", async ({
  page,
}) => {
  const s = await fixture(page);
  await prepare(page);
  await page
    .getByRole("checkbox", {
      name: /I reviewed patient identity, signed directions/,
    })
    .check();
  s.lost = true;
  await page.getByRole("button", { name: "Save dispense" }).click();
  await expect(
    page.getByRole("button", {
      name: "Check whether it saved",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New prescription draft" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Refresh dispensing" }),
  ).toBeDisabled();
  await expect(
    page.getByLabel("Total quantity to dispense", { exact: true }),
  ).toBeDisabled();
  s.wrongRecovery = true;
  await page
    .getByRole("button", { name: "Check whether it saved", exact: true })
    .click();
  await expect(
    page.getByText("We could not check whether it saved.", { exact: false }),
  ).toBeVisible();
  s.wrongRecovery = false;
  s.absent = true;
  await page
    .getByRole("button", { name: "Check whether it saved", exact: true })
    .click();
  await page.getByRole("button", { name: "Send the same save again" }).click();
  await expect(
    page.getByRole("region", { name: "Dispensing and pickup" }),
  ).toContainText("First fill is partly dispensed, with 1.5 tablets left in it.");
  expect(s.calls).toHaveLength(2);
  expect(s.calls[1]).toEqual(s.calls[0]);
  expect(s.records).toHaveLength(1);
});
test("explicit forfeiture preserves partial history without another charge", async ({
  page,
}) => {
  const s = await fixture(page, true);
  await openMore(page, "the open fill");
  await page
    .getByRole("button", { name: "Close this fill early" })
    .click();
  await page
    .getByLabel("Reason for this entry", { exact: true })
    .fill("Owner declined remainder");
  await page
    .getByRole("button", { name: "Review before saving" })
    .click();
  await expect(
    page.getByRole("region", { name: "Check before saving" }),
  ).toContainText("give up the 1.5 tablets left. This is permanent.");
  await page
    .getByRole("checkbox", { name: /confirm permanently forfeiting/ })
    .check();
  await page
    .getByRole("button", { name: "Close fill for good" })
    .click();
  await expect(
    page.getByRole("region", { name: "Dispensing history" }),
  ).toContainText("1.5 tablets given up");
  expect(s.records).toHaveLength(1);
  expect(s.calls[0].name).toBe("close_native_fill_slot");
  await expect(
    page.getByRole("button", { name: "Record a dispense", exact: true }),
  ).toBeDisabled();
});
test("historical pickup reviews cancelled status and does not dispense or bill again", async ({
  page,
}) => {
  const s = await fixture(page, true);
  s.status = "cancelled";
  await page
    .getByRole("button", { name: "Refresh dispensing" })
    .click();
  await page
    .getByRole("button", { name: "Record pickup", exact: true })
    .click();
  await page.getByLabel("Who picked it up?", { exact: true }).fill("Alex");
  await page
    .getByLabel("Relationship to the client", { exact: true })
    .fill("Owner");
  await page
    .getByLabel("Reason for this entry", { exact: true })
    .fill("Handoff acknowledged");
  await page
    .getByRole("button", { name: "Review before saving" })
    .click();
  await expect(
    page.getByRole("region", { name: "Check before saving" }),
  ).toContainText("Cancelled");
  await page
    .getByRole("checkbox", { name: /confirm the actual handoff/ })
    .check();
  await page.getByRole("button", { name: "Save pickup" }).click();
  await expect(
    page.getByRole("region", { name: "Dispensing history" }),
  ).toContainText("Alex (Owner)");
  expect(s.records).toHaveLength(1);
  expect(s.calls.map((c) => c.name)).toEqual(["record_native_pickup"]);
});
test("changed print artifact cannot be substituted for selected dispense", async ({
  page,
}) => {
  const s = await fixture(page, true);
  s.wrongPrint = true;
  await page
    .getByRole("button", { name: "Preview label", exact: true })
    .click();
  await expect(
    page.getByText("The dispensing record could not load.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    page.locator('iframe[title="Dispensing label"]'),
  ).toHaveCount(0);
});
test("successive partials complete first slot before opening the next signed refill", async ({
  page,
}) => {
  const s = await fixture(page, false, 1);
  for (const quantity of ["1", "1.5", "1"]) {
    await prepare(page, false, quantity);
    await page
      .getByRole("checkbox", {
        name: /I reviewed patient identity, signed directions/,
      })
      .check();
    await page
      .getByRole("button", { name: "Save dispense" })
      .click();
    await expect(
      page.getByRole("button", { name: "Record a dispense", exact: true }),
    ).toBeEnabled();
  }
  expect(s.calls.map((c) => c.p_request.slot_index)).toEqual([0, 0, 1]);
  expect(s.calls.map((c) => c.p_request.expected_slot_version)).toEqual([
    null,
    1,
    null,
  ]);
  await expect(
    page.getByRole("region", { name: "Dispensing history" }),
  ).toContainText("First fill: complete");
  await expect(
    page.getByRole("region", { name: "Dispensing and pickup" }),
  ).toContainText("Refill 1 is partly dispensed, with 1.5 tablets left in it.");
});
test("unfinished fulfillment participates in patient route and browser unload guards", async ({
  page,
}) => {
  await fixture(page);
  await page
    .getByRole("button", { name: "Record a dispense", exact: true })
    .click();
  await page
    .getByLabel("Total quantity to dispense", { exact: true })
    .fill("1");
  const prevented = await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(true);
  await page.getByRole("link", { name: "Household", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: /Keep editing|Stay/i }).click();
  await expect(
    page.getByLabel("Total quantity to dispense", { exact: true }),
  ).toHaveValue("1");
});
test("same-screen cancellation invalidates dispensing status without a manual refresh", async ({
  page,
}) => {
  await fixture(page, false, 0, true);
  await expect(
    page.getByRole("button", { name: "Record a dispense", exact: true }),
  ).toBeEnabled();
  await openMore(page, "this prescription");
  await page
    .getByRole("button", { name: "Cancel prescription", exact: true })
    .click();
  await page
    .getByLabel("Clinical reason for cancellation", { exact: true })
    .fill("DVM cancellation");
  await page
    .getByRole("button", { name: "Review change" })
    .click();
  await page
    .getByRole("checkbox", { name: /I reviewed the exact order, reason/ })
    .check();
  await page
    .getByRole("button", { name: "Confirm cancellation" })
    .click();
  await expect(
    page.getByRole("region", { name: "Dispensing and pickup" }),
  ).toContainText("Cancelled");
  await expect(
    page.getByRole("button", { name: "Record a dispense", exact: true }),
  ).toBeDisabled();
});
test("confirmed dispense refreshes sibling authorization quantities automatically", async ({
  page,
}) => {
  await fixture(page);
  const lifecycle = page.getByRole("region", {
    name: "Status, copies and changes",
  });
  await expect(lifecycle).toContainText("Nothing dispensed from practice stock yet");
  await prepare(page);
  await page
    .getByRole("checkbox", {
      name: /I reviewed patient identity, signed directions/,
    })
    .check();
  await page.getByRole("button", { name: "Save dispense" }).click();
  await expect(lifecycle).toContainText("1 tablet dispensed from practice stock so far");
  await expect(lifecycle).toContainText(
    "1.5 tablets left on this prescription",
  );
});
test("re-review gets a concurrent partial slot version without discarding entered values", async ({
  page,
}) => {
  const state = await fixture(page);
  await page
    .getByRole("button", { name: "Record a dispense", exact: true })
    .click();
  await page
    .getByLabel("Draft invoice for this client", { exact: true })
    .selectOption(id(2));
  await page
    .getByLabel("Total quantity to dispense", { exact: true })
    .fill("0.5");
  await page.getByLabel("Lot 1", { exact: true }).selectOption(id(3));
  await page.getByLabel("Quantity from lot 1", { exact: true }).fill("0.5");
  await page
    .getByLabel("Reason for this entry", { exact: true })
    .fill("Retain my entered reason");
  state.records = [dispense()];
  state.slots = [slot()];
  await page
    .getByRole("button", { name: "Review before saving" })
    .click();
  await expect(
    page.getByRole("region", { name: "Check before saving" }),
  ).toContainText("Retain my entered reason");
  await page
    .getByRole("checkbox", {
      name: /I reviewed patient identity, signed directions/,
    })
    .check();
  await page.getByRole("button", { name: "Save dispense" }).click();
  await expect(
    page.getByRole("region", { name: "Dispensing and pickup" }),
  ).toContainText("First fill is partly dispensed, with 1 tablet left in it.");
  expect(state.calls[0].p_request.expected_slot_version).toBe(1);
  expect(state.calls[0].p_request.quantity).toBe("0.5");
});

async function correctionFixture(page: Page, pickup = false) {
  const state = await fixture(page, true);
  const d = state.records[0];
  const rows: Row[] = [],
    calls: Row[] = [];
  const receipts = new Map<string, Row>();
  const controls = {
    lost: false,
    absent: false,
    stale: false,
    observedAt: time,
  };
  const empty = { event_id: null, version: 0, record_hash: null };
  const context = () => ({
    version: 1,
    target: { authorization_id: signed().id, pet_id: pet, dispense_id: d.id },
    authorization_hash: hash,
    dispense_document_hash: hash,
    dispense_artifact_hash: hash,
    dispensed_at: d.dispensed_at,
    original_pickup: pickup
      ? {
          id: id(700),
          document_hash: hash,
          picked_up_at: time,
          recipient_name: "Original recipient",
          recipient_relationship: "Owner",
          actor_id: actor,
        }
      : null,
    head: rows.length
      ? {
          event_id: rows[0].id,
          version: rows[0].sequence,
          record_hash: rows[0].record_hash,
        }
      : empty,
    latest_pickup_amendment: rows.find((e) => e.kind === "pickup_amendment")
      ? {
          event_id: rows.find((e) => e.kind === "pickup_amendment")!.id,
          version: rows.find((e) => e.kind === "pickup_amendment")!.sequence,
          value: rows.find((e) => e.kind === "pickup_amendment")!
            .pickup_amendment,
        }
      : null,
  });
  await page.route("**/rest/v1/rpc/*native_dispense_correction*", async (r) => {
    const name = new URL(r.request().url()).pathname.split("/").at(-1),
      input = r.request().postDataJSON();
    if (name === "preview_native_dispense_correction")
      return r.fulfill({
        json: {
          version: 1,
          actor_id: actor,
          context: context(),
          context_hash: hash,
          observed_at: controls.observedAt,
        },
      });
    if (name === "read_native_dispense_corrections")
      return r.fulfill({
        json: { version: 1, context: context(), context_hash: hash },
      });
    if (name === "list_native_dispense_corrections")
      return r.fulfill({
        json: {
          version: 1,
          target: context().target,
          head: context().head,
          events: rows,
          next_before_version: null,
        },
      });
    if (name === "recover_native_dispense_correction")
      return r.fulfill({
        json: controls.absent ? null : (receipts.get(input.p_id) ?? null),
      });
    if (name === "append_native_dispense_correction") {
      calls.push(input);
      if (controls.stale)
        return r.fulfill({
          status: 409,
          json: { code: "PT409", message: "Review changed" },
        });
      if (receipts.has(input.p_id))
        return r.fulfill({ json: receipts.get(input.p_id) });
      const q = input.p_request,
        event = {
          version: 1,
          id: input.p_id,
          target: context().target,
          authorization_hash: hash,
          dispense_document_hash: hash,
          sequence: rows.length + 1,
          prior_event_id: context().head.event_id,
          prior_record_hash: context().head.record_hash,
          actor: {
            id: actor,
            name: "Synthetic staff",
            authority:
              q.kind === "clinical_annotation" ? "active_dvm" : "active_staff",
          },
          kind: q.kind,
          reason: q.reason,
          note: q.note,
          amends_event_id: q.amends_event_id,
          pickup_amendment: q.pickup_amendment,
          reviewed_context_hash: hash,
          created_at: controls.observedAt,
          record_hash: hash,
        };
      const receipt = {
        version: 1,
        id: input.p_id,
        actor_id: actor,
        request: q,
        request_hash: hash,
        result: event,
        created_at: controls.observedAt,
      };
      rows.unshift(event);
      receipts.set(input.p_id, receipt);
      if (controls.lost) {
        controls.lost = false;
        return r.abort();
      }
      return r.fulfill({ json: receipt });
    }
    return r.fallback();
  });
  await openMore(page, "First fill");
  await page
    .getByRole("button", {
      name: "Notes and corrections",
      exact: true,
    })
    .click();
  const panel = page.getByRole("region", {
    name: "Notes and corrections",
    exact: true,
  });
  await expect(
    panel.getByText("No notes yet.", { exact: true }),
  ).toBeVisible();
  return { state, rows, calls, controls, panel };
}
test("record annotation preserves original dispense and exact request through uncertain recovery", async ({
  page,
}) => {
  const f = await correctionFixture(page);
  const original = structuredClone(f.state.records);
  await f.panel
    .getByLabel("Reason for this note", { exact: true })
    .fill("Clarify original record");
  await f.panel
    .getByLabel("Note", { exact: true })
    .fill("Client-shareable correction facts");
  await expect(
    page.getByRole("button", { name: "Record a dispense", exact: true }),
  ).toBeDisabled();
  await f.panel
    .getByRole("button", { name: "Review before saving", exact: true })
    .click();
  await expect(
    f.panel.getByRole("button", {
      name: "Save note",
      exact: true,
    }),
  ).toBeDisabled();
  await f.panel
    .getByRole("checkbox", { name: /I reviewed the original record/ })
    .check();
  f.controls.lost = true;
  await f.panel
    .getByRole("button", { name: "Save note", exact: true })
    .click();
  await expect(
    f.panel.getByRole("button", {
      name: "Check whether it saved",
      exact: true,
    }),
  ).toBeEnabled();
  f.controls.absent = true;
  await f.panel
    .getByRole("button", { name: "Check whether it saved", exact: true })
    .click();
  f.controls.stale = true;
  await f.panel
    .getByRole("button", { name: "Send the same save again", exact: true })
    .click();
  await expect(
    f.panel.getByRole("button", {
      name: "Close notes and discard changes",
      exact: true,
    }),
  ).toBeDisabled();
  f.controls.absent = false;
  await f.panel
    .getByRole("button", { name: "Check whether it saved", exact: true })
    .click();
  await expect(
    f.panel.getByText("Your earlier save went through. Do not enter it again.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(f.calls[0]).toEqual(f.calls[1]);
  expect(f.rows).toHaveLength(1);
  expect(f.state.records).toEqual(original);
  await expect(
    f.panel.getByText("Client-shareable correction facts", { exact: true }),
  ).toBeVisible();
});
test("pickup amendment disputes acknowledgment without inventing a replacement handoff", async ({
  page,
}) => {
  const f = await correctionFixture(page, true);
  await f.panel
    .getByLabel("Kind of note", { exact: true })
    .selectOption("pickup_amendment");
  await f.panel
    .getByLabel("Reason for this note", { exact: true })
    .fill("Original acknowledgment inaccurate");
  await f.panel
    .getByLabel("Note", { exact: true })
    .fill("Actual handoff is not established");
  await f.panel
    .getByRole("button", { name: "Review before saving", exact: true })
    .click();
  await f.panel
    .getByRole("checkbox", { name: /I reviewed the original record/ })
    .check();
  await f.panel
    .getByRole("button", { name: "Save note", exact: true })
    .click();
  await expect(
    f.panel.getByText(
      /Latest pickup correction: The first pickup record was wrong\. Who has the medicine is not established\./,
    ),
  ).toBeVisible();
  expect(f.calls[0].p_request.pickup_amendment).toEqual({
    original_pickup_id: id(700),
    disposition: "recorded_in_error",
    handoff: null,
  });
  await expect(
    f.panel.getByText(/Original pickup: Original recipient/),
  ).toBeVisible();
});
test("corrected handoff requires explicit facts and preserves the original acknowledgment", async ({
  page,
}) => {
  const f = await correctionFixture(page, true);
  await f.panel
    .getByLabel("Kind of note", { exact: true })
    .selectOption("pickup_amendment");
  await f.panel
    .getByLabel("What was wrong?", { exact: true })
    .selectOption("corrected_handoff");
  await f.panel
    .getByLabel("Reason for this note", { exact: true })
    .fill("Correct recipient details");
  await f.panel
    .getByLabel("Note", { exact: true })
    .fill("Reviewed actual handoff facts");
  await f.panel
    .getByRole("button", { name: "Review before saving", exact: true })
    .click();
  await expect(f.panel.getByRole("alert")).toContainText(
    "Enter a pickup time after the medicine was dispensed",
  );
  await f.panel
    .getByLabel("Who really picked it up?", { exact: true })
    .fill("Correct recipient");
  await f.panel
    .getByLabel("Their relationship to the client", { exact: true })
    .fill("Authorized family member");
  // Browser timezone is explicit; preserve second precision inside the synthetic dispense instant.
  const local = await page.evaluate((t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}.124`;
  }, time);
  // Make preview observation one second later than the original for the corrected assertion.
  f.controls.observedAt = "2026-09-16T10:00:01Z";
  await f.panel.getByLabel(/Real pickup time/).fill(local);
  await f.panel
    .getByRole("button", { name: "Review before saving", exact: true })
    .click();
  await expect(
    f.panel.getByRole("region", { name: "Check before saving" }),
  ).toContainText("Correct recipient");
  await expect(
    f.panel.getByRole("button", {
      name: "Save note",
      exact: true,
    }),
  ).toBeDisabled();
  await f.panel
    .getByRole("checkbox", { name: /I reviewed the original record/ })
    .check();
  await f.panel
    .getByRole("button", { name: "Save note", exact: true })
    .click();
  await expect(
    f.panel.getByText(
      /Latest pickup correction: Picked up by Correct recipient, Sep 16, 2026/,
    ),
  ).toBeVisible();
  await expect(
    f.panel.getByText(/Original pickup: Original recipient/),
  ).toBeVisible();
  expect(f.calls[0].p_request.pickup_amendment.handoff.recipient_name).toBe(
    "Correct recipient",
  );
});

async function returnFixture(page: Page, eligible = false) {
  const state = await fixture(page, true, 0, eligible),
    d = state.records[0],
    allocation = id(800),
    rows: Row[] = [],
    calls: Row[] = [],
    receipts = new Map<string, Row>();
  const controls = { lost: false, absent: false };
  const policy = eligible
    ? {
        version: 1,
        enabled: true,
        review_reference: "Synthetic review",
        actor_id: actor,
        actor_name: "Synthetic DVM",
        reviewed_at: time,
        record_hash: hash,
      }
    : {
        version: 0,
        enabled: false,
        review_reference: null,
        actor_id: null,
        actor_name: null,
        reviewed_at: null,
        record_hash: null,
      };
  const total = (action: string) =>
      rows
        .filter((e) => e.action === action)
        .reduce((n, e) => n + Number(e.allocations[0].quantity), 0),
    q = (n: number) => n.toFixed(3);
  const head = () =>
    rows.length
      ? { event_id: rows[0].id, version: rows[0].sequence, record_hash: hash }
      : { event_id: null, version: 0, record_hash: null };
  const balance = () => ({
    allocation_id: allocation,
    lot_id: d.allocations[0].lot_id,
    lot_number: d.artifact.lots[0].number,
    expires_on: d.artifact.lots[0].expires_on,
    dispensed_quantity: d.quantity,
    returned_quantity: q(total("intake")),
    remaining_returnable_quantity: q(Number(d.quantity) - total("intake")),
    held_quantity: q(total("intake") - total("dispose") - total("restock")),
    disposed_quantity: q(total("dispose")),
    restocked_quantity: q(total("restock")),
  });
  const target = {
    authorization_id: d.authorization_id,
    pet_id: pet,
    dispense_id: d.id,
  };
  const intake = (id: string) => {
    const e = rows.find((e) => e.id === id);
    return e
      ? {
          id: e.id,
          sequence: e.sequence,
          custody: e.custody,
          package_condition: e.package_condition,
          storage_history: e.storage_history,
          allocations: [
            {
              allocation_id: allocation,
              lot_id: d.allocations[0].lot_id,
              quantity: e.allocations[0].quantity,
              held_quantity: balance().held_quantity,
              disposed_quantity: balance().disposed_quantity,
              restocked_quantity: balance().restocked_quantity,
            },
          ],
        }
      : null;
  };
  const discrepancies = {
    version: 1,
    head: { event_id: null, version: 0, record_hash: null },
    open_case_count: 0,
    held_lot_ids: [],
    cases: [],
  };
  const replay = () =>
    replayNativeReturnQuantities(
      [
        {
          allocation_id: allocation,
          lot_id: d.allocations[0].lot_id,
          quantity: d.quantity,
        },
      ],
      [...rows].reverse().map((e) => ({
        id: e.id,
        sequence: e.sequence,
        action: e.action,
        intake_id: e.intake_id,
        correction_target_id: null,
        allocations: e.allocations.map((a: Row) => ({
          allocation_id: a.allocation_id,
          lot_id: a.lot_id,
          quantity: a.quantity,
        })),
      })),
    );
  await page.route("**/rest/v1/rpc/*native*return*", async (r) => {
    const name = new URL(r.request().url()).pathname.split("/").at(-1),
      input = r.request().postDataJSON() ?? {};
    if (name === "read_native_dispense_returns_v2")
      return r.fulfill({
        json: {
          version: 2,
          target,
          authorization_hash: hash,
          dispense_document_hash: hash,
          dispensed_at: d.dispensed_at,
          head: head(),
          allocations: [balance()],
          replay: replay(),
          discrepancies,
        },
      });
    if (name === "list_native_dispense_returns_v2")
      return r.fulfill({
        json: {
          version: 2,
          target,
          head: head(),
          discrepancy_head: discrepancies.head,
          events: rows,
          next_before_version: null,
        },
      });
    if (name === "read_native_return_intake_v2")
      return r.fulfill({
        json: {
          version: 2,
          target,
          head: head(),
          discrepancy_head: discrepancies.head,
          intake: intake(input.p_intake_id),
        },
      });
    if (name === "read_native_return_policy")
      return r.fulfill({ json: policy });
    if (name === "preview_native_dispense_return_v2") {
      const intent = input.p_intent,
        restock = intent.action === "restock";
      const blockers =
        restock && !eligible
          ? [
              "policy_disabled",
              "dvm_required",
              "custody_not_retained",
              "package_not_sealed",
              "storage_not_controlled",
            ]
          : [];
      return r.fulfill({
        json: {
          version: 2,
          actor_id: actor,
          observed_at: time,
          context: {
            version: 2,
            target,
            authorization_hash: hash,
            dispense_document_hash: hash,
            dispensed_at: d.dispensed_at,
            head: head(),
            discrepancy_head: discrepancies.head,
            original_pickup: null,
            correction_head: { event_id: null, version: 0, record_hash: null },
            allocations: [balance()],
            replay: replay(),
            discrepancies,
            intake:
              intent.action === "intake" ? null : intake(intent.intake_id),
            stock_review: restock
              ? {
                  product: {
                    id: signed().context.draft.fields.product_id,
                    name: "Synthetic product",
                    unit: d.unit,
                    active: true,
                    version: 2,
                  },
                  lots: [
                    { lot_id: d.allocations[0].lot_id, balance: "10.000" },
                  ],
                  practice_date: "2026-09-16",
                }
              : null,
            policy: restock ? policy : null,
            intent,
          },
          context_hash: hash,
          allowed: !blockers.length,
          blockers,
        },
      });
    }
    if (name === "recover_native_dispense_return_v2")
      return r.fulfill({
        json: controls.absent ? null : (receipts.get(input.p_id) ?? null),
      });
    if (name === "record_native_dispense_return_v2") {
      calls.push(input);
      if (receipts.has(input.p_id))
        return r.fulfill({ json: receipts.get(input.p_id) });
      const i = input.p_request.intent,
        event = {
          version: 2,
          id: input.p_id,
          target,
          authorization_hash: hash,
          dispense_document_hash: hash,
          sequence: rows.length + 1,
          prior_event_id: head().event_id,
          prior_record_hash: head().record_hash,
          actor: {
            id: actor,
            name: "Synthetic staff",
            authority: i.action === "restock" ? "active_dvm" : "active_staff",
          },
          action: i.action,
          intake_id: i.intake_id,
          correction_target: null,
          discrepancy_id: null,
          physical_attestations: input.p_request.physical_attestations,
          allocations: i.allocations.map((a: Row) => ({
            ...a,
            quantity: q(Number(a.quantity)),
            lot_id: d.allocations[0].lot_id,
            movement_id: i.action === "restock" ? id(950) : null,
          })),
          custody: i.custody,
          package_condition: i.package_condition,
          storage_history: i.storage_history,
          reason: i.reason,
          note: i.note,
          policy: i.action === "restock" ? policy : null,
          reviewed_context_hash: hash,
          created_at: time,
          record_hash: hash,
        };
      rows.unshift(event);
      const receipt = {
        version: 2,
        id: input.p_id,
        actor_id: actor,
        request: input.p_request,
        request_hash: hash,
        result: event,
        created_at: time,
      };
      receipts.set(input.p_id, receipt);
      if (controls.lost) {
        controls.lost = false;
        return r.abort();
      }
      return r.fulfill({ json: receipt });
    }
    return r.fallback();
  });
  await openMore(page, "First fill");
  await page
    .getByRole("button", {
      name: "Returned medicine",
      exact: true,
    })
    .click();
  const panel = page.getByRole("region", {
    name: "Returned medicine",
    exact: true,
  });
  await expect(
    panel.getByRole("button", { name: "Review before saving", exact: true }),
  ).toBeEnabled();
  return {
    state,
    rows,
    calls,
    controls,
    panel,
    lot: d.artifact.lots[0].number,
  };
}
async function reviewReturn(
  f: Awaited<ReturnType<typeof returnFixture>>,
  quantity: string,
) {
  await f.panel
    .getByLabel(`Amount from lot ${f.lot}`, { exact: true })
    .fill(quantity);
  await f.panel
    .getByLabel("Reason for this return entry", { exact: true })
    .fill("Actual synthetic custody action");
  await f.panel
    .getByLabel("What happened to the medicine", { exact: true })
    .fill("Synthetic shareable custody facts");
  await f.panel
    .getByRole("button", { name: "Review before saving", exact: true })
    .click();
}
async function confirmReturn(f: Awaited<ReturnType<typeof returnFixture>>) {
  await f.panel
    .getByRole("checkbox", { name: /I verified the exact original lots/ })
    .check();
  await f.panel
    .getByRole("button", { name: "Save return entry", exact: true })
    .click();
}
test("physical intake recovers exact request then partial disposal preserves original and allowance", async ({
  page,
}) => {
  const f = await returnFixture(page),
    original = structuredClone(f.state.records);
  await reviewReturn(f, "0.750");
  await expect(
    f.panel.getByRole("button", {
      name: "Save return entry",
      exact: true,
    }),
  ).toBeDisabled();
  f.controls.lost = true;
  await confirmReturn(f);
  await expect(
    f.panel.getByRole("button", {
      name: "Check whether it saved",
      exact: true,
    }),
  ).toBeEnabled();
  f.controls.absent = true;
  await f.panel
    .getByRole("button", { name: "Check whether it saved", exact: true })
    .click();
  await f.panel
    .getByRole("button", { name: "Send the same save again", exact: true })
    .click();
  await expect(
    f.panel.getByText("Held at the clinic: 0.75 · disposed of: 0 · back in stock: 0", {
      exact: true,
    }),
  ).toBeVisible();
  expect(f.calls[0]).toEqual(f.calls[1]);
  expect(f.rows).toHaveLength(1);
  await f.panel
    .getByLabel("What happened?", { exact: true })
    .selectOption("dispose");
  await f.panel
    .getByLabel("Which return?", { exact: true })
    .selectOption(f.rows[0].id);
  await expect(
    f.panel.getByText(/up to 0\.75 tablet/),
  ).toBeVisible();
  await reviewReturn(f, "0.250");
  await confirmReturn(f);
  await expect(
    f.panel.getByText("Held at the clinic: 0.5 · disposed of: 0.25 · back in stock: 0", {
      exact: true,
    }),
  ).toBeVisible();
  expect(f.state.records).toEqual(original);
  expect(f.rows).toHaveLength(2);
  expect(f.rows[0].allocations[0].movement_id).toBeNull();
});
test("ineligible restock shows every known blocker and cannot confirm", async ({
  page,
}) => {
  const f = await returnFixture(page);
  await reviewReturn(f, "0.5");
  await confirmReturn(f);
  await expect(
    f.panel.getByText("Held at the clinic: 0.5 · disposed of: 0 · back in stock: 0", {
      exact: true,
    }),
  ).toBeVisible();
  await f.panel
    .getByLabel("What happened?", { exact: true })
    .selectOption("restock");
  await f.panel
    .getByLabel("Which return?", { exact: true })
    .selectOption(f.rows[0].id);
  await reviewReturn(f, "0.25");
  const review = f.panel.getByRole("region", {
    name: "Check before saving",
  });
  await expect(review.getByRole("listitem")).toHaveCount(5);
  await expect(review).toContainText("is turned off in Clinic settings");
  await expect(review).toContainText("Only a veterinarian can put medicine back in stock");
  await expect(review).toContainText("Controlled storage");
  await expect(
    f.panel.getByRole("button", {
      name: "Save return entry",
      exact: true,
    }),
  ).toHaveCount(0);
});
test("eligible restock requires separate DVM acknowledgment and consumes held quantity", async ({
  page,
}) => {
  const f = await returnFixture(page, true);
  await f.panel
    .getByLabel("Who had it before?", { exact: true })
    .selectOption("clinic_retained");
  await f.panel
    .getByLabel("Packaging condition", { exact: true })
    .selectOption("sealed_intact");
  await f.panel
    .getByLabel("Storage history", { exact: true })
    .selectOption("controlled");
  await reviewReturn(f, "0.5");
  await confirmReturn(f);
  await expect(
    f.panel.getByText("Held at the clinic: 0.5 · disposed of: 0 · back in stock: 0", {
      exact: true,
    }),
  ).toBeVisible();
  await f.panel
    .getByLabel("What happened?", { exact: true })
    .selectOption("restock");
  await f.panel
    .getByLabel("Which return?", { exact: true })
    .selectOption(f.rows[0].id);
  await reviewReturn(f, "0.25");
  await f.panel
    .getByRole("checkbox", { name: /I verified the exact original lots/ })
    .check();
  await expect(
    f.panel.getByRole("button", {
      name: "Save return entry",
      exact: true,
    }),
  ).toBeDisabled();
  await f.panel.getByRole("checkbox", { name: /As the reviewing DVM/ }).check();
  await f.panel
    .getByRole("button", { name: "Save return entry", exact: true })
    .click();
  await expect(
    f.panel.getByText("Held at the clinic: 0.25 · disposed of: 0 · back in stock: 0.25", {
      exact: true,
    }),
  ).toBeVisible();
  expect(f.rows[0].allocations[0].movement_id).toBe(id(950));
});
test("return policy is reachable in settings, defaults disabled and requires explicit ADMIN+DVM review", async ({
  page,
}) => {
  await fixture(page, true);
  await page.route("**/rest/v1/rpc/read_invoice_reminder_practice", (route) =>
    route.fulfill({ json: { actor_id: actor, policy: null, scheduler: { cron_active: false, last_run: null } } }),
  );
  await page.route("**/rest/v1/user_roles*", (r) =>
    r.fulfill({
      json: [{ role: "STAFF" }, { role: "ADMIN" }, { role: "DVM" }],
    }),
  );
  let policy: Row = {
    version: 0,
    enabled: false,
    review_reference: null,
    actor_id: null,
    actor_name: null,
    reviewed_at: null,
    record_hash: null,
  };
  const requests: Row[] = [];
  await page.route("**/rest/v1/rpc/*native_return_policy", (r) => {
    const name = new URL(r.request().url()).pathname.split("/").at(-1),
      input = r.request().postDataJSON() ?? {};
    if (name === "read_native_return_policy")
      return r.fulfill({ json: policy });
    if (name === "configure_native_return_policy") {
      requests.push(input);
      policy = {
        version: 1,
        enabled: input.p_request.enabled,
        review_reference: input.p_request.review_reference,
        actor_id: actor,
        actor_name: "Synthetic reviewing DVM administrator",
        reviewed_at: time,
        record_hash: hash,
      };
      return r.fulfill({
        json: {
          version: 1,
          id: input.p_id,
          actor_id: actor,
          request: input.p_request,
          request_hash: hash,
          result: policy,
          created_at: time,
        },
      });
    }
    return r.fulfill({ json: null });
  });
  await page.goto("/hub/settings");
  const panel = page.getByRole("region", {
    name: "Return to stock rules",
    exact: true,
  });
  await expect(panel).toContainText("Off · version 0", { timeout: 30000 });
  await expect(
    panel.getByRole("checkbox", {
      name: "Allow returned medicine back into stock, with strict checks",
      exact: true,
    }),
  ).not.toBeChecked();
  await panel
    .getByRole("checkbox", {
      name: "Allow returned medicine back into stock, with strict checks",
      exact: true,
    })
    .check();
  await panel
    .getByLabel("Where is this decision written down?", { exact: true })
    .fill("Synthetic explicit review; not clinical commissioning");
  await panel
    .getByRole("button", { name: "Review before saving", exact: true })
    .click();
  await expect(
    panel.getByRole("button", {
      name: "Save rules",
      exact: true,
    }),
  ).toBeDisabled();
  await panel
    .getByRole("checkbox", { name: /I reviewed the practice policy/ })
    .check();
  await panel
    .getByRole("button", { name: "Save rules", exact: true })
    .click();
  await expect(panel).toContainText(
    "On, with strict checks · version 1",
  );
  expect(requests[0].p_request.expected_version).toBe(0);
  expect(requests[0].p_request.attest_review).toBe(true);
});

test("the next step follows the record, rare actions stay under More, and IDs stay in Record details", async ({
  page,
}) => {
  await fixture(page, true);
  const region = page.getByRole("region", { name: "Dispensing and pickup" });
  await expect(
    region.getByRole("button", { name: /^Record pickup of / }),
  ).toBeVisible();
  // Rare actions are closed until asked for, and all of them are there when opened.
  const returns = region.getByRole("button", { name: "Returned medicine", exact: true });
  await expect(returns).toBeHidden();
  await openMore(region, "First fill");
  await expect(returns).toBeVisible();
  await expect(
    region.getByRole("button", { name: "Notes and corrections", exact: true }),
  ).toBeVisible();
  await expect(
    region.getByRole("button", { name: "Credits and refunds", exact: true }),
  ).toBeVisible();
  // Visible text holds no database reference, padded quantity or old jargon.
  await expect(
    page.getByRole("region", { name: "Status, copies and changes" }),
  ).toContainText("left on this prescription");
  const visible = await page.evaluate(() => {
    const words: string[] = [];
    for (const name of ["Signed prescription", "Dispensing and pickup", "Status, copies and changes"]) {
      const root = document.querySelector(`[aria-label="${name}"]`);
      if (!root) throw new Error(`${name} is missing`);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const parent = walker.currentNode.parentElement;
        const closed = parent?.closest("details:not([open])");
        if (parent && (!closed || parent.closest("summary")?.parentElement === closed)) words.push(walker.currentNode.textContent ?? "");
      }
    }
    return words.join(" ");
  });
  expect(visible).toContain("left on this prescription");
  expect(visible).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
  expect(visible).not.toMatch(/(?<![$\d.])\d+\.\d*0(?!\d)/);
  expect(visible).not.toMatch(/fill slot|mathematical|forfeit(?!ing)|native/i);
});
for (const state of ["expired", "replaced"] as const)
  test(`${state} prescription says why nothing more can be dispensed and fits a phone`, async ({
    page,
  }) => {
    const s = await fixture(page, true);
    s.status = state;
    await page.getByRole("button", { name: "Refresh dispensing" }).click();
    const region = page.getByRole("region", { name: "Dispensing and pickup" });
    await expect(region).toContainText("so what is left cannot be dispensed");
    await expect(
      region.getByRole("button", { name: "Record a dispense", exact: true }),
    ).toBeDisabled();
    await page.setViewportSize({ width: 390, height: 844 });
    for (const name of ["Signed prescription", "Dispensing and pickup", "Status, copies and changes"]) {
      const section = page.getByRole("region", { name });
      for (const button of await section.getByRole("button").all()) {
        if (await button.isVisible())
          expect((await button.boundingBox())!.height, await button.innerText()).toBeGreaterThanOrEqual(44);
      }
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
  });
