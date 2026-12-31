// The "More pay options" menu: every kind of pay run with a one-line
// description and whether it can be used right now.

import type { IsoDate } from "../contract.ts";
import { supportedYears } from "../tax/index.ts";
import { runRulesYears } from "./rules.ts";
import { yearNotReady } from "./util.ts";
import type { RunKind } from "./types.ts";
import type { MistakeKind } from "./corrections.ts";

export interface MenuContext {
  today: IsoDate;
  /** The payday the next run would have, when it is known. Its year decides which tables are needed. Left out: this year or a later one. */
  payday?: IsoDate | null;
  /** True when payroll setup is finished. `setupMissing` names what is left, in plain words. */
  setupComplete: boolean;
  setupMissing: string[];
  activeStaffCount: number;
  /** A scheduled pay period is open and waiting to be run. */
  scheduledRunOpen: boolean;
  /** Someone has unpaid hours or salary in that open period. */
  openPeriodHasUnpaidWork: boolean;
  /** Approved runs whose payments have not gone to the bank. */
  unsentApprovedRunCount: number;
  /** Approved runs whose payments have gone to the bank. */
  sentRunCount: number;
  usContractorCount: number;
  nonUsContractorCount: number;
  internationalTransferServiceSetUp: boolean;
}

export interface RunKindOption {
  kind: RunKind;
  title: string;
  /** One plain sentence. */
  description: string;
  available: boolean;
  /** Why it cannot be used now, and what to do. Both null when available. */
  blockedReason: string | null;
  fix: string | null;
}

export interface MistakeOption {
  mistake: MistakeKind;
  title: string;
  description: string;
  available: boolean;
  blockedReason: string | null;
  fix: string | null;
}

const TITLES: Record<RunKind, [string, string]> = {
  REGULAR: ["Run regular payroll", "Pay everyone for the current pay period."],
  SKIP: ["Skip this payroll", "Record that nobody is paid for this pay period, and why."],
  OFF_CYCLE: ["Run an extra payday", "Pay someone outside the regular schedule: make-up pay, a reimbursement, an advance, or missed wages."],
  EXTRA_PAY: ["Run extra payroll", "Pay a bonus or commission, before tax or as an exact take-home amount."],
  FIX_MISTAKE: ["Fix a payroll mistake", "Correct an earlier pay run: paid too little, paid too much, sent the wrong way, or should not have run."],
  FINAL_PAY: ["Pay someone who is leaving", "Final wages, unused vacation and expenses, by Colorado's deadline."],
  FIRST_PAY: ["First pay for a new hire", "Pay a new person for the part of the pay period they worked."],
  US_CONTRACTOR: ["Pay US contractors", "Pay a contractor by the hour or a flat amount, with no payroll taxes."],
  NON_US_CONTRACTOR: ["Pay non-US contractors", "Pay a contractor abroad for work done outside the United States."],
  EXTERNAL_PAY: ["Record pay made outside the system", "Enter an old pay stub or a hand-written check so totals and tax forms are right. No money moves."],
};

const ORDER: RunKind[] = ["REGULAR", "OFF_CYCLE", "EXTRA_PAY", "FIX_MISTAKE", "FINAL_PAY", "FIRST_PAY", "US_CONTRACTOR", "NON_US_CONTRACTOR", "EXTERNAL_PAY", "SKIP"];

/**
 * Rules belong to the payday, not to today. In December the next payday can be in January, so a later year's tables are
 * enough to start; the run itself checks the payday that is picked. A fix, pay already made, or a skipped period belongs to an earlier
 * payday and only needs that year's tables.
 */
function tablesReady(kind: RunKind, context: MenuContext): boolean {
  const years = supportedYears().filter((y) => runRulesYears().includes(y));
  if (kind === "FIX_MISTAKE" || kind === "EXTERNAL_PAY" || kind === "SKIP") return years.length > 0;
  if (context.payday) return years.includes(Number(context.payday.slice(0, 4)));
  return years.some((y) => y >= Number(context.today.slice(0, 4)));
}

/** Every kind of run, in menu order, with whether it is available now. */
export function availableRunKinds(context: MenuContext): RunKindOption[] {
  const year = (context.payday ?? context.today).slice(0, 4);
  return ORDER.map((kind) => {
    const [title, description] = TITLES[kind];
    const blocked = (blockedReason: string, fix: string): RunKindOption => ({ kind, title, description, available: false, blockedReason, fix });
    const open: RunKindOption = { kind, title, description, available: true, blockedReason: null, fix: null };

    if (!tablesReady(kind, context)) {
      return blocked(`The ${year} tax tables and pay rules have not been added yet.`, `Add and check the ${year} tables before running any payroll.`);
    }
    // Setup is judged for the payday. In a year without rules it cannot be finished, and a fix to an old payday does not need it.
    const oldPaydayOnly = kind === "FIX_MISTAKE" && !tablesReady("REGULAR", context);
    if (!context.setupComplete && !oldPaydayOnly) {
      const missing = context.setupMissing.length > 0 ? ` Still needed: ${context.setupMissing.join(", ")}.` : "";
      return blocked(`Payroll setup is not finished.${missing}`, "Finish payroll setup.");
    }
    const needsStaff: RunKind[] = ["REGULAR", "OFF_CYCLE", "EXTRA_PAY", "FINAL_PAY", "FIRST_PAY", "EXTERNAL_PAY"];
    if (needsStaff.includes(kind) && context.activeStaffCount === 0) {
      return blocked("No employees are set up yet.", "Add an employee first.");
    }
    switch (kind) {
      case "REGULAR":
        return context.scheduledRunOpen ? open : blocked("No pay period is waiting to be run.", "The next one opens on the pay schedule.");
      case "SKIP":
        if (!context.scheduledRunOpen) return blocked("No pay period is waiting to be run.", "There is nothing to skip.");
        if (context.openPeriodHasUnpaidWork) return blocked("Someone has unpaid work in this pay period.", "Run regular payroll instead.");
        return open;
      case "FIX_MISTAKE":
        return context.unsentApprovedRunCount + context.sentRunCount > 0 ? open : blocked("There are no approved pay runs yet.", "Run a payroll first.");
      case "US_CONTRACTOR":
        return context.usContractorCount > 0 ? open : blocked("No US contractors are set up.", "Add a contractor and their Form W-9.");
      case "NON_US_CONTRACTOR":
        if (context.nonUsContractorCount === 0) return blocked("No non-US contractors are set up.", "Add the contractor and their Form W-8BEN.");
        if (!context.internationalTransferServiceSetUp) return blocked("No international transfer service is set up.", "Set one up in payment settings.");
        return open;
      default:
        return open;
    }
  });
}

/** The choices inside "Fix a payroll mistake". */
/** `waitingPaymentCount`: people in a calculated run whose payment has not gone out. Left out, that choice is not listed. `today`: closes what needs a payday in a year without rules. */
export function mistakeOptions(context: Pick<MenuContext, "unsentApprovedRunCount" | "sentRunCount"> & { waitingPaymentCount?: number; today?: IsoDate }): MistakeOption[] {
  // Only this one is paid on a new payday. The rest work on the old one.
  const newPayday = context.today === undefined ? null : yearNotReady(context.today);
  const any = context.unsentApprovedRunCount + context.sentRunCount > 0;
  const option = (mistake: MistakeKind, title: string, description: string, available: boolean, blockedReason: string, fix: string): MistakeOption =>
    ({ mistake, title, description, available, blockedReason: available ? null : blockedReason, fix: available ? null : fix });
  return [
    option("UNDERPAID", "Someone was paid too little", "Pay them the difference now.", any && !newPayday, any ? newPayday?.message ?? "" : "There are no approved pay runs yet.", any ? newPayday?.fix ?? "" : "Run a payroll first."),
    option("OVERPAID", "Someone was paid too much", "Take it from their next paycheck with their written agreement, or record what they pay back.", context.sentRunCount > 0, "No pay has been sent yet.", "If the run has not been sent, cancel it and run it again."),
    option("WRONG_PAYMENT_DETAILS", "Pay went the wrong way", "Send the same take-home pay again to the right account or by check. Taxes do not change.", context.sentRunCount > 0, "No pay has been sent yet.", "Change the payment details before the run is sent."),
    option("CANCEL_UNSENT", "Cancel a run not yet sent", "Stop a run before any money leaves the bank.", context.unsentApprovedRunCount > 0, "Every approved run has already been sent.", "Use \"Reverse a run already sent\"."),
    option("REVERSE_SENT", "Reverse a run already sent", "Undo a whole run after the money went out, and get the pay and taxes back.", context.sentRunCount > 0, "No run has been sent yet.", "Use \"Cancel a run not yet sent\"."),
    ...(context.waitingPaymentCount === undefined ? [] : [
      option("REVERSE_UNPAID", "Someone's pay never went out", "Take only their pay out of this payroll. Everyone else's stays as it is.", context.waitingPaymentCount > 0, "Everyone in this payroll was paid.", "Pick what went wrong with the pay they got."),
    ]),
  ];
}
