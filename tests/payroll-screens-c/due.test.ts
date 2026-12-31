import assert from "node:assert/strict";
import test from "node:test";
import { buildDue } from "../../supabase/functions/_shared/payroll/server/due.ts";
import { depositData, groupDue, howToPay } from "../../src/hub/features/payroll/due/model.ts";
import { paymentSetupSchema } from "../../src/hub/features/payroll/due/reads.ts";
import { dueFacts } from "../../e2e/payroll-c/due-facts.ts";

const pay = (over = {}, today = "2027-03-01") => buildDue(dueFacts(over), today).payments[0];

test("overdue comes first, then the next 14 days, then later; paid items move to history", () => {
  const due = buildDue(dueFacts(), "2027-03-01");
  const items = [...due.payments, ...due.filings];
  const groups = groupDue(items, "2027-03-01");
  assert.ok(groups.soon.some((i) => i.type === "PAY"));
  assert.ok(groups.later.some((i) => i.type === "FILE"));
  assert.ok(groupDue(items, "2027-04-01").overdue.some((i) => i.type === "PAY"));
});

test("a June deposit of $788.42 after a $349.06 credit is paid, not overdue", () => {
  const facts = dueFacts({ payday: "2027-06-04", returnPeriodEnd: "2027-06-30", cents: 113748, deposit: 78842, credit: 34906 });
  const due = buildDue(facts, "2027-07-20");
  const june = due.payments.find((p) => p.periodStart === "2027-06-01")!;
  assert.equal(june.done, true);
  assert.equal(june.outstandingCents, 0);
  assert.equal(june.creditCents, 34906);
  assert.ok(!groupDue(due.payments, "2027-07-20").overdue.length);
});

test("the recorded payment sends the tax split only when the whole tax was paid", () => {
  assert.ok("lines" in depositData(pay(), "ACH", " Synthetic ", "2027-03-01"));
  const credited = depositData(pay({ credit: 4000 }), "ACH", "Synthetic", "2027-03-01");
  assert.equal(credited.amount_cents, 6000);
  assert.equal("lines" in credited, false);
});

test("agency steps and the bank file appear only once confirmed", () => {
  const confirmed = (value: unknown, on: string | null = "2027-01-02") => ({ value, source: "Synthetic", confirmedOn: on });
  const setup = (on: string | null) =>
    paymentSetupSchema.parse({
      limits: null,
      agencies: [{
        agency: "IRS_941",
        method: "AGENCY_SITE",
        ach: null,
        site: {
          siteName: confirmed("Synthetic site"), siteUrl: confirmed("https://example.test"), taxTypeLabel: confirmed("Synthetic tax"),
          periodLabelStyle: confirmed("QUARTER"), steps: confirmed(["Open {site}", "Enter {amount}"], on),
        },
      }],
    });
  assert.equal(howToPay(pay(), setup(null), "2027-03-01").site, null);
  assert.deepEqual(howToPay(pay(), setup("2027-01-02"), "2027-03-01").site?.steps, ["Open Synthetic site", "Enter $100.00"]);
  assert.equal(howToPay(pay(), setup("2027-01-02"), "2027-03-01").bankFile, false);
});

test("payment setup drops agency bank numbers", () => {
  const field = { value: "123456789", source: "Synthetic", confirmedOn: "2027-01-02" };
  const names = ["routingNumber", "accountNumber", "accountType", "receivingName", "companyEntryDescription", "taxTypeCode", "txpLayout", "identificationKey"];
  const parsed = paymentSetupSchema.parse({ limits: null, agencies: [{ agency: "IRS_941", method: "ACH", site: null, ach: Object.fromEntries(names.map((n) => [n, field])) }] });
  assert.ok(!JSON.stringify(parsed).includes("123456789"));
});
