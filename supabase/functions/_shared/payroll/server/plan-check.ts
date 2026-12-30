// A person looks at a plan in the browser, then saves it. The server works the
// plan out again. These compare the two, so what is stored is what was seen.

import type { Paystub } from "../contract.ts";
import { sha256Hex } from "../payments/index.ts";
import type { CanceledContractorPayment, ExpectedPlan } from "./api-types.ts";
import type { Body } from "./http.ts";
import { Refusal } from "./http.ts";
import { cents, day, digest, list, shape, ShapeError, uuid } from "./shape.ts";

const sum = (lines: { cents: number }[]) => lines.reduce((t, l) => t + l.cents, 0);
const dollars = (value: number) => `${value < 0 ? "-" : ""}$${Math.floor(Math.abs(value) / 100).toLocaleString("en-US")}.${String(Math.abs(value) % 100).padStart(2, "0")}`;

/** The same for contractor payments taken back. `staffId` holds the contractor's id. */
export function canceledSummary(payday: string, payments: CanceledContractorPayment[]): ExpectedPlan {
  const people = new Map<string, ExpectedPlan["people"][number]>();
  for (const p of payments) {
    const was = people.get(p.contractorId) ?? { staffId: p.contractorId, grossCents: 0, taxCents: 0, netCents: 0 };
    people.set(p.contractorId, { ...was, grossCents: was.grossCents - p.grossCents, taxCents: was.taxCents - p.backupWithholdingCents, netCents: was.netCents - p.netCents });
  }
  return { planHash: sha256Hex(new TextEncoder().encode(JSON.stringify([payday, payments]))), payday, people: [...people.values()] };
}

/** The figures of a plan, short enough to send back, and a hash of every line of every paystub. */
export function summaryOf(payday: string | null, records: { stub: Paystub }[]): ExpectedPlan {
  const people = new Map<string, ExpectedPlan["people"][number]>();
  for (const { stub: s } of records) {
    const was = people.get(s.staffId) ?? { staffId: s.staffId, grossCents: 0, taxCents: 0, netCents: 0 };
    people.set(s.staffId, { staffId: s.staffId, grossCents: was.grossCents + s.grossCents, taxCents: was.taxCents + sum(s.employeeTaxes) + sum(s.employerTaxes), netCents: was.netCents + s.netCents });
  }
  return { planHash: sha256Hex(new TextEncoder().encode(JSON.stringify([payday, records]))), payday: payday!, people: [...people.values()] };
}

const expected = shape<ExpectedPlan>({ planHash: digest, payday: day, people: list(shape<ExpectedPlan["people"][number]>({ staffId: uuid, grossCents: cents, taxCents: cents, netCents: cents })) });
export function expectedIn(body: Body): ExpectedPlan {
  try {
    return expected(body.expected, "expected");
  } catch (error) {
    if (error instanceof ShapeError) throw new Refusal(400, "BAD_REQUEST", "Look at the figures first, then save them.");
    throw error;
  }
}

/** Refuses when the figures on the screen are not the ones worked out now, naming each difference. */
export function requireSamePlan(seen: ExpectedPlan, now: ExpectedPlan): void {
  if (seen.planHash === now.planHash) return;
  const problems: { code: string; message: string; about: string | null }[] = [];
  if (seen.payday !== now.payday) problems.push({ code: "PAYDAY", message: `The payday is now ${now.payday}, not ${seen.payday}.`, about: null });
  for (const staffId of new Set([...seen.people, ...now.people].map((p) => p.staffId))) {
    const [a, b] = [seen, now].map((x) => x.people.find((p) => p.staffId === staffId));
    if (!a || !b) problems.push({ code: "PEOPLE", message: a ? "This person is no longer part of it." : "This person is now part of it too.", about: staffId });
    else for (const [key, name] of [["grossCents", "Gross pay"], ["taxCents", "Taxes"], ["netCents", "Take-home pay"]] as const) {
      if (a[key] !== b[key]) problems.push({ code: "AMOUNT", message: `${name} comes to ${dollars(b[key])}, not ${dollars(a[key])}.`, about: staffId });
    }
  }
  if (problems.length === 0) problems.push({ code: "LINES", message: "The totals are the same, but a line on a paystub is not.", about: null });
  throw new Refusal(409, "PLAN_CHANGED", "The figures are not the ones you saw, so nothing was saved. Look at the new ones, then save again.", problems);
}
