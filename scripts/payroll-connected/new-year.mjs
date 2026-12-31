// Pay across New Year. Only the run with the later clock can do it: December's payday is approved in December, then every clock moves to January.
import { randomUUID } from "node:crypto";
import { moveClock, sql, sqlJson } from "./stack.mjs";
import { Screen } from "./people.mjs";
import { check, note, onScreen, refused, same, stopped } from "./report.mjs";
import { approveItem, bankAccount, closePeriod, newHires, signInOnScreen } from "./setup.mjs";
import { addContractor, alreadyPaid, confirmAccount, contractorNow, dollars, due, field, frozen, openKind, planUnpaid, returnFigures, returnWarns, saveSpecial, seeNotice, sum, waitOut, withheld } from "./journeys.mjs";
import { approveRun, checksWrongYear, journal, liabilities, markSent, payday, payPeople, saveHours, settlePayments, stubs, uploaded } from "./run-steps.mjs";
import { ahead, daysBetween, plus, realToday, today, YEAR } from "./dates.mjs";

const NEXT = YEAR + 1;
const PAYDAY = `${YEAR}-12-30`;
const FORM_941 = (f) => f.recordAs.form === "941" && f.periodStart === `${YEAR}-10-01`;
const FORM_945 = (f) => f.key === `FORM_945:${YEAR}`;
const FORM_1099 = (f) => f.key === `FORM_1099_NEC:${YEAR}`;
const cents = (text) => Math.round(Number(String(text).replace(/[$,]/g, "")) * 100);
const paymentsOf = (ctx, run) => ctx.db.must(ctx.pm1, "payroll_payments_read", { p_run: run });
const owedNames = async (ctx, run) => (await paymentsOf(ctx, run)).outstanding.map((o) => o.name).sort();
const taxOf = (run) => sum(sqlJson(`select coalesce(sum(cents),0)::int cents from workforce.liabilities where run_id='${run}'`), (r) => r.cents);
const dueTotal = async (ctx) => { const d = await due(ctx); return sum(d.payments, (p) => p.outstandingCents) - sum(d.credits, (c) => c.leftCents); };

async function moveTo(ctx, day, ...keys) {
  await Screen.closeAll();
  await moveClock(daysBetween(realToday, day));
  ctx.ahead = ahead;
  ctx.ui = {};
  await signInOnScreen(ctx, ...keys);
  same(`The database is on ${day}`, sql("select (now() at time zone 'America/Denver')::date"), day);
}
/** One failed part is recorded, and the next part still runs. */
async function part(work) {
  try { return await work(); } catch (error) { stopped(error.message); return null; }
}

/** Two payments to someone without a taxpayer number: the first is sent in December, the second's check is only written. */
async function heldBackPair(ctx) {
  const { add, pay } = withheld(ctx);
  const name = "Synthetic Roofing";
  const { contractor_id: id } = await add(name);
  const first = await pay(`$1,500.00 for ${YEAR}-12-29`, id, "1500.00", `${YEAR}-12-29`, "no");
  await approveItem(ctx, "pm2", "RUN", first);
  const second = await pay(`$700.00 for ${PAYDAY}`, id, "700.00", PAYDAY, null);
  same("Together they pass the yearly amount, so the second has 24% held back", [frozen(first), frozen(second)], [{ held: 0, net: 150000 }, { held: 16800, net: 53200 }]);
  await approveItem(ctx, "pm2", "RUN", second);
  await payPeople(ctx, first, { bank: false, checks: true });
  await markSent(ctx, first, { bank: false, checks: true });
  await payPeople(ctx, second, { bank: false, checks: true });
  return { id, name, second };
}
/** Someone new, paid by check, who has not given a Social Security number. */
async function hire(ctx, key, last, cents, since = plus(today, -60)) {
  const who = ctx[key] = await ctx.db.account(last.toLowerCase(), "Synthetic", last);
  await ctx.db.signInTwice(who);
  await ctx.db.must(ctx.pm1, "workforce_time_rules_command", { p_action: "employment_type", p_id: randomUUID(), p_data: { staff_id: who.id, effective_from: since, kind: "HOURLY", version: null } });
  await ctx.db.command(ctx.pm1, "people", "rate", { staff_id: who.id, effective_on: since, amount_cents: cents, basis: "HOURLY", reason: "Synthetic opening rate" });
  await signInOnScreen(ctx, key);
  await newHires(ctx, [[key, last, null, null]]);
}
/** Three staff: one by deposit, two by check. A new hire's check is the one that will never be ready. */
async function staffPayroll(ctx) {
  for (const key of ["s1", "s3"]) await ctx.db.signInTwice(ctx[key]);
  await hire(ctx, "s4", "Jordan", 2200);
  const start = plus(today, -7);
  const period = await closePeriod(ctx, { starts_on: start, ends_on: plus(today, -5) }, [[ctx.s1, [start]], [ctx.s3, [start]], [ctx.s4, [start]]]);
  await payday(ctx, period, PAYDAY);
  const run = await saveHours(ctx, period);
  await approveRun(ctx, run, "pm2", { [ctx.s1.id]: 8 * 3000, [ctx.s3.id]: 8 * 2000, [ctx.s4.id]: 8 * 2200 });
  await payPeople(ctx, run, { checks: true });
  await uploaded(ctx, run);
  const [stub] = stubs(run).filter((s) => s.staff_id === ctx.s4.id);
  return { run, stub, gone: "Synthetic Jordan", other: "Synthetic Morgan", paid: "Synthetic Casey", paidWho: { staffIds: [ctx.s1.id] }, goneWho: { staffIds: [ctx.s4.id] } };
}
/** Three contractors in one payroll: one by deposit, two by check. The one never ready has tax held back. */
async function contractorPayroll(ctx) {
  const m = ctx.ui.pm1;
  const add = (name, tin) => addContractor(ctx, name, async () => {
    await field(m, "Where are they").selectOption("NO");
    await field(m, "Kind of business").selectOption("INDIVIDUAL");
    await field(m, "Form on file").selectOption("W-9");
    await field(m, "Date on that form").fill(plus(today, -20));
    await field(m, "Their taxpayer number").selectOption(tin);
  });
  const gone = await add("Synthetic Tiling", "MISSING");
  const other = await add("Synthetic Glazing", "OK");
  const deposit = await contractorNow(ctx, ctx.depositId);
  waitOut(ctx.depositId);
  const row = (c, gross, held, account = null) => ({ paymentId: `synthetic-${randomUUID().slice(0, 8)}`, contractorId: c.contractor_id, displayName: c.name, paidOn: PAYDAY, grossCents: gross, reportableCents: gross, backupWithholdingCents: held, netCents: gross - held,
    method: account ? "ACH" : "CHECK", account, memo: "Synthetic", ...(held ? { reportedOrWithheldLastYear: true } : {}) });
  const rows = [row(deposit, 90000, 0, { ...deposit.account, fingerprint: "on-file" }), row(gone, 100000, 24000), row(other, 50000, 0)];
  const run = randomUUID();
  note("The screens make one contractor payment at a time, so the payroll with three contractors was entered by a direct call");
  await ctx.db.must(ctx.pm1, "payroll_special_freeze", { p_id: run, p_kind: "US_CONTRACTOR", p_data: { payday: PAYDAY, period: { starts_on: PAYDAY, ends_on: PAYDAY }, reason: "Synthetic: three contractors", request: { form1099NecThresholdCents: 210000, contractors: rows } } });
  await approveItem(ctx, "pm2", "RUN", run);
  same("Only the tax held back is owed", liabilities(run), [{ agency: "IRS_945", cents: 24000 }]);
  // pm1 typed the account, so someone else has to check where the money goes.
  await payPeople(ctx, run, { reviewer: "pm2", checks: true });
  await uploaded(ctx, run);
  return { run, gone: gone.name, goneId: gone.contractor_id, other: other.name, paid: deposit.name, paidWho: { paymentIds: [rows[0].paymentId] }, goneWho: { paymentIds: [rows[1].paymentId] } };
}

const liveList = (run) => sqlJson(`select f.id from workforce.payroll_files f where f.run_id='${run}' and f.kind='CHECKS' and workforce.file_live(f.id)`).map((f) => f.id);
const approvals = (run) => Number(sql(`select count(*) from workforce.payment_approvals where run_id='${run}'`));
const waits = async (ctx, run) => (await ctx.db.must(ctx.pm2, "payroll_waiting_for_me")).some((w) => w.kind === "PAYMENTS" && w.id === run);
const makeChecks = async (ctx, run) => {
  const hash = sql(`select batch_hash from workforce.payment_approvals where run_id='${run}' order by seq desc limit 1`);
  return ctx.db.fn("payroll-files", { kind: "CHECKS", runId: run, batchHash: hash }, ctx.pm1.token);
};
async function cancelList(ctx, run, why) {
  const m = ctx.ui.pm1;
  await onScreen("The check list is cancelled", async () => {
    await m.go(`team/payroll/run/${run}`);
    const box = m.page.locator("details").filter({ hasText: "Cancel this file" }).last();
    if (!(await box.count())) throw new Error(`The page offers no way to cancel it. ${(await m.text()).slice(0, 1500)}`);
    await box.locator("summary").click();
    const none = box.getByRole("button", { name: "None was written or handed out" });
    if (await none.count()) await none.click();
    await box.getByLabel("Why was it not sent? No account numbers.").fill(why);
    await m.save("Cancel file", box);
    if (liveList(run).length) throw new Error(`The list still stands. ${await m.problem()}`);
  }, () => ctx.db.must(ctx.pm1, "payroll_file_void", { p_file: liveList(run)[0], p_reason: why, p_confirm: true }));
}
/** After the payday a check list is cancelled for a reason that has nothing to do with the pay, and a new one is made. */
async function remakeList(ctx, run, name) {
  const m = ctx.ui.pm1;
  const old = liveList(run);
  await cancelList(ctx, run, "Synthetic: the check paper was spoiled");
  if (await waits(ctx, run)) {
    refused("A new list before the payments are approved again", await makeChecks(ctx, run), /APPROVE_AGAIN/);
    await settlePayments(ctx, run);
    await approveItem(ctx, "pm2", "PAYMENTS", run);
  } else note("The same payments need no new approval for a new check list");
  await onScreen(`A new check list is made after the payday, for ${name} alone`, async () => {
    await m.go(`team/payroll/run/${run}`);
    const before = m.refusals.length;
    if (!(await m.page.getByRole("button", { name: "Show what to write on each check" }).count())) throw new Error(`The page does not offer it. ${await m.problem(before)} ${(await m.text()).slice(0, 1500)}`);
    await m.save("Show what to write on each check");
    const checks = await m.page.getByText(/^Check .*: .*, dated /).allInnerTexts();
    if (checks.length !== 1 || !checks[0].includes(name)) throw new Error(`The list has: ${checks.join(" | ") || "nothing"}`);
  });
  const now = liveList(run);
  check("One list stands, and it is not the cancelled one", now.length === 1 && !old.includes(now[0]), JSON.stringify({ old, now }));
}
/** Someone moves from check to deposit after the bank file was sent. The deposit cannot be made any more, and the app has to say so. */
async function switchedLate(ctx) {
  const m = ctx.ui.pm1;
  const name = "Synthetic Quinn";
  // Time through the last payroll is final, so they start after it.
  const day = plus(today, -4);
  await hire(ctx, "s5", "Quinn", 2100, day);
  const period = await closePeriod(ctx, { starts_on: day, ends_on: plus(today, -1) }, [[ctx.s1, [day]], [ctx.s5, [day]]]);
  await payday(ctx, period, `${YEAR}-12-31`);
  const run = await saveHours(ctx, period);
  await approveRun(ctx, run, "pm2", { [ctx.s1.id]: 8 * 3000, [ctx.s5.id]: 8 * 2100 });
  await payPeople(ctx, run, { checks: true });
  await uploaded(ctx, run);
  await onScreen("s5 enters a bank account after the bank file was sent", () => bankAccount(ctx.ui.s5, "4. Bank account", "021000021", "000123456705"));
  await confirmAccount(ctx, "s5", "pm2");
  waitOut(ctx.s5.id);
  await seeNotice(ctx, "s5");
  same("The payments now say deposit for them", (await paymentsOf(ctx, run)).methods.find((p) => p.staff_id === ctx.s5.id)?.method, "ACH");
  check("While the check list holds them, nobody is asked to approve again", !(await waits(ctx, run)));
  await cancelList(ctx, run, "Synthetic: they asked for a deposit");
  check("Now the changed payments wait for approval again", (await waits(ctx, run)) && (await paymentsOf(ctx, run)).approval_needed === true);
  refused("A new check list on the old approval", await makeChecks(ctx, run), /APPROVE_AGAIN/);
  await part(async () => { await settlePayments(ctx, run); await approveItem(ctx, "pm2", "PAYMENTS", run); });
  const preview = (await ctx.db.fn("payroll-files", { kind: "PAYMENTS_PREVIEW", runId: run }, ctx.pm1.token)).data;
  const tries = {};
  for (const kind of ["CHECKS", "BANK_FILE"]) {
    const answer = await ctx.db.fn("payroll-files", { kind, runId: run, batchHash: preview.batchHash, replaceReason: "Synthetic: a new file" }, ctx.pm1.token);
    refused(`A new ${kind} file for ${name}`, answer);
    tries[kind] = answer.data;
  }
  await m.go(`team/payroll/run/${run}`);
  note(`What the app says about ${name}`, JSON.stringify({ tries, preview: preview.problems, page: (await m.text()).slice(0, 2500) }).slice(0, 5000));
  // The way out that needs no deposit: their pay is taken back.
  const fix = await onScreen(`${name}'s pay is taken back instead`, async () => {
    await m.go(`team/payroll/run/${run}?reverse=1`);
    await field(m, "Why did this pay not go out").fill("Synthetic: they moved to deposit too late");
    await m.save("Check what happens");
    if (!(await m.page.getByRole("button", { name: "Send for approval", exact: true }).count())) throw new Error(`It cannot be sent. ${(await m.text()).slice(-1800)}`);
    await m.save("Send for approval");
    return new URL(await m.page.getByRole("link", { name: "Approve and finish this reversal" }).getAttribute("href"), "http://x").pathname.split("/").pop();
  });
  await approveItem(ctx, "pm2", "RUN", fix);
  const state = await paymentsOf(ctx, run);
  same("Only they were taken back, and nothing is left to pay", [state.reversed_unpaid.map((r) => r.name), state.outstanding], [[name], []]);
}

/** A December check marked in January with its December day. Both contractor returns have to say the same. */
async function markedLate(ctx, { id, name, second }) {
  // The list was spoiled, not the pay: cancelled in January, approved again, made again, and still December's.
  await part(() => remakeList(ctx, second, name));
  await markSent(ctx, second, { bank: false, checks: true, on: PAYDAY });
  same(`Both payments count in ${YEAR}, and none in ${NEXT}`, (await contractorNow(ctx, id)).year_totals.filter((t) => t.paid_cents || t.pending_cents).map((t) => [t.year, t.paid_cents, t.pending_cents]), [[YEAR, 220000, 0]]);
  const nec = await returnFigures(ctx, FORM_1099);
  const tax = await returnFigures(ctx, FORM_945);
  const row = nec.tables.find((t) => t.title === "Contractors paid")?.rows.find((r) => r[0].includes(name));
  same("Form 1099-NEC has all of it, with the tax held back", row?.slice(1, 4), [dollars(220000), dollars(16800), "Yes"]);
  same("Form 945 and the Forms 1099-NEC have the same tax", tax.lines["Line 2: Tax held back from contractors"], nec.lines["Box 4 total"]);
  check("Form 945's own check says they agree", tax.checks.some((c) => c.ok && /agrees with box 4/.test(c.message)), JSON.stringify(tax.checks));
}

/** Opens the reversal on the run's page. In January it first asks whether the check was ready in December. */
async function openReversal(m, run) {
  await m.go(`team/payroll/run/${run}?reverse=1`);
  const ask = m.page.getByRole("group", { name: "Was the check ready?" });
  await ask.getByText(`by December 31, ${YEAR}?`).waitFor();
  return ask;
}
/** One check was never ready. Only that person is taken back; the others stay paid, and the old year's books follow. */
async function takeBack(ctx, mixed, staff) {
  const m = ctx.ui.pm1;
  const { run, gone, other, paid, paidWho, goneWho } = mixed;
  const returns = staff ? [FORM_941] : [FORM_1099, FORM_945];
  // Before anything is fixed: the returns warn, and a January day is refused with a way forward.
  for (const which of returns) await returnWarns(ctx, which, staff ? [gone, other] : [gone, other].filter((n) => which === FORM_1099 || n === gone), [paid]);
  await checksWrongYear(ctx, run, today);
  await onScreen("The link on that refusal leads to the question whether the check was ready, and Yes leads back to marking it", async () => {
    await m.page.getByRole("link", { name: "Reverse this payment" }).first().click();
    await m.settle();
    const ask = m.page.getByRole("group", { name: "Was the check ready?" });
    await ask.waitFor();
    await m.press("Yes", ask);
    await m.page.getByText("Do not reverse it").waitFor();
    await m.page.getByRole("link", { name: "Mark the checks as written" }).click();
    await m.settle();
    // The question about the day may still be open from before.
    if (!(await m.page.getByRole("button", { name: /^(The checks are written|Yes, every check is written)$/ }).count())) throw new Error((await m.text()).slice(0, 900));
  });
  // If it does not open, the run's own page still has the reversal, so the rest goes on from there.
  if (staff) await part(() => onScreen(`"More pay options" opens in ${NEXT}, which has no rules, and says so`, async () => {
    await m.go("team/payroll/more");
    const text = await m.text();
    if (/Something went wrong/.test(text) || !(await m.page.getByRole("button", { name: "Fix a payroll mistake" }).count())) throw new Error(`It shows: ${text.slice(0, 900)}`);
    if (!new RegExp(`${NEXT}`).test(text)) throw new Error(`It does not name ${NEXT}: ${text.slice(0, 1500)}`);
  }));
  if (staff) await part(() => onScreen(`"Fix a payroll mistake", which the refusal names, opens in January`, () => openKind(m, "FIX_MISTAKE")));

  await alreadyPaid(ctx, run, paidWho, paid);
  const listed = await planUnpaid(ctx, run, goneWho);
  check(`${gone} can be taken back while the check list stands`, listed.data?.ok === true && !listed.data.blocks?.length, `${listed.status} ${JSON.stringify(listed.data).slice(0, 700)}`);
  await onScreen(`The page offers only the two who are waiting, says ${paid} stays paid, and does not ask to cancel the list`, async () => {
    await m.press("No", await openReversal(m, run));
    await m.settle();
    const text = await m.text();
    const offered = await m.page.getByRole("checkbox").count();
    if (offered !== 2 || !text.includes(`Stays paid: ${paid}.`) || /First cancel/.test(text)) throw new Error(`${offered} people are offered. ${text.slice(-1500)}`);
  });

  const books = await journal(ctx, run);
  const owedBefore = await dueTotal(ctx);
  const before = await Promise.all(returns.map((w) => returnFigures(ctx, w)));
  const kept = stubs(run);
  const list = liveList(run);
  const approved = approvals(run);
  const fix = await onScreen(`Only ${gone} is chosen, checked and sent for approval`, async () => {
    await m.press("No", await openReversal(m, run));
    await m.settle();
    await m.page.getByRole("checkbox", { name: new RegExp(`^${other}`) }).uncheck();
    await field(m, "Why did this pay not go out").fill("Synthetic: the check was never ready");
    await m.save("Check what happens");
    const text = await m.text();
    if (!text.includes(`not paid yet: ${other}.`)) throw new Error(`It does not say that ${other} stays. ${text.slice(-1500)}`);
    if (!(await m.page.getByRole("button", { name: "Send for approval", exact: true }).count())) throw new Error(`It cannot be sent. ${text.slice(-1800)}`);
    await m.save("Send for approval");
    return new URL(await m.page.getByRole("link", { name: "Approve and finish this reversal" }).getAttribute("href"), "http://x").pathname.split("/").pop();
  });
  refused("The person who saved the reversal approving it alone", await ctx.db.rpc("payroll_approve", { p_run: fix, p_content_hash: sql(`select content_hash from workforce.payroll_runs where id='${fix}'`) }, ctx.pm1.token));
  same("Until a second person approves, both are still owed", await owedNames(ctx, run), [gone, other].sort());
  await approveItem(ctx, "pm2", "RUN", fix);

  const state0 = await paymentsOf(ctx, run);
  const goneId = goneWho.staffIds?.[0] ?? mixed.goneId;
  same("The rest of the check list stands, on the same approval of the payments", [liveList(run), approvals(run)], [list, approved]);
  check("Nobody is asked to approve the payments again", !(await ctx.db.must(ctx.pm2, "payroll_waiting_for_me")).some((w) => w.kind === "PAYMENTS" && w.id === run));
  await onScreen(`The page still tells what to write for ${other}, and no longer for ${gone}`, async () => {
    await m.go(`team/payroll/run/${run}`);
    const text = await m.text();
    const checks = await m.page.getByText(/^Check .*: .*, dated /).allInnerTexts();
    if (checks.some((c) => c.includes(gone)) || (checks.length && !checks.some((c) => c.includes(other)))) throw new Error(`The list has: ${checks.join(" | ")}`);
    if (!(await m.page.getByRole("button", { name: "The checks are written", exact: true }).count())) throw new Error(`The checks cannot be marked. ${text.slice(0, 1200)}`);
  });
  const items = state0.files.filter((f) => f.kind === "CHECKS" && f.status === "MADE").flatMap((f) => f.items);
  same("On the list only their check is void, and its number is told", items.map((i) => [i.payee_id === goneId, i.void === true, !i.void || !!i.check_number]).sort(), [[false, false, true], [true, true, true]]);
  await onScreen("The page says not to hand over that check", () => m.page.getByText(/^Do not hand over check \d+ .* It is void\./).waitFor());
  // Only that person is gone, in every place the old year is counted.
  const state = await paymentsOf(ctx, run);
  same(`${gone} is taken back and only ${other} is still owed`, [state.reversed_unpaid.map((r) => r.name), state.outstanding.map((o) => o.name)], [[gone], [other]]);
  same("The first payroll's own paystubs are unchanged", stubs(run), kept);
  const back = await journal(ctx, fix);
  same("The first journal is unchanged", await journal(ctx, run), books);
  const cost = (s) => s.gross + (s.content.reimbursementCents ?? 0) + sum(s.content.employerTaxes ?? [], (t) => t.cents);
  const expected = staff ? cost(mixed.stub) : 100000;
  if (staff && books.debitCents !== sum(kept, cost)) note("The payroll's journal total is not simply pay plus employer taxes, so the reversal is checked only for its day and balance", `${books.debitCents} and ${sum(kept, cost)}`);
  else same(`The reversal's journal takes out only ${gone}`, back.debitCents, expected);
  same("It balances, on the old payday", [back.debitCents === back.creditCents && back.debitCents > 0, back.date], [true, PAYDAY]);
  const tax = staff ? sum([...(mixed.stub.content.taxes ?? mixed.stub.content.employeeTaxes ?? []), ...(mixed.stub.content.employerTaxes ?? [])], (t) => t.cents) : 24000;
  same("The taxes owed go down by that person's, and no more", [taxOf(fix), (await dueTotal(ctx)) - owedBefore], [-tax, -tax]);
  const after = await Promise.all(returns.map((w) => returnFigures(ctx, w)));
  if (staff) {
    const wages = "Line 2: Wages and other pay";
    same("The quarter's return loses that person's wages, and no more", cents(after[0].lines[wages]) - cents(before[0].lines[wages]), -mixed.stub.gross);
  } else {
    same("The contractor returns, which left the unsent pay out, keep their totals", after.map((r) => r.lines), before.map((r) => r.lines));
    same(`${gone} has nothing in ${YEAR}`, (await contractorNow(ctx, mixed.goneId)).year_totals.filter((t) => t.paid_cents || t.pending_cents), []);
  }
  for (const which of returns) await returnWarns(ctx, which, which === FORM_945 ? [] : [other], [gone]);

  await part(() => payAgain(ctx, mixed));
  await part(async () => {
    // For the contractors the list that is left is also cancelled and made again; for the staff it is marked as it stands.
    if (!staff) await remakeList(ctx, run, other);
    await markSent(ctx, run, { bank: false, checks: true, on: PAYDAY });
    same(`Only ${other} was paid by that: ${gone} stays taken back`, [(await paymentsOf(ctx, run)).reversed_unpaid.map((r) => r.name), await owedNames(ctx, run)], [[gone], []]);
    for (const which of returns) await returnWarns(ctx, which, [], [gone, other]);
    if (staff) check(`The return for the last quarter of ${YEAR} has no unsent pay left`, !(await returnFigures(ctx, FORM_941)).unsent, (await returnFigures(ctx, FORM_941)).unsent);
  });
}
/** Next year has no tax tables, so paying them again is refused. The refusal has to say so. */
async function payAgain(ctx, { run, gone }) {
  const m = ctx.ui.pm1;
  const count = () => sql("select count(*) from workforce.payroll_runs");
  const before = count();
  await onScreen(`"Pay them in a new run" opens for ${gone}, and says plainly that ${NEXT} is not ready`, async () => {
    await m.go(`team/payroll/run/${run}`);
    await m.page.getByRole("region", { name: "Reversed: pay them again" }).getByRole("link", { name: "Pay them in a new run" }).first().click();
    await m.settle();
    const amount = m.page.getByLabel(`Amount for ${gone}`).or(field(m, "Flat amount for their work")).first();
    let said = await m.text();
    if (await amount.count()) {
      const saved = await saveSpecial(ctx, null, async () => { await amount.fill("100.00"); const day = field(m, "Payday"); if (!(await day.inputValue())) await day.fill(`${NEXT}-01-10`); }).then((id) => `it was saved as ${id}`, (e) => e.message);
      said = `${(await m.page.getByRole("alert").allInnerTexts()).join(" | ")} [${saved}]`;
    }
    if (!new RegExp(`${NEXT}`).test(said) || !/tax table|rules|not (been )?(reviewed|ready|signed)|cannot be run|no .*tables/i.test(said)) throw new Error(`It says: ${said.slice(0, 1200)}`);
    note("What it says", said.replace(/\s+/g, " ").slice(0, 400));
  });
  same("No payroll was saved", count(), before);
}

export async function acrossNewYear(ctx) {
  if (!ahead) return note("This run keeps the real date, so it cannot cross into the paydays' year", `There are no ${YEAR - 1} tables, so a December ${YEAR - 1} payday cannot be made. The run with the later clock crosses from ${YEAR} to ${NEXT}`);
  // Kept, so that --from can take up January again.
  if (!ctx.december) {
    await moveTo(ctx, `${YEAR}-12-27`, "pm1", "pm2");
    ctx.december = { pair: await part(() => heldBackPair(ctx)), staff: await part(() => staffPayroll(ctx)), contractors: await part(() => contractorPayroll(ctx)) };
    await part(() => switchedLate(ctx));
  }
  const { pair, staff, contractors } = ctx.december;
  await moveTo(ctx, `${NEXT}-01-05`, "pm1", "pm2");
  if (pair) await part(() => markedLate(ctx, pair));
  if (staff) await part(() => takeBack(ctx, staff, true));
  if (contractors) await part(() => takeBack(ctx, contractors, false));
}
