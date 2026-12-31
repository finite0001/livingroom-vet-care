// What the "Ready for <year>" screens show, arranged from the server's STATUS answer. Every rule about what is
// open, ready or signable is the server's; nothing is worked out from tax tables here.
import { z } from "zod";

const result = z.enum(["UNCHANGED", "UPDATED", "PROBLEM"]);
const signature = z.object({ name: z.string(), role: z.enum(["CLINIC", "OUTSIDE_ACCOUNTANT"]), signedOn: z.string(), tablesVersion: z.string() });

export const statusSchema = z.object({
  kind: z.literal("STATUS"),
  year: z.number(),
  tablesVersion: z.string().nullable(),
  status: z.object({ items: z.array(z.object({ code: z.string(), key: z.string().nullable(), sentence: z.string(), fix: z.string(), blocking: z.boolean() })) }),
  checklist: z.object({ opensOn: z.string() }),
  canSign: z.boolean(),
  signedOff: z.boolean(),
  entries: z.array(z.object({
    key: z.string(), name: z.string(), agency: z.string(), sourceUrl: z.string(), value: z.string(), checkKind: z.string(), yearly: z.boolean(), done: z.boolean(), todo: z.string().nullable(),
    review: z.object({ by: z.string(), on: z.string(), result, note: z.string() }).nullable(),
  })),
  signoffs: z.array(signature),
  voidedSignoffs: z.array(signature.extend({ reason: z.string() })),
  findings: z.array(z.object({ id: z.string(), key: z.string(), name: z.string(), year: z.number(), kind: z.enum(["NEW_YEAR_PUBLISHED", "TEXT_CHANGED", "CANNOT_CHECK"]), seenOn: z.string(), excerpt: z.string() })),
  watcherLastDeliveredOn: z.string().nullable(),
  clinic: z.object({
    federalDepositSchedule: z.enum(["MONTHLY", "SEMIWEEKLY"]).nullable(),
    famliHeadcount: z.object({ year: z.number(), employees: z.number() }).nullable(),
    depositScheduleConfirmed: z.boolean(),
    depositScheduleConfirmedBy: z.string().nullable(),
  }),
});
export type LawStatus = z.infer<typeof statusSchema>;

export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function buildView(s: LawStatus) {
  const { year, clinic, entries } = s;
  const items = s.status.items;
  const item = (code: string) => items.filter((i) => i.code === code);
  const tables = s.tablesVersion !== null;

  const open = entries.filter((e) => !e.done);
  const groups = [...new Set(open.map((e) => e.agency))].map((agency) => ({ agency, entries: open.filter((e) => e.agency === agency) }));
  const checked = entries.filter((e) => e.done && e.yearly);
  const watched = entries.filter((e) => e.done && !e.yearly && e.checkKind !== "MANUAL").length;

  // What the server counts as holding up a signature.
  const left = items.filter((i) => i.code !== "SIGNOFF" && (i.blocking || i.code === "FINDING")).length;
  const signed = s.signoffs.filter((x) => x.tablesVersion === s.tablesVersion);
  const ready = tables && left === 0 && s.signedOff;

  const headline = !tables
    ? `${year} tax numbers are not in the system yet`
    : ready
      ? `${year} is ready`
      : left > 0
        ? `${year} needs ${plural(left, "check")}`
        : `${year} needs ${plural(Math.max(1, 2 - signed.length), "sign-off")}`;

  /** Why this person cannot sign, or null when they can. */
  const signBlock = !tables
    ? `The developer has to add the ${year} tax numbers first.`
    : left > 0
      ? `Finish the ${plural(left, "open check")} first.`
      : !s.canSign
        ? "You already signed. A different person signs next."
        : null;

  const head = clinic.famliHeadcount?.year === year ? clinic.famliHeadcount.employees : null;
  return {
    year, opensOn: s.checklist.opensOn, tables, version: s.tablesVersion, headline, ready, left, signed, voided: s.voidedSignoffs,
    signBlock, signoffMissing: item("SIGNOFF")[0] ?? null,
    groups, openChecks: open.length, checked, watched, watcherLastDeliveredOn: s.watcherLastDeliveredOn, reviewed: entries.filter((e) => e.review),
    findings: s.findings.map((f) => ({ ...f, url: entries.find((e) => e.key === f.key)?.sourceUrl ?? null })),
    clinic: {
      rates: item("SUI_RATE")[0] ?? null,
      exempt: item("EXEMPT_W4"),
      deposit: item("DEPOSIT_SCHEDULE")[0] ?? null,
      schedule: clinic.federalDepositSchedule,
      confirmed: clinic.depositScheduleConfirmed,
      confirmedBy: clinic.depositScheduleConfirmedBy,
      headcount: head,
      headcountItem: item("FAMLI_HEADCOUNT")[0] ?? null,
      share: item("FAMLI_SHARE")[0] ?? null,
    },
  };
}
export type YearView = ReturnType<typeof buildView>;

/** The first year that needs someone, or null. A year with no tables is only asked about when it is coming. */
export function yearNeedingAction(views: YearView[], today: string): YearView | null {
  const thisYear = Number(today.slice(0, 4));
  return views.find((v) => !v.ready && today >= v.opensOn && (v.tables || v.year > thisYear)) ?? null;
}

/** The year named by a refusal for an unsigned year, or null for any other sentence. */
export function refusedYear(message: string): number | null {
  const found =
    /(\d{4}) tax tables have not been (?:reviewed|signed)/i.exec(message) ??
    /Ready for (\d{4})/i.exec(message) ??
    /there are no (\d{4}) tax tables/i.exec(message) ??
    /Payday (\d{4})-\d\d-\d\d cannot be run.*sign/i.exec(message);
  return found ? Number(found[1]) : null;
}
