import { z } from "zod";
import { shiftDay } from "../scheduling/time.ts";

const uuid = z.string().uuid();
const day = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const hours = z.number().finite().min(0);
const cents = z.number().int().positive();
export const employmentKinds = [
  { value: "HOURLY", label: "Hourly" },
  { value: "SALARIED_NONEXEMPT", label: "Salaried, earns overtime" },
  { value: "SALARIED_EXEMPT", label: "Salaried, no overtime (exempt)" },
  { value: "OWNER", label: "Owner" },
] as const;
const employmentKind = z.enum([
  "HOURLY",
  "SALARIED_NONEXEMPT",
  "SALARIED_EXEMPT",
  "OWNER",
]);
const breakSchema = z.object({
  id: uuid,
  staff_id: uuid,
  entry_id: uuid,
  kind: z.enum(["MEAL", "MISSED_REST"]),
  starts_at: instant,
  ends_at: instant.nullable(),
  version: z.number().int(),
});
export const shiftBreaksSchema = z.object({
  entry: z
    .object({
      id: uuid,
      clock_in_at: instant,
      clock_out_at: instant.nullable(),
    })
    .nullable(),
  breaks: z.array(breakSchema),
  rest_due: z.number().int().min(0),
});
export const workedHoursSchema = z.object({
  hours: z.array(
    z.object({
      staff_id: uuid,
      work_day: day,
      week_start: day,
      worked_hours: hours,
      regular_hours: hours,
      overtime_hours: hours,
      rest_premium_hours: hours,
    }),
  ),
  open: z.array(uuid),
  needs_type: z.array(uuid),
  breaks: z.array(breakSchema.extend({ outside_entry: z.boolean() })),
});
export const timeRulesSchema = z.object({
  today: day,
  standards: z.array(
    z.object({
      effective_from: day,
      effective_until: day,
      boulder_cents: cents,
      boulder_source: z.string(),
      colorado_cents: cents,
      colorado_source: z.string(),
      exempt_weekly_cents: cents.nullable(),
      exempt_source: z.string().nullable(),
      version: z.number().int(),
    }),
  ),
  types: z.array(
    z.object({
      staff_id: uuid,
      effective_from: day,
      kind: employmentKind,
      version: z.number().int(),
    }),
  ),
  staff: z.array(
    z.object({ id: uuid, name: z.string(), current: employmentKind.nullable() }),
  ),
});
export interface ShiftBreaks extends z.infer<typeof shiftBreaksSchema> {}
export interface WorkedHours extends z.infer<typeof workedHoursSchema> {}
export interface TimeRules extends z.infer<typeof timeRulesSchema> {}

export const breakCommandSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start_meal"),
    data: z.object({ entry_id: uuid }),
  }),
  z.object({ action: z.literal("end_meal"), data: z.object({}) }),
  z.object({
    action: z.literal("report_missed_rest"),
    data: z.object({ entry_id: uuid }),
  }),
  z.object({
    action: z.literal("correct"),
    data: z
      .object({
        entry_id: uuid,
        kind: z.enum(["MEAL", "MISSED_REST"]),
        starts_at: instant,
        ends_at: instant.nullable(),
        version: z.number().int().nullable(),
        reason: z.string().trim().min(1, "Give a reason").max(1000),
      })
      .refine(
        (v) => v.kind === "MISSED_REST" || v.ends_at !== null,
        "Enter when the meal ended",
      )
      .refine(
        (v) =>
          v.ends_at === null ||
          Date.parse(v.ends_at) > Date.parse(v.starts_at),
        "End must follow start",
      ),
  }),
  z.object({
    action: z.literal("remove"),
    data: z.object({
      version: z.number().int(),
      reason: z.string().trim().min(1, "Give a reason").max(1000),
    }),
  }),
]);
export const rulesCommandSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("wage_standard"),
    data: z
      .object({
        effective_from: day,
        effective_until: day,
        boulder_cents: cents,
        boulder_source: z.string().trim().min(1).max(300),
        colorado_cents: cents,
        colorado_source: z.string().trim().min(1).max(300),
        exempt_weekly_cents: cents.nullable(),
        exempt_source: z.string().trim().min(1).max(300).nullable(),
        version: z.number().int().nullable(),
      })
      .refine(
        (v) => v.effective_until >= v.effective_from,
        "Last day must follow first day",
      )
      .refine(
        (v) => (v.exempt_weekly_cents === null) === (v.exempt_source === null),
        "Enter the exempt salary and its source together",
      ),
  }),
  z.object({
    action: z.literal("employment_type"),
    data: z.object({
      staff_id: uuid,
      effective_from: day,
      kind: employmentKind,
      version: z.number().int().nullable(),
    }),
  }),
]);

export interface StaffHours {
  staffId: string;
  worked: number;
  regular: number;
  overtime: number;
  missedRest: number;
  open: boolean;
  needsType: boolean;
}
/** Add up the server's daily rows. Overtime is decided only in the database. */
export function hoursByStaff(data: WorkedHours): StaffHours[] {
  const totals = new Map<string, StaffHours>();
  const row = (staffId: string) => {
    const found = totals.get(staffId) ?? {
      staffId,
      worked: 0,
      regular: 0,
      overtime: 0,
      missedRest: 0,
      open: data.open.includes(staffId),
      needsType: data.needs_type.includes(staffId),
    };
    totals.set(staffId, found);
    return found;
  };
  for (const h of data.hours) {
    const t = row(h.staff_id);
    t.worked += h.worked_hours;
    t.regular += h.regular_hours;
    t.overtime += h.overtime_hours;
    t.missedRest += h.rest_premium_hours;
  }
  data.open.forEach(row);
  return [...totals.values()];
}
/** What a manager still has to enter before pay can be checked. */
export function setupNeeds(rules: TimeRules): string[] {
  const needs: string[] = [];
  const covering = (on: string) =>
    rules.standards.find(
      (s) => s.effective_from <= on && s.effective_until >= on,
    );
  const now = covering(rules.today);
  if (!now) needs.push("Minimum wage for today");
  const soon = shiftDay(rules.today, 60);
  if (!covering(soon)) needs.push(`Minimum wage for ${soon.slice(0, 4)}`);
  if (
    now &&
    now.exempt_weekly_cents === null &&
    rules.staff.some((s) => s.current === "SALARIED_EXEMPT")
  )
    needs.push("Exempt salary minimum for today");
  for (const s of rules.staff)
    if (!s.current) needs.push(`Employment type for ${s.name}`);
  return needs;
}
