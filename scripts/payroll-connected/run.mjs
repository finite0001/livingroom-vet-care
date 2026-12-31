// The connected payroll check: real screens, real edge functions and a real database, on this computer only.
//
//   node scripts/payroll-connected/run.mjs                        everything twice, each time from an empty database: with today's date, then in mid-2027
//   node scripts/payroll-connected/run.mjs --clock=today          one of the two (or any date from 2027 on, such as --clock=2027-07-14)
//   node scripts/payroll-connected/run.mjs --clock=today --keep   the same, and leaves the stack running to look at
//   node scripts/payroll-connected/run.mjs --clock=today --from=9 picks up at the first journey whose name starts so, on a stack left by --keep
//
// Needs Docker, the Supabase CLI, Deno's edge runtime image and the repository's own node_modules. It copies the working
// tree to a temporary folder (PAYROLL_CONNECTED_WORK to choose it), starts its own Supabase project "lrv-payroll-connected"
// on ports 58420-58480, applies every migration, makes throwaway keys and synthetic people, and drives Chromium.
// Nothing hosted is contacted and no environment file is read. Exit 1 means a problem was found.
//
// The product is not patched: a defect stays a defect, and the journeys that do not need the broken step still run. Two things are test data:
//  - a new bank account's wait, and an accountant's end of access, are moved into the past in their own rows; the rules stay as they are;
//  - in the mid-2027 run the database, the functions and the browser share a later clock (see "The clock" in stack.mjs). That is the only line of
//    the copy that differs from the repository. The last journeys of that run move on to the day after the quarter, to file its return.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { WORK, installClock, moveClock, readState, serve, sql, sqlJson, startStack, stopStack, sync } from "./stack.mjs";
import { Backend, Screen, accepted } from "./people.mjs";
import { begin, blocked, check, results, same, stopped, table } from "./report.mjs";
import * as setup from "./setup.mjs";
import * as go from "./journeys.mjs";
import { accessMatrix } from "./access.mjs";
import { acrossNewYear } from "./new-year.mjs";
import { onlyCheck } from "./only-check.mjs";
import { ahead, daysBetween, realToday, today, YEAR } from "./dates.mjs";

const CLOCKS = ["today", "2027-07-14"];
// [id, name, what it needs, what it does]. A need is the id of a journey that finished, something an earlier one left behind
// ("period1"), or a pay run whose paystubs were approved ("approved:run1").
const JOURNEYS = [
  ["admin", "Extra: a new administrator, no authenticator, no payroll access", [], async (c) => { await setup.accounts(c); await setup.firstAdministrator(c); }],
  ["clinic", "1. Empty database to first pay: setup", ["admin"], async (c) => { await setup.clinicDetails(c); await setup.signInOnScreen(c, "pm1", "pm2"); await setup.clinicSetup(c); }],
  ["hires", "1. Empty database to first pay: new hires", ["clinic"], async (c) => { await setup.signInOnScreen(c, "s1", "s2", "s3"); await setup.timeRules(c); await setup.newHires(c); }],
  ["unsigned", "8. A payday in an unsigned year", ["hires"], go.unsignedYear],
  ["year", "1. Empty database to first pay: tax year", ["clinic"], (c) => setup.taxYear(c, YEAR, ["pm1"])],
  ["cosigned", "7. The outside accountant co-signs the year", ["year"], go.accountantSigns],
  ["ready", "1. Empty database to first pay: the year is signed", ["year"], go.yearReady],
  ["first", "1. Empty database to first pay: hours to paystubs", ["ready", "period1"], go.firstRun],
  ["paid", "1. Empty database to first pay: paystubs to money", ["first"], go.firstPay],
  ["mixed", "3. Part deposit, part check", ["first"], go.mixedRun],
  ["adminApproves", "2. The administrator is the only second approver", ["first"], go.administratorApproves],
  ["more", "4. More pay options", ["ready"], go.moreOptions],
  ["bonusPaid", "4. A bonus on an extra payday", ["more", "first"], go.bonus],
  ["contractorPaid", "4. A contractor, by check and outside the app", ["more"], go.contractor],
  ["deposited", "4. A contractor deposit uploaded before its payday", ["more"], go.contractorDeposit],
  ["abroadPaid", "4. A contractor abroad, paid outside the app", ["more"], go.contractorAbroad],
  ["finalPaid", "4. A final pay", ["more", "first"], go.finalPay],
  ["earlier", "Extra: a final pay dated before a calculated payroll", ["more", "approved:run2"], go.earlierFinalPay],
  // Before anything else is corrected: a paycheck followed by a correction goes to the CPA by design (CANNOT_REPEAT).
  ["later", "Extra: a correction that leaves later paychecks alone", ["approved:run2"], go.laterPaycheckUnchanged],
  ["short", "5. An underpaid correction after the file was sent", ["more", "paid"], go.underpaid],
  ["order", "5. A payday out of order", ["more", "approved:run2"], go.outOfOrder],
  ["taxes", "6. Taxes due and a deposit", ["first"], go.taxesDue],
  ["over", "6. A credit from an overpaid final pay", ["taxes", "approved:final"], go.overpaid],
  ["reads", "7. The accountant reads a run", ["first", "cosigned"], go.accountantReads],
  ["rotated", "Extra: key rotation, then a direct deposit file", ["more", "first"], go.keyRotation],
  ["yearly", "Extra: contractor payments that wait, and an earlier payday", ["more"], go.contractorYear],
  ["final", "Extra: a final return before the quarter ends", ["first"], go.finalReturn],
  ["onlyCheck", "Extra: the only person paid by check is taken back", ["deposited"], onlyCheck],
  ["quarter", "6. The clock passes the end of the quarter", ["first"], go.afterTheQuarter],
  ["filed", "6. The quarterly return", ["quarter"], go.quarterlyReturn],
  ["wages", "Extra: a wage file with Social Security numbers", ["quarter", "approved:run2"], go.wageFile],
  ["access", "9. Who may call what", ["first"], accessMatrix],
  // Last, because the later run moves on to the next January.
  ["newYear", "Extra: pay across New Year, and taking back what never went out", ["deposited", "paid"], acrossNewYear],
];

const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const keep = process.argv.includes("--keep");
const from = option("from");
const PLACE = path.join(WORK, "context.json");
const resultsOf = (clock) => path.join(WORK, `results-${clock}.json`);

/** One child for each clock, because every module reads its dates once at the start. */
function everyClock() {
  const clocks = option("clock") ? [option("clock")] : CLOCKS;
  if ((keep || from) && clocks.length > 1) throw new Error("--keep and --from need one --clock");
  fs.mkdirSync(WORK, { recursive: true });
  const runs = [];
  for (const clock of clocks) {
    const days = clock === "today" ? 0 : daysBetween(realToday, clock);
    if (!Number.isInteger(days) || (clock !== "today" && days < 1)) throw new Error(`--clock=${clock}: use "today" or a later date such as 2027-07-14`);
    console.log(`\n########## Clock: ${clock === "today" ? `today, ${realToday}` : `${clock}, ${days} days ahead`} ##########`);
    fs.rmSync(resultsOf(clock), { force: true });
    const child = spawnSync(process.execPath, [process.argv[1], ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, PAYROLL_CONNECTED_CLOCK: clock, PAYROLL_CONNECTED_AHEAD_DAYS: String(days) } });
    const kept = fs.existsSync(resultsOf(clock)) ? JSON.parse(fs.readFileSync(resultsOf(clock), "utf8")) : [];
    const crashed = ![0, 1].includes(child.status) || !kept.length;
    if (crashed) kept.push({ journey: "The run itself", state: "STOPPED", what: "It ended early", detail: `status ${child.status ?? child.signal}; see the output above` });
    runs.push({ clock, results: kept, crashed });
  }
  return table(runs);
}

async function oneClock(clock) {
  const save = () => fs.writeFileSync(resultsOf(clock), JSON.stringify(results), { mode: 0o600 });
  let stop = () => {};
  try {
    let ctx = {};
    let journeys = JOURNEYS;
    if (from) {
      const start = JOURNEYS.findIndex(([, name]) => name.startsWith(from));
      if (start < 0) throw new Error(`No journey starts with "${from}"`);
      journeys = JOURNEYS.slice(start);
      const { calls, ...rest } = JSON.parse(fs.readFileSync(PLACE, "utf8"));
      if (rest.clock !== clock) throw new Error(`The kept stack was made with --clock=${rest.clock}`);
      ctx = rest;
      for (const [k, v] of calls) accepted.set(k, v);
      if (ctx.ahead && ctx.ahead !== ahead) await moveClock(ctx.ahead);
    } else {
      stopStack();
      console.log(`Snapshot sha256 ${sync()}`);
      startStack();
      installClock();
      stop = await serve(readState());
      begin("Before the journeys");
      same("The database is on the chosen day", sql("select (now() at time zone 'America/Denver')::date"), today);
      if (ahead) {
        const other = sqlJson("select p.proname name from pg_proc p join pg_namespace n on n.oid=p.pronamespace where(n.nspname='workforce' or n.nspname='public' and p.proname like 'payroll%') and p.prosrc ~* '\\m(current_date|current_timestamp|localtimestamp|statement_timestamp|transaction_timestamp)\\M' order by 1").map((x) => x.name);
        check("Every payroll database function reads the clock that moves", !other.length, `These read another one: ${other.join(", ")}`);
      }
    }
    Object.assign(ctx, { clock, done: ctx.done ?? {}, db: new Backend(readState()), ui: {} });
    if (from) await setup.signInOnScreen(ctx, ...["pm1", "pm2", "admin", "s1", "s2", "s3", "cpa"].filter((key) => ctx[key]?.secret));
    const ready = (need) => (need.startsWith("approved:") ? !!ctx.approved?.[ctx[need.slice(9)]] : JOURNEYS.some(([id]) => id === need) ? !!ctx.done[need] : !!ctx[need]);
    const nameOf = (need) => JOURNEYS.find(([id]) => id === need)?.[1] ?? need;
    for (const [id, name, needs, journey] of journeys) {
      begin(name);
      const missing = needs.filter((need) => !ready(need));
      if (missing.length) blocked(`It needs what did not finish: ${missing.map(nameOf).join("; ")}`);
      else try {
        // Sign-ins last an hour; a full run can take longer.
        for (const key of ["pm1", "pm2", "admin", "s1", "s2", "s3", "cpa"]) if (ctx[key]?.secret) await ctx.db.signInTwice(ctx[key]);
        await journey(ctx);
        ctx.done[id] = true;
      } catch (error) { stopped(error.message); }
      const { db: _db, ui: _ui, ...rest } = ctx;
      fs.writeFileSync(PLACE, JSON.stringify({ ...rest, calls: [...accepted] }), { mode: 0o600 });
      save();
    }
  } finally {
    if (results.length) save();
    await Screen.closeAll();
    if (!from && !keep) { stop(); stopStack(); }
  }
  return results.some((r) => ["DEFECT", "STOPPED", "BLOCKED"].includes(r.state)) ? 1 : 0;
}

const mine = process.env.PAYROLL_CONNECTED_CLOCK;
process.exit(mine ? await oneClock(mine) : everyClock());
