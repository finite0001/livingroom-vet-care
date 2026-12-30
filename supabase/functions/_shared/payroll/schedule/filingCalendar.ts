// Filing calendar: which return or report is due, where it goes, and by when.
// Due-date rules are kept per payday year with their sources.

import type { FilingConfirmation, FilingTask, FilingTaskStatus, IsoDate } from "../contract.ts";
import {
  addDays, formatDate, isoDate, lastDayOfMonth, nextMonth, quarterEnd, quarterOf, quarterStart,
  toEpochDay, yearOf,
} from "./dates.ts";
import type { Quarter } from "./dates.ts";
import { nextBusinessDay, previousBusinessDay } from "./holidays.ts";
import { depositRulesFor } from "./rules.ts";
import type { DenverOptFrequency } from "./types.ts";

export interface FilingRules {
  year: number;
  source: string;
  /** Extra days for Forms 941, 940 and 945 when every deposit was on time and in full. */
  onTimeDepositExtraDays: number;
  /** Month and day in the following year. */
  annualDue: { month: number; day: number };
  notes: string[];
}

const FILING_RULES: Record<number, FilingRules> = {
  2027: {
    year: 2027,
    source:
      "IRS Publication 15 for 2027 (https://www.irs.gov/pub/irs-pdf/p15.pdf); Form 941 and 940 instructions; Instructions for Form 945 (2026) (https://www.irs.gov/instructions/i945) and Publication 509 for 2027 (https://www.irs.gov/publications/p509); General Instructions for Forms W-2 and W-3; https://tax.colorado.gov/withholding-tax-guide; https://cdle.colorado.gov/ui/employers/requirements/premiums/wage-reporting; https://famli.colorado.gov/rules-guidance",
    onTimeDepositExtraDays: 10,
    annualDue: { month: 1, day: 31 },
    notes: ["The 2027 editions of the forms were not published when this table was written. Check each form's own instructions before filing."],
  },
};

export function filingRulesFor(year: number): FilingRules {
  const rules = FILING_RULES[year];
  if (!rules) {
    // For whoever adds it: a new entry in FILING_RULES above, checked against that year's form instructions.
    throw new Error(`The filing dates for ${year} are not in the app yet. They must be added and checked first.`);
  }
  return rules;
}

export interface FilingCalendarInput {
  /** Payday year the filings report on. */
  year: number;
  /** First payday of that year. Sets the first quarter that needs a return. */
  firstPayday: IsoDate;
  /** True when the business pays any contractor who may need a Form 1099-NEC. */
  hasContractors: boolean;
  /** True when backup withholding was taken from a contractor this year. Form 945 is due only then. */
  hasBackupWithholding?: boolean;
  /** The contract's employer switch. Left out counts as off. */
  denverOptEnabled?: boolean;
  /** Required when `denverOptEnabled` is true. */
  denverOpt?: { frequency: DenverOptFrequency };
  filed: FilingConfirmation[];
  today: IsoDate;
  /** Days before the due date at which a filing counts as due soon. Default 30. */
  dueSoonDays?: number;
}

const Q_NAMES = ["January to March", "April to June", "July to September", "October to December"];

interface Draft {
  id: string;
  form: string;
  sendTo: string;
  periodLabel: string;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  dueDate: IsoDate;
  extendedDueDate?: IsoDate | null;
  extendedDueCondition?: string;
  where: string;
  what: string;
  notes?: string[];
}

function tryDate(make: () => IsoDate): { date: IsoDate | null; note: string | null } {
  try {
    return { date: make(), note: null };
  } catch (e) {
    return { date: null, note: `Later date not worked out: ${(e as Error).message}` };
  }
}

export function buildFilingCalendar(input: FilingCalendarInput): FilingTask[] {
  const { year, today } = input;
  toEpochDay(today);
  if (yearOf(input.firstPayday) !== year) {
    throw new Error(`The first payday (${input.firstPayday}) is not in ${year}.`);
  }
  let denverFrequency: DenverOptFrequency | null = null;
  if (input.denverOptEnabled === true) {
    if (!input.denverOpt) throw new Error("Denver occupational privilege tax is switched on, but the Denver filing frequency was not given.");
    denverFrequency = input.denverOpt.frequency;
  }
  const rules = filingRulesFor(year);
  const co = depositRulesFor(year).colorado;
  const firstQuarter = quarterOf(input.firstPayday);
  const drafts: Draft[] = [];
  const afterQuarter = (q: Quarter): IsoDate => {
    const n = nextMonth(year, q * 3);
    return lastDayOfMonth(n.year, n.month);
  };
  const earlierIfUnconfirmed = (agency: "CO_UI" | "CO_FAMLI", nominal: IsoDate): { due: IsoDate; notes: string[] } => {
    if (co.weekendMovesLater[agency] === true) return { due: nextBusinessDay(nominal, ["COLORADO"]), notes: [] };
    const due = previousBusinessDay(nominal, ["COLORADO", "BANK"]);
    return {
      due,
      notes: due === nominal ? [] : [
        `The official due date is ${formatDate(nominal)}, which is not a business day. Whether it moves later was not confirmed, so the business day before is used.`,
      ],
    };
  };

  for (const q of [1, 2, 3, 4] as Quarter[]) {
    if (q < firstQuarter) continue;
    const label = `${Q_NAMES[q - 1]} ${year}`;
    const start = quarterStart(year, q);
    const end = quarterEnd(year, q);
    const nominal = afterQuarter(q);

    const ext = tryDate(() => nextBusinessDay(addDays(nominal, rules.onTimeDepositExtraDays), ["IRS"]));
    drafts.push({
      id: `FORM_941:${year}-Q${q}`,
      form: "Form 941",
      sendTo: "IRS",
      periodLabel: label, periodStart: start, periodEnd: end,
      dueDate: nextBusinessDay(nominal, ["IRS"]),
      extendedDueDate: ext.date,
      extendedDueCondition: "Only if every deposit for the quarter was made on time and in full.",
      where: "E-file through an IRS-approved provider, or mail the signed paper form.",
      what: "File Form 941 (quarterly federal tax return)",
      notes: [
        "File every quarter once payroll has started, even when no wages were paid.",
        ...(ext.note ? [ext.note] : []),
      ],
    });

    const ui = earlierIfUnconfirmed("CO_UI", nominal);
    drafts.push({
      id: `CO_UI_REPORT:${year}-Q${q}`,
      form: "Colorado unemployment wage report",
      sendTo: "Colorado Department of Labor and Employment",
      periodLabel: label, periodStart: start, periodEnd: end,
      dueDate: ui.due,
      where: "MyUI Employer+",
      what: "File the quarterly unemployment wage report and pay the premium",
      notes: ui.notes,
    });

    const famli = earlierIfUnconfirmed("CO_FAMLI", nominal);
    drafts.push({
      id: `CO_FAMLI_REPORT:${year}-Q${q}`,
      form: "Colorado FAMLI wage report",
      sendTo: "Colorado FAMLI Division",
      periodLabel: label, periodStart: start, periodEnd: end,
      dueDate: famli.due,
      where: "My FAMLI+ Employer",
      what: "File the quarterly FAMLI wage report and pay the premium",
      notes: ["File a report even for a quarter with no wages.", "Uploading the file does not pay. Make the payment as a separate step.", ...famli.notes],
    });

    if (denverFrequency === "QUARTERLY") {
      drafts.push({
        id: `DENVER_OPT_RETURN:${year}-Q${q}`,
        form: "Denver occupational privilege tax return",
        sendTo: "City and County of Denver, Treasury Division",
        periodLabel: label, periodStart: start, periodEnd: end,
        dueDate: nextBusinessDay(nominal, ["COLORADO"]),
        where: "Denver eBiz Tax Center",
        what: "File the Denver occupational privilege tax return and pay it",
        notes: [depositRulesFor(year).denverOpt.note],
      });
    }
  }

  if (denverFrequency === "MONTHLY") {
    for (let month = (firstQuarter - 1) * 3 + 1; month <= 12; month++) {
      const n = nextMonth(year, month);
      drafts.push({
        id: `DENVER_OPT_RETURN:${year}-${String(month).padStart(2, "0")}`,
        form: "Denver occupational privilege tax return",
        sendTo: "City and County of Denver, Treasury Division",
        periodLabel: `${isoDate(year, month, 1).slice(0, 7)}`,
        periodStart: isoDate(year, month, 1), periodEnd: lastDayOfMonth(year, month),
        dueDate: nextBusinessDay(lastDayOfMonth(n.year, n.month), ["COLORADO"]),
        where: "Denver eBiz Tax Center",
        what: "File the Denver occupational privilege tax return and pay it",
        notes: [depositRulesFor(year).denverOpt.note],
      });
    }
  }

  const yearStart = isoDate(year, 1, 1);
  const yearEnd = isoDate(year, 12, 31);
  const annualNominal = isoDate(year + 1, rules.annualDue.month, rules.annualDue.day);
  const annual = nextBusinessDay(annualNominal, ["IRS"]);
  const annualColorado = nextBusinessDay(annualNominal, ["COLORADO"]);
  const yearLabel = `Year ${year}`;
  const ext940 = tryDate(() => nextBusinessDay(addDays(annualNominal, rules.onTimeDepositExtraDays), ["IRS"]));

  drafts.push(
    {
      id: `FORM_940:${year}`,
      form: "Form 940",
      sendTo: "IRS",
      periodLabel: yearLabel, periodStart: yearStart, periodEnd: yearEnd,
      dueDate: annual,
      extendedDueDate: ext940.date,
      extendedDueCondition: "Only if all unemployment (FUTA) tax was deposited when due.",
      where: "E-file through an IRS-approved provider, or mail the signed paper form.",
      what: "File Form 940 (yearly federal unemployment tax return)",
      notes: ext940.note ? [ext940.note] : [],
    },
    {
      id: `W2_EMPLOYEES:${year}`,
      form: "Form W-2 (employee copies)",
      sendTo: "each employee",
      periodLabel: yearLabel, periodStart: yearStart, periodEnd: yearEnd,
      dueDate: annual,
      where: "Hand out, mail, or deliver electronically with the employee's consent.",
      what: "Give every employee their Form W-2",
    },
    {
      id: `W2_SSA:${year}`,
      form: "Forms W-2 and W-3",
      sendTo: "Social Security Administration",
      periodLabel: yearLabel, periodStart: yearStart, periodEnd: yearEnd,
      dueDate: annual,
      where: "Business Services Online (wage file upload or W-2 Online)",
      what: "Send Forms W-2 and W-3 to Social Security",
      notes: ["E-filing is required when the business files 10 or more information returns in the year, counting W-2s and 1099s together."],
    },
    {
      id: `W2_COLORADO:${year}`,
      form: "Forms W-2 (state copy)",
      sendTo: "Colorado Department of Revenue",
      periodLabel: yearLabel, periodStart: yearStart, periodEnd: yearEnd,
      dueDate: annualColorado,
      where: "Revenue Online (withholding submitter access needed at least 5 days ahead)",
      what: "Send the W-2 wage and withholding statements to Colorado",
      notes: ["Form DR 1093 is needed only with paper W-2s, or to pay a balance or claim a refund."],
    },
  );
  if (input.hasContractors) {
    drafts.push({
      id: `FORM_1099_NEC:${year}`,
      form: "Form 1099-NEC",
      sendTo: "each contractor and the IRS",
      periodLabel: yearLabel, periodStart: yearStart, periodEnd: yearEnd,
      dueDate: annual,
      where: "IRS IRIS Taxpayer Portal",
      what: "Send Form 1099-NEC to each contractor paid at or above the reporting amount, and to the IRS",
      notes: ["There is no automatic extension for Form 1099-NEC."],
    });
  }

  if (input.hasBackupWithholding) {
    // Due the last day of January, or the 10th day of February when every deposit was on time and in full
    // (Publication 509 (2027); Instructions for Form 945 (2026), "When To File").
    const ext945 = tryDate(() => nextBusinessDay(addDays(annualNominal, rules.onTimeDepositExtraDays), ["IRS"]));
    drafts.push({
      id: `FORM_945:${year}`,
      form: "Form 945",
      sendTo: "IRS",
      periodLabel: yearLabel, periodStart: yearStart, periodEnd: yearEnd,
      dueDate: annual,
      extendedDueDate: ext945.date,
      extendedDueCondition: "Only if every Form 945 deposit for the year was made on time and in full.",
      where: "E-file through an IRS-approved provider, or mail the signed paper form.",
      what: "File Form 945 (yearly return for tax held back from contractors)",
      notes: ["Needed only for a year in which tax was held back from a contractor.", ...(ext945.note ? [ext945.note] : [])],
    });
  }

  const soon = input.dueSoonDays ?? 30;
  return drafts
    .map((d): FilingTask => {
      const done = input.filed.find((f) => f.taskId === d.id) ?? null;
      let status: FilingTaskStatus;
      if (done) status = "FILED";
      else if (today > d.dueDate) status = "OVERDUE";
      else if (addDays(today, soon) >= d.dueDate) status = "DUE_SOON";
      else status = "UPCOMING";
      const instruction = done
        ? `Filed on ${formatDate(done.filedOn)}: ${d.form} for ${d.periodLabel}. Nothing to do.`
        : `${status === "OVERDUE" ? "Overdue. " : ""}${d.what} for ${d.periodLabel}. Send to: ${d.sendTo}. Where: ${d.where} Due ${formatDate(d.dueDate)}.`;
      return {
        taskId: d.id, form: d.form, sendTo: d.sendTo,
        periodLabel: d.periodLabel, periodStart: d.periodStart, periodEnd: d.periodEnd,
        dueDate: d.dueDate,
        extendedDueDate: d.extendedDueDate ?? null,
        extendedDueCondition: d.extendedDueDate ? (d.extendedDueCondition ?? null) : null,
        where: d.where, status,
        filedOn: done?.filedOn ?? null,
        confirmationNumber: done?.confirmationNumber ?? null,
        instruction,
        notes: [...(d.notes ?? []), ...rules.notes],
      };
    })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.taskId.localeCompare(b.taskId));
}
