// payroll-audit-anchor: the daily summary of the payroll audit log. Kept
// somewhere outside the database (the accountant's inbox), it shows later
// whether old records were changed.
// The scheduled job also has the database keep the count and last hash it was
// given, so a log that later ends too early, or was rewritten, is noticed here.
//
// Two ways in: a pay manager from the staff app, who only sees the summary, or
// the clinic's own scheduled job with the server credential the other workers
// use (worker-auth.ts). The job sends {}: yesterday is checked, emailed
// (anchor-mail.ts) and recorded, in that order, so nothing is recorded as sent
// that was not. With `sentTo` it sends no email: the caller says where it went.
//
// Not scheduled yet. Like the other workers it needs a pg_cron job, made
// inactive, that calls scheduler_dispatch('payroll-audit-anchor') once a day
// after midnight in Denver, for example '15 13 * * *'. That name must first be
// added to scheduler_dispatch and to the job check on scheduler_job_runs.

import { dailyAnchor, GENESIS_HASH, textIsClean } from "../evidence/index.ts";
import { SWITCHED_OFF_STATUS } from "../../switched-off.ts";
import type { AnchorMail } from "./anchor-mail.ts";
import { mailNotSetUp } from "./anchor-mail.ts";
import type { AuditAnchorResponse } from "./api-types.ts";
import type { PayrollGateway } from "./db.ts";
import type { Body, PayrollDependencies } from "./http.ts";
import { createPayrollHandler, onlyKeys, Refusal, requirePayManager } from "./http.ts";
import { day } from "./shape.ts";

/** For a function the scheduled job may call. */
export interface WorkerDependencies extends PayrollDependencies {
  /** The database connection when the request carries a server credential, otherwise null. */
  worker(request: Request): PayrollGateway | null;
}
export interface AuditAnchorDependencies extends WorkerDependencies {
  /** Null: no email at all. */
  mail: AnchorMail | null;
}

const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

function chosenDay(body: Body, today: string): string {
  let date = dayBefore(today);
  try {
    if (body.date !== undefined) date = day(body.date, "date");
  } catch {
    throw new Refusal(400, "BAD_DATE", "Choose a day.");
  }
  if (date >= today) throw new Refusal(409, "DAY_NOT_OVER", "Choose a day that has ended, so nothing can be added to it later.");
  return date;
}

async function anchorFor(gateway: PayrollGateway, date: string): Promise<AuditAnchorResponse> {
  const broken = (seq: number | null) => new Refusal(409, "AUDIT_LOG_CHANGED", `The payroll audit log does not check out${seq === null ? "" : ` from record ${seq}`}. Do not run payroll. Get help now.`);
  const found = await gateway.auditDay(date);
  const { ok, first_bad_seq: badFrom, count: now, anchor: kept } = found.verify;
  if (!ok) throw broken(badFrom);
  // Checked here too: a log cut short still links up, so only what was kept earlier shows it.
  if (kept && now !== undefined && now < kept.count) throw broken(now + 1);
  if (kept && kept.count === found.total_count && kept.last_hash !== (found.last?.hash ?? GENESIS_HASH)) throw broken(kept.count);
  const { rows, last } = found;
  if (found.date !== date || rows.some((r) => r.denver_date !== date)) throw new Refusal(503, "WRONG_DAY", "A different day came back. Try again.");
  // Records are numbered from 1 with no gaps, and each names the one before it.
  if (found.total_count !== (last?.seq ?? 0) || rows.length > found.total_count) throw broken(null);
  rows.forEach((r, i) => {
    const before = i > 0 ? rows[i - 1].row_hash : r.seq === 1 ? GENESIS_HASH : r.prev_hash;
    if (r.seq !== found.total_count - rows.length + i + 1 || r.prev_hash !== before) throw broken(r.seq);
  });
  if (rows.length > 0 && rows[rows.length - 1].row_hash !== last!.hash) throw broken(last!.seq);

  // On a day with no records, the last one before it still sets the hash.
  const records = rows.length > 0 || !last ? rows.map((r) => ({ seq: r.seq, row_hash: r.row_hash, denverDate: date })) : [{ seq: last.seq, row_hash: last.hash, denverDate: dayBefore(date) }];
  const anchor = { ...dailyAnchor(records, date), totalCount: found.total_count };
  if (!textIsClean(anchor.subject) || !textIsClean(anchor.body.split(anchor.lastHash).join(""))) throw new Refusal(500, "NOT_CLEAN", "The summary could not be made safely. Ask for help.");
  return { anchor, sent: false, recorded: false };
}

/** Where the caller sends it itself. A label for the records, never an address with a number in it. */
function destination(body: Body): string {
  const to = typeof body.sentTo === "string" ? body.sentTo.trim() : "";
  if (to.length < 1 || to.length > 100 || /\d{4,}/.test(to) || !textIsClean(to)) throw new Refusal(400, "BAD_REQUEST", "Say in a few words where the summary is sent.");
  return to;
}

export function createAuditAnchorHandler(deps: AuditAnchorDependencies) {
  return createPayrollHandler("payroll-audit-anchor", deps, async ({ body, caller, today }) => {
    onlyKeys(body, ["date"]);
    const date = chosenDay(body, today);
    await requirePayManager(caller);
    return anchorFor(caller.gateway, date);
  }, {
    authenticate: (request) => deps.worker(request),
    run: async ({ body, gateway, today }) => {
      onlyKeys(body, ["date", "sentTo"]);
      const byCaller = body.sentTo !== undefined;
      const sentTo = byCaller ? destination(body) : "daily email";
      if (!byCaller && !deps.mail) throw mailNotSetUp();
      const email = byCaller ? null : deps.mail!(); // settings first, before anything is read
      const answer = await anchorFor(gateway, chosenDay(body, today));
      await email?.(answer.anchor);
      const { date, totalCount, lastHash } = answer.anchor;
      await gateway.recordAnchor({ date, count: totalCount, lastHash, sentTo });
      return { ...answer, sent: email !== null, recorded: true };
    },
    offStatus: SWITCHED_OFF_STATUS,
  });
}
