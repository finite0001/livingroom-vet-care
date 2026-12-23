import { z } from "zod";

const uuid = z.string().uuid();
const day = z.iso.date();
const kind = z.enum(["PTO", "SICK"]);

export const leaveEntrySchema = z.object({
  id: uuid,
  date: day,
  category: z.enum([
    "OPENING",
    "EARNED",
    "USED",
    "ADJUSTED",
    "LAPSED",
    "SEPARATION",
    "REHIRE",
  ]),
  hours: z.number().finite(),
  note: z.string(),
});
export const leaveAccountSchema = z.object({
  kind,
  enrolled_on: day,
  carried_over: z.number().finite(),
  earned: z.number().finite(),
  used: z.number().finite(),
  scheduled: z.number().finite(),
  other: z.number().finite(),
  available: z.number().finite(),
  entries: z.array(leaveEntrySchema),
});
export const leaveStatementSchema = z.object({
  staff_id: uuid,
  name: z.string().nullable(),
  year: z.number().int(),
  this_year: z.number().int(),
  today: day,
  can_manage: z.boolean(),
  staff: z.array(z.object({ id: uuid, name: z.string().nullable() })),
  sick: z
    .object({
      worked_per_hour: z.number().positive(),
      yearly_cap: z.number(),
      carryover_hours: z.number(),
      counted_hours: z.number(),
    })
    .nullable(),
  // Null until a manager sets the date PTO switches to hourly earning.
  pto: z
    .object({
      switch_on: day,
      group: z.string().nullable(),
      rate: z.number().nullable(),
      cap: z.number().nullable(),
      earns: z.boolean(),
      needs_setup: z.boolean(),
      normal_week: z.boolean(),
      overtime_counts: z.boolean(),
      week_40: z.boolean(),
      usable_from: day.nullable(),
      counted_hours: z.number(),
      at_limit: z.boolean(),
      limit_since: day.nullable(),
    })
    .nullable()
    .default(null),
  accounts: z.array(leaveAccountSchema),
});
export interface LeaveEntry extends z.infer<typeof leaveEntrySchema> {}
export interface LeaveAccount extends z.infer<typeof leaveAccountSchema> {}
export interface LeaveStatementData extends z.infer<
  typeof leaveStatementSchema
> {}

export const sickSetupSchema = z.object({
  today: day,
  job_active: z.boolean().nullable(),
  last_run_at: z.iso.datetime({ offset: true }).nullable(),
  allow_negative: z.boolean(),
  rules: z.array(
    z.object({
      effective_from: day,
      worked_per_hour: z.number(),
      yearly_cap: z.number(),
      carryover_hours: z.number(),
      version: z.number().int(),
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
      weekly_hours: z.number().nullable(),
      counted_hours: z.number(),
      available: z.number(),
      departure: z
        .object({
          id: uuid,
          separated_on: day,
          unused_hours: z.number(),
          paid_hours: z.number(),
          restore_by: day,
        })
        .nullable(),
    }),
  ),
  late_reductions: z.array(
    z.object({
      id: uuid,
      staff_id: uuid,
      first_day: day,
      last_day: day,
      hours: z.number(),
      posted_at: z.iso.datetime({ offset: true }),
    }),
  ),
});
export interface SickSetup extends z.infer<typeof sickSetupSchema> {}
export type SickPerson = SickSetup["people"][number];

export const sickCommandSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("rule"),
    data: z.object({
      version: z.number().int().min(0),
      effective_from: day.refine(
        (v) => v.endsWith("-01"),
        "Start the rule on the first day of a month.",
      ),
      worked_per_hour: z
        .number()
        .min(1, "Enter at least 1 hour worked.")
        .max(30, "Colorado requires at least 1 hour for every 30 worked."),
      yearly_cap: z
        .number()
        .min(48, "Colorado requires a yearly limit of at least 48 hours.")
        .max(1000),
      carryover_hours: z
        .number()
        .min(48, "Colorado requires at least 48 hours of carryover.")
        .max(1000),
      allow_negative: z.boolean(),
    }),
  }),
  z.object({
    action: z.literal("normal_hours"),
    data: z.object({
      staff_id: uuid,
      effective_on: day,
      weekly_hours: z
        .number()
        .positive("Enter the normal weekly hours.")
        .max(40, "Exempt staff earn on at most 40 hours a week."),
    }),
  }),
  z.object({
    action: z.literal("separate"),
    data: z.object({
      staff_id: uuid,
      separated_on: day,
      paid_hours: z.number().min(0, "Paid-out hours cannot be negative."),
    }),
  }),
  z.object({
    action: z.literal("rehire"),
    data: z.object({ separation_id: uuid, rehired_on: day }),
  }),
]);

export const leaveKindLabel = { PTO: "PTO", SICK: "Sick leave" } as const;
const categoryLabel: Record<LeaveEntry["category"], string> = {
  OPENING: "Opening balance",
  EARNED: "Earned",
  USED: "Used",
  ADJUSTED: "Adjustment",
  LAPSED: "Over the carryover limit",
  SEPARATION: "Employment ended",
  REHIRE: "Restored after rehire",
};
export function entryLabel(
  entry: Pick<LeaveEntry, "category" | "hours" | "date">,
  today: string,
): string {
  if (entry.category === "USED") {
    if (entry.hours > 0) return "Leave cancelled";
    return entry.date > today ? "Approved for later" : "Used";
  }
  if (entry.category === "EARNED" && entry.hours < 0)
    return "Earned, corrected";
  if (entry.category === "LAPSED" && entry.hours > 0)
    return "Carryover limit, corrected";
  return categoryLabel[entry.category];
}
/** At most two decimals, rounded down so a balance never looks larger than it is. */
export function formatHours(hours: number): string {
  // The nudge absorbs binary noise: 1.15 * 100 is 114.99999999999999.
  const value = Math.floor(hours * 100 + 1e-6) / 100;
  return `${value === 0 ? 0 : value} ${value === 1 ? "hour" : "hours"}`;
}
export function formatSigned(hours: number): string {
  return hours > 0 ? `+${formatHours(hours)}` : formatHours(hours);
}
export function formatDay(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${value}T12:00:00Z`));
}
/** The figures always add up to the available balance; a mismatch means the response is not trustworthy. */
export function addsUp(a: LeaveAccount): boolean {
  const total =
    a.carried_over + a.earned + a.other - a.used - a.scheduled - a.available;
  return Math.abs(total) < 0.001;
}
/** Year-end hours over the carryover limit, as a positive number, so they are not hidden inside other changes. */
export function lapsedHours(a: LeaveAccount): number {
  const total = a.entries
    .filter((e) => e.category === "LAPSED")
    .reduce((sum, e) => sum - e.hours, 0);
  return Math.round(total * 10000) / 10000;
}
/** What the employee still has to work for the next full hour, or null once the yearly limit is reached. */
export function sickProgress(
  sick: NonNullable<LeaveStatementData["sick"]>,
  earned: number,
): number | null {
  if (earned >= sick.yearly_cap) return null;
  const into = sick.counted_hours % sick.worked_per_hour;
  return sick.worked_per_hour - into;
}
/** How PTO is earned, in plain sentences for the employee. Empty while PTO follows the monthly policy. */
export function ptoSentences(
  statement: Pick<LeaveStatementData, "pto" | "today" | "year" | "this_year">,
): string[] {
  const { pto, today } = statement;
  if (!pto) return [];
  const later = pto.switch_on > today;
  const start = later ? `From ${formatDay(pto.switch_on)}, ` : "";
  if (pto.needs_setup)
    return [
      `${start}PTO is earned by hours worked. Your rate or limit still needs setup; ask a manager.`,
    ];
  if (!pto.earns)
    return [`${start}your role does not earn PTO.`.replace(/^y/, "Y")];
  const sentences = [
    `${start}${later ? "you" : "You"} earn ${pto.rate} hours of PTO for every hour ${pto.normal_week ? "of your normal week" : "worked"}, until you have ${formatHours(pto.cap ?? 0)} banked.${pto.week_40 ? " Up to 40 hours a week count." : pto.overtime_counts ? "" : " Overtime hours do not earn PTO."}`,
    "Earned PTO does not expire.",
  ];
  if (statement.year < statement.this_year) return sentences;
  if (!later && pto.at_limit)
    sentences.push(
      `You reached the limit${pto.limit_since ? ` on ${formatDay(pto.limit_since)}` : ""}. You keep what you have, and you start earning again after you use some PTO.`,
    );
  if (pto.usable_from)
    sentences.push(`You can use PTO from ${formatDay(pto.usable_from)}.`);
  return sentences;
}
/** Setup steps a manager still has to finish for one person, in plain words. */
export function personGaps(p: SickPerson): string[] {
  if (p.departure || p.employment_type === "OWNER") return [];
  if (!p.active)
    return p.enrolled_on ? ["No longer active: record the last day"] : [];
  const gaps: string[] = [];
  if (!p.enrolled_on) gaps.push("Not enrolled in sick leave");
  if (p.employment_type === null)
    gaps.push("Employee type not set: earning on clocked hours for now");
  return gaps;
}
