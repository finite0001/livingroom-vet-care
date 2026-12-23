import { z } from "zod";
import { formatDay, formatHours } from "./leave-model.ts";

const uuid = z.string().uuid();
const day = z.iso.date();

export const ptoSetupSchema = z.object({
  today: day,
  switch_on: day.nullable(),
  job_active: z.boolean().nullable(),
  state: z.object({
    active: z.boolean(),
    waiting_days: z.number().int().nullable(),
    last_run_at: z.iso.datetime({ offset: true }).nullable(),
    last_error: z.string().nullable(),
  }),
  allow_negative: z.boolean(),
  rules: z.array(
    z.object({
      effective_from: day,
      overtime: z.enum(["COUNT", "EXCLUDE", "WEEK_40"]),
      exempt: z.enum(["NORMAL_WEEK", "CLOCKED", "NONE"]).nullable(),
      version: z.number().int(),
    }),
  ),
  groups: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      rates: z.array(
        z.object({
          effective_from: day,
          hours_per_hour: z.number().positive(),
          cap_hours: z.number().positive().nullable(),
          version: z.number().int(),
        }),
      ),
    }),
  ),
  people: z.array(
    z.object({
      staff_id: uuid,
      name: z.string().nullable(),
      active: z.boolean(),
      enrolled_on: day.nullable(),
      employment_type: z
        .enum(["HOURLY", "SALARIED_NONEXEMPT", "SALARIED_EXEMPT", "OWNER"])
        .nullable(),
      assignments: z.array(
        z.object({
          effective_from: day,
          group_id: uuid.nullable(),
          part_time: z.boolean(),
          cap_hours: z.number().positive().nullable(),
          version: z.number().int(),
        }),
      ),
      rate: z.number().nullable(),
      cap: z.number().nullable(),
      gap: z
        .enum([
          "GROUP",
          "RULE",
          "EXEMPT",
          "RATE",
          "LIMIT",
          "PART_TIME_LIMIT",
          "NORMAL_WEEK",
        ])
        .nullable(),
      gap_from: day.nullable(),
      monthly_due: z.boolean().nullable(),
      available: z.number(),
      at_limit: z.boolean(),
      limit_since: day.nullable(),
      departure: z
        .object({ id: uuid, separated_on: day, booked_after: z.boolean() })
        .nullable(),
    }),
  ),
});
export interface PtoSetupData extends z.infer<typeof ptoSetupSchema> {}
export type PtoPerson = PtoSetupData["people"][number];
export type PtoGroup = PtoSetupData["groups"][number];

const limit = z
  .number()
  .positive("Enter a limit above 0 hours.")
  .max(10000)
  .nullable();
const version = z.number().int().positive().nullable();
export const ptoCommandSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("rule"),
    data: z.object({
      version: z.number().int().min(0),
      effective_from: day,
      overtime: z.enum(["COUNT", "EXCLUDE", "WEEK_40"], "Choose how overtime counts."),
      exempt: z.enum(["NORMAL_WEEK", "CLOCKED", "NONE"]).nullable(),
      allow_negative: z.boolean(),
    }),
  }),
  z.object({
    action: z.literal("waiting"),
    data: z.object({
      days: z
        .number()
        .int("Enter whole days.")
        .min(0, "Enter 0 or more days.")
        .max(366, "Enter at most 366 days.")
        .nullable(),
    }),
  }),
  z.object({
    action: z.literal("group"),
    data: z.object({
      group_id: uuid.nullable(),
      name: z.string().trim().min(1, "Enter a group name.").max(80),
    }),
  }),
  z.object({
    action: z.literal("rate"),
    data: z.object({
      group_id: uuid,
      effective_from: day,
      hours_per_hour: z
        .number()
        .positive("Enter the PTO hours earned per hour worked.")
        .max(1, "Nobody can earn more than 1 hour of PTO per hour worked."),
      cap_hours: limit,
      version,
    }),
  }),
  z.object({
    action: z.literal("assign"),
    data: z.object({
      staff_id: uuid,
      group_id: uuid.nullable(),
      effective_from: day,
      part_time: z.boolean(),
      cap_hours: limit,
      version,
    }),
  }),
  z.object({
    action: z.literal("payout"),
    data: z.object({
      separation_id: uuid,
      hours: z.number().positive("Enter the unused PTO hours paid."),
    }),
  }),
]);

/** The row in force on a day; rows arrive newest first. */
export function inForce<T extends { effective_from: string }>(
  rows: T[],
  on: string,
): T | undefined {
  return rows.find((r) => r.effective_from <= on);
}
/** The saved version of the row this date would replace, or null for a new row. */
export function versionOn(
  rows: { effective_from: string; version: number }[] | undefined,
  on: unknown,
): number | null {
  return rows?.find((r) => r.effective_from === on)?.version ?? null;
}
/** What full-time work earns in a year: 52 weeks of 40 hours. */
export function yearOfEarning(rate: number): number {
  return Math.round(rate * 2080 * 100) / 100;
}
/** Rule 2.17.2 names a limit of one year's worth or more, so a lower one deserves a check. */
export function limitBelowYear(rate: number, cap: number | null): boolean {
  return cap !== null && cap < yearOfEarning(rate);
}

export interface SetupNote {
  title: string;
  /** Names of the people or groups concerned; empty when it applies to the clinic. */
  names: string[];
}
const gapTitle: Record<
  Exclude<NonNullable<PtoPerson["gap"]>, "RULE" | "RATE" | "LIMIT">,
  string
> = {
  GROUP: "No PTO group",
  EXEMPT: "Salaried-exempt, and how exempt staff earn is not decided",
  PART_TIME_LIMIT: "Part-time without a personal limit",
  NORMAL_WEEK:
    "Normal weekly hours missing. Save them under Sick leave, even for 40 hours",
};
/** Everything still undecided, naming who is affected. Nobody earns by the hour until their own gaps are filled. */
export function setupNotes(d: PtoSetupData): SetupNote[] {
  const notes: SetupNote[] = [];
  const add = (title: string, names: string[]) => {
    if (names.length > 0) notes.push({ title, names });
  };
  const rule = d.rules[0];
  if (!rule)
    notes.push({
      title:
        "Switch date and how overtime counts. Until then PTO follows the monthly policy",
      names: [],
    });
  if (!rule?.exempt)
    notes.push({ title: "How salaried-exempt staff earn PTO", names: [] });
  if (d.state.waiting_days === null)
    notes.push({
      title: "Waiting period before PTO can be used. None applies for now",
      names: [],
    });
  add(
    "Groups without a rate",
    d.groups.filter((g) => g.rates.length === 0).map((g) => g.name),
  );
  add(
    "Groups without a limit",
    d.groups
      .filter((g) => g.rates.length > 0 && g.rates[0].cap_hours === null)
      .map((g) => g.name),
  );
  const staying = d.people.filter(
    (p) => p.active && !p.departure && p.employment_type !== "OWNER",
  );
  const names = (people: PtoPerson[]) => people.map((p) => p.name ?? "Staff");
  for (const [gap, title] of Object.entries(gapTitle))
    add(title, names(staying.filter((p) => p.gap === gap)));
  const current = (p: PtoPerson) => inForce(p.assignments, d.today);
  add(
    "In a PTO group but not enrolled in PTO",
    names(staying.filter((p) => !p.enrolled_on && current(p)?.group_id)),
  );
  add(
    "Employee type not set. Treated as hourly for now",
    names(staying.filter((p) => !p.employment_type && p.enrolled_on)),
  );
  add(
    "Monthly PTO before the switch is not posted yet. Choose “Run configured jobs now” below",
    names(staying.filter((p) => p.monthly_due)),
  );
  for (const p of staying)
    if (p.gap_from)
      add(
        `Hours from ${formatDay(p.gap_from)} are not earning PTO, because the group or rate starts later`,
        names([p]),
      );
  add(
    "No longer active. Record the last day under Sick leave",
    names(
      d.people.filter(
        (p) => !p.active && !p.departure && p.enrolled_on && p.available !== 0,
      ),
    ),
  );
  return notes;
}
/** One line on how a person earns, or null when a setup note already covers it. */
export function personTerms(d: PtoSetupData, p: PtoPerson): string | null {
  if (p.employment_type === "OWNER") return "Owner, does not earn PTO";
  const on = d.switch_on && d.switch_on > d.today ? d.switch_on : d.today;
  const a = inForce(p.assignments, on);
  if (!a) return null;
  if (!a.group_id) return "Does not earn PTO";
  const group = d.groups.find((g) => g.id === a.group_id)?.name ?? "PTO group";
  return [
    group,
    ...(a.part_time ? ["part-time"] : []),
    ...(p.rate !== null ? [`${p.rate} per hour worked`] : []),
    ...(p.cap !== null ? [`limit ${formatHours(p.cap)}`] : []),
  ].join(" · ");
}
