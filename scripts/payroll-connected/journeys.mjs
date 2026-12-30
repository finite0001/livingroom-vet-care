// The nine journeys. Each one leaves the database as the next one needs it.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { moveClock, readState, serveFunctions, sql, sqlJson } from "./stack.mjs";
import { Screen } from "./people.mjs";
import { check, note, onScreen, pass, refused, same } from "./report.mjs";
import { approveItem, bankAccount, closePeriod, FAMLI_ID, OLD_UI, signInOnScreen, WITHHOLDING } from "./setup.mjs";
import { approveRun, books, latestRun, liabilities, markSent, payday, paydayNextYear, payPeople, saveHours, stubs, uploaded } from "./run-steps.mjs";
import { ahead, daysBetween, paydays, periods, plus, QUARTER, quarterEnd, quarterStart, realToday, today, YEAR } from "./dates.mjs";

/** Journey 8 comes first in time: hours are in, but nobody has signed the tax year. */
export async function unsignedYear(ctx) {
  const start = periods[0].starts_on;
  ctx.period1 = await closePeriod(ctx, periods[0], [[ctx.s1, [plus(start, 1), plus(start, 2), plus(start, 3)]], [ctx.s2, [plus(start, 1), plus(start, 2)]]]);
  await payday(ctx, ctx.period1, paydays[0]);
  const m = ctx.ui.pm1;
  await onScreen(`Saving hours for a payday in unsigned ${YEAR} is refused, with the reason and a link`, async () => {
    await m.go("team/payroll");
    await m.page.getByLabel("Pay period").selectOption(ctx.period1);
    await m.settle();
    if (await m.page.getByRole("button", { name: "Close pay period" }).count()) await m.save("Close pay period");
    const said = await m.save("Save these hours").then(() => "it was saved", (e) => e.message);
    if (!said.includes("TAX_YEAR_NOT_SIGNED") || !said.includes(`${YEAR} tax tables have not been reviewed`)) throw new Error(said);
    if (!(await m.page.locator(`a[href*="/payroll/year/${YEAR}"]`).count())) throw new Error("There is no link to the year check");
  });
  same("No pay run was saved", latestRun(ctx.period1), "");
}
export async function firstHours(ctx) {
  ctx.run1 = await saveHours(ctx, ctx.period1);
  // 8 hours a day at 30.00 and 25.00.
  ctx.gross1 = { [ctx.s1.id]: 3 * 8 * 3000, [ctx.s2.id]: 2 * 8 * 2500 };
}

/** Journey 7, first half: the administrator gives the outside accountant access, who then co-signs the year with a pay manager. */
export async function accountantSigns(ctx) {
  const g = ctx.ui.admin;
  await onScreen("The administrator gives the accountant access", async () => {
    await g.go("team/payroll/accountant-access");
    await g.fill("Their email", ctx.cpa.email);
    await g.fill("Last day of access", plus(today, 200));
    await g.save("Give access");
    if (sql(`select count(*) from workforce.auditor_grants where auditor_id='${ctx.cpa.id}'`) !== "1") throw new Error(await g.problem());
  });
  await onScreen("The accountant signs in and turns on two-step sign-in", async () => {
    const s = await Screen.open(ctx.cpa);
    ctx.ui.cpa = s;
    await s.signIn();
    await s.twoStep();
    await ctx.db.signInTwice(ctx.cpa);
  });
  await onScreen(`The accountant co-signs ${YEAR}`, async () => {
    const s = ctx.ui.cpa;
    await s.go("team/payroll/accountant");
    await s.save(`Sign off ${YEAR}`);
  });
  const signed = sqlJson(`select signed_by::text signer from workforce.law_year_signoffs where year=${YEAR}`).map((x) => x.signer).sort();
  same(`${YEAR} has two signatures: a pay manager and the accountant`, signed, [ctx.pm1.id, ctx.cpa.id].sort());
}

/** A year needs two signatures. If the accountant's could not be had, the administrator signs, so the pay journeys can still run. */
export async function yearReady(ctx) {
  const count = () => Number(sql(`select count(distinct signed_by) from workforce.law_year_signoffs where year=${YEAR}`));
  if (count() < 2) {
    note("The accountant's signature is missing, so the administrator signs instead");
    await onScreen(`${YEAR}: the administrator signs`, async () => {
      await ctx.ui.admin.go(`team/payroll/year/${YEAR}`);
      await ctx.ui.admin.save(`Sign off ${YEAR}`);
    });
  }
  if (!check(`${YEAR} has two signatures`, count() >= 2, `${count()}`)) throw new Error("No payday in this year can be worked out");
}

/** The wait on a new account ends by moving its own date back in the test data. The rule and its length stay as approved. */
export function waitOut(staff) {
  sql(`set session_replication_role=replica; update workforce.bank_accounts set hold_until=(now() at time zone 'America/Denver')::date-1,written_at=written_at-interval '4 days' where staff_id='${staff}';`);
}
export async function confirmAccount(ctx, who, by) {
  const [{ id }] = sqlJson(`select id from workforce.bank_accounts where staff_id='${ctx[who].id}' order by seq desc limit 1`);
  await approveItem(ctx, by, "BANK_ACCOUNT", id);
  return id;
}

/** The payee reads the notice about their new account, which counts as their own check of it. */
export async function seeNotice(ctx, who) {
  await onScreen(`${who} sees the notice about their new account`, async () => {
    const s = ctx.ui[who];
    await s.go("team/payroll/my-details");
    const seen = s.page.getByRole("button", { name: "OK, I have seen it" });
    if (!(await seen.count())) throw new Error(`No notice. ${(await s.text()).slice(0, 600)}`);
    for (let i = 0; i < 9 && await seen.count(); i++) { await seen.first().click(); await s.settle(); }
    const left = (await ctx.db.must(ctx[who], "payroll_notices_read")).filter((n) => !n.seen_at);
    if (left.length) throw new Error(`Still unseen: ${JSON.stringify(left)}`);
  });
}
/** Journey 1, second half: hours to money. */
export async function firstRun(ctx) {
  await firstHours(ctx);
  await confirmAccount(ctx, "s1", "pm2");
  await confirmAccount(ctx, "s2", "pm2");
  const { stubs: made } = ctx.first = await approveRun(ctx, ctx.run1, "pm2", ctx.gross1);
  same("Everyone with hours has a stub", made.map((s) => s.staff_id).sort(), [ctx.s1.id, ctx.s2.id].sort());
  const held = await ctx.db.fn("payroll-files", { kind: "PAYMENTS_PREVIEW", runId: ctx.run1 }, ctx.pm1.token);
  check("While the new accounts wait, both would be paid by check and told why", held.data?.methods?.length === 2 && held.data.methods.every((m) => m.method === "CHECK" && /on hold until/.test(m.reason)), JSON.stringify(held.data).slice(0, 900));
  waitOut(ctx.s1.id);
  waitOut(ctx.s2.id);
  pass("(test data: each account's own wait was moved into the past; the 3-day rule is unchanged)");
  await seeNotice(ctx, "s1");
  await seeNotice(ctx, "s2");
}
/** The form asks for a percent above the usual payment. The payment check has to read the saved number the same way. */
export async function unusualAmountLimit(ctx) {
  const seen = (await ctx.db.fn("payroll-files", { kind: "PAYMENTS_PREVIEW", runId: ctx.run1 }, ctx.pm1.token)).data;
  check('"50 percent above usual", entered and approved on the screen, is a limit the payment check accepts', !!seen && !seen.problems?.some((p) => p.code === "INVALID_INPUT"), JSON.stringify(seen?.problems ?? seen));
}
export async function firstPay(ctx) {
  await unusualAmountLimit(ctx);
  const { file } = await payPeople(ctx, ctx.run1);
  same("The file has one deposit for each person, to the right account", file.credits.map((e) => e.account).sort(), ["000123456701", "000123456702"]);
  same("The file pays on the payday", file.dates[0], paydays[0].slice(2).replaceAll("-", ""));
  await markSent(ctx, ctx.run1);
  // In today's run this is a deposit uploaded in December for a January payday.
  const [day] = sqlJson(`select extract(year from f.sent_on)::int sent,left(q.content->>'payday',4)::int payday from workforce.payroll_file_sends f join workforce.payroll_files p on p.id=f.file_id join workforce.payroll_runs q on q.id=p.run_id where p.run_id='${ctx.run1}' and p.kind='BANK_FILE'`);
  same("The day of the upload is kept, and may be in the year before the payday", day, { sent: Number(today.slice(0, 4)), payday: YEAR });
  const before = await returnFigures(ctx, (f) => f.recordAs.form === "941" && f.periodStart === quarterStart);
  same(`The ${YEAR} return counts it by its payday`, before.lines["Line 2: Wages and other pay"], dollars(sum(stubs(ctx.run1), (s) => s.gross)));
  check("And does not call it unsent", !before.unsent, before.unsent);
  await books(ctx, ctx.run1);
}

/** Journey 3: s3 has no bank account, so this payday is part deposit, part check. s2 also changes accounts. */
export async function mixedRun(ctx) {
  await onScreen("s2 changes their own bank account", () => bankAccount(ctx.ui.s2, "4. Bank account", "021000021", "000123456703"));
  await confirmAccount(ctx, "s2", "pm2");
  const day = periods[1].starts_on;
  ctx.period2 = await closePeriod(ctx, periods[1], [[ctx.s1, [day, plus(day, 1)]], [ctx.s2, [day]], [ctx.s3, [day]]]);
  await payday(ctx, ctx.period2, paydays[1]);
  ctx.run2 = await saveHours(ctx, ctx.period2);
  const { stubs: made } = await approveRun(ctx, ctx.run2, "pm2", { [ctx.s1.id]: 2 * 8 * 3000, [ctx.s2.id]: 8 * 2500, [ctx.s3.id]: 8 * 2000 });
  const net = Object.fromEntries(made.map((s) => [s.staff_id, s.net]));
  const { file, paid } = await payPeople(ctx, ctx.run2, { checks: true });
  same("s2's new account is still waiting, so the deposit goes to the one already confirmed", file.credits.map((e) => [e.account, e.cents]).sort(), [["000123456701", net[ctx.s1.id]], ["000123456702", net[ctx.s2.id]]]);
  same("The check is s3's take-home pay", paid.filter((p) => p.method === "CHECK").map((p) => [p.payee_id, p.cents]), [[ctx.s3.id, net[ctx.s3.id]]]);
  // One person's check is still waiting, so the return must say so.
  await uploaded(ctx, ctx.run2);
  await returnWarns(ctx, (f) => f.recordAs.form === "941" && f.periodStart === quarterStart, ["Synthetic Morgan"], ["Synthetic Casey", "Synthetic Riley"]);
  await alreadyPaid(ctx, ctx.run2, { staffIds: [ctx.s1.id] }, "Synthetic Casey");
  if (!(await markSent(ctx, ctx.run2, { bank: false, checks: true }))) return;
  await returnWarns(ctx, (f) => f.recordAs.form === "941" && f.periodStart === quarterStart, [], ["Synthetic Morgan"]);
  await books(ctx, ctx.run2);
}

/** Journey 2: one pay manager left, so the administrator is the only second person. */
export async function administratorApproves(ctx) {
  const day = periods[2].starts_on;
  ctx.period3 = await closePeriod(ctx, periods[2], [[ctx.s1, [day]]]);
  await payday(ctx, ctx.period3, paydays[2]);
  ctx.run3 = await saveHours(ctx, ctx.period3);
  same("While two pay managers are active, nothing waits for the administrator", (await ctx.db.must(ctx.admin, "payroll_waiting_for_me")).filter((w) => w.id === ctx.run3), []);
  refused("The administrator approving while a second pay manager could", await ctx.db.rpc("payroll_approve", { p_run: ctx.run3, p_content_hash: sql(`select content_hash from workforce.payroll_runs where id='${ctx.run3}'`) }, ctx.admin.token));
  await ctx.db.command(ctx.admin, "workforce", "access", { time_manager: false, pay_manager: false }, ctx.pm2.id);
  try {
    await approveRun(ctx, ctx.run3, "admin", { [ctx.s1.id]: 8 * 3000 });
    await payPeople(ctx, ctx.run3, { approver: "admin" });
    await markSent(ctx, ctx.run3);
    await books(ctx, ctx.run3);
  } finally {
    // The later journeys need their second pay manager, whatever happened here.
    await ctx.db.command(ctx.admin, "workforce", "access", { time_manager: false, pay_manager: true }, ctx.pm2.id);
  }
}

const TITLES = { EXTRA_PAY: "Run extra payroll", US_CONTRACTOR: "Pay US contractors", NON_US_CONTRACTOR: "Pay non-US contractors", FINAL_PAY: "Pay someone who is leaving", FIX_MISTAKE: "Fix a payroll mistake" };
/** A label that also holds help text is matched by its start. */
export const field = (m, label) => m.page.getByLabel(new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`)).first();
export async function openKind(m, kind) {
  await m.go("team/payroll/more");
  const open = m.page.getByRole("button", { name: TITLES[kind], exact: true });
  if (!(await open.count())) throw new Error(`"${TITLES[kind]}" is not offered. ${(await m.text()).slice(0, 900)}`);
  await open.click();
  await m.settle();
}
/** Fills one of the forms, saves it, and gives back the pay run it made. */
export async function saveSpecial(ctx, kind, fill) {
  const m = ctx.ui.pm1;
  if (kind) await openKind(m, kind);
  await fill(m);
  const before = m.refusals.length;
  await m.press("Save and review");
  await m.page.waitForURL(/\/run\//, { timeout: 15_000 }).catch(async () => { throw new Error(`It was not saved. ${await m.problem(before)}`); });
  await m.settle();
  return new URL(m.page.url()).pathname.split("/run/")[1].split("/")[0];
}

/** Journey 4: a bonus on an extra payday, contractors, and a final pay. In December the next year's paydays are what these pages are used for. */
export async function moreOptions(ctx) {
  await onScreen(`More pay options are open once ${YEAR} is set up`, () => openKind(ctx.ui.pm1, "EXTRA_PAY"));
}
export async function bonus(ctx) {
  ctx.bonus = await onScreen("A bonus is entered", () => saveSpecial(ctx, "EXTRA_PAY", async (m) => {
    await field(m, "Was this pay promised").selectOption("no");
    await field(m, "Payday").or(field(m, "When should they be paid")).first().fill(paydays[3]);
    await m.page.getByLabel("Amount for Synthetic Casey").fill("250.00");
  }));
  await approveRun(ctx, ctx.bonus, "pm2", { [ctx.s1.id]: 25000 });
  await payPeople(ctx, ctx.bonus);
  await markSent(ctx, ctx.bonus);
  await books(ctx, ctx.bonus);
}
/** Adds a contractor on their page and gives back the saved record. */
export async function addContractor(ctx, name, fill) {
  const m = ctx.ui.pm1;
  return onScreen(`${name} is added`, async () => {
    await m.go("team/payroll/contractors");
    await m.page.getByRole("link", { name: "Add a contractor" }).click();
    await m.page.getByLabel("Name of the person or business").waitFor();
    await m.settle();
    await field(m, "Name of the person or business").fill(name);
    await fill(m);
    await m.save(/^Save/, m.page.locator("form").first());
    const saved = (await ctx.db.must(ctx.pm1, "payroll_contractors_read")).find((c) => c.name === name);
    if (!saved) throw new Error(`Nothing was saved. ${await m.problem()}`);
    return saved;
  });
}
export const contractorNow = async (ctx, id) => (await ctx.db.must(ctx.pm1, "payroll_contractors_read")).find((c) => c.contractor_id === id);
const yearOf = async (ctx, id) => { const t = (await contractorNow(ctx, id)).year_totals.find((x) => x.year === YEAR); return { paid: t.paid_cents, pending: t.pending_cents }; };
export const dollars = (cents) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
/** What the return itself says about one contractor: their Box 1, or null when they are not on it. */
async function returnBox1(ctx, name, year) {
  const answer = await ctx.db.fn("payroll-due", { kind: "FILING_FIGURES", year, taskId: `FORM_1099_NEC:${year}` }, ctx.pm1.token);
  if (!answer.ok) throw new Error(`The 1099 figures: ${JSON.stringify(answer.data).slice(0, 600)}`);
  const row = answer.data.tables.find((t) => t.title === "Contractors paid")?.rows.find((x) => x[0].includes(name));
  return { box1: row?.[1] ?? null, needed: answer.data.lines.find(([l]) => l === "Forms needed")?.[1] };
}
/** A return's figures as the server gives them. `which` picks it from the due list. `unsent` is the failed line about pay that is not marked as sent. */
export async function returnFigures(ctx, which) {
  const list = (await due(ctx)).filings;
  const filing = list.find(which);
  if (!filing) throw new Error(`That return is not on the list: ${JSON.stringify(list.map((f) => f.key))}`);
  const answer = await ctx.db.fn("payroll-due", { kind: "FILING_FIGURES", year: Number(filing.periodStart.slice(0, 4)), taskId: filing.key }, ctx.pm1.token);
  if (!answer.ok) throw new Error(`${filing.key}: ${JSON.stringify(answer.data).slice(0, 600)}`);
  const { lines, tables, checks } = answer.data;
  return { key: filing.key, form: filing.form, lines: Object.fromEntries(lines), tables, checks, unsent: checks.filter((c) => !c.ok && /not marked as sent/.test(c.message)).map((c) => c.message).join(" ") };
}
/** The return's page names everyone in `waiting` under "Fix before filing", and nobody in `paid`. */
export async function returnWarns(ctx, which, waiting, paid) {
  const m = ctx.ui.pm1;
  const { key, form } = await returnFigures(ctx, which);
  await onScreen(waiting.length ? `${form}, opened while ${waiting.join(" and ")} is unsent, warns before filing` : `${form} no longer calls ${paid.join(" or ")} unsent`, async () => {
    await m.go(`team/payroll/filings?return=${encodeURIComponent(key)}`);
    await m.page.getByRole("heading", { name: "Checks", exact: true }).waitFor();
    const said = (await m.page.getByRole("alert", { name: "Fix before filing" }).allInnerTexts()).join("\n").split("\n").filter((l) => /not marked as sent/.test(l)).join(" ");
    const missing = waiting.filter((n) => !said.includes(n));
    const extra = paid.filter((n) => said.includes(n));
    if (missing.length || extra.length) throw new Error(`Not named: ${missing.join(", ") || "nobody"}. Named though paid: ${extra.join(", ") || "nobody"}. The page says: ${said || "nothing about unsent pay"}`);
  });
}
export const planUnpaid = (ctx, run, who) => ctx.db.fn("payroll-calculate", { mode: "PLAN_CORRECTION", runId: run, correctionRunId: crypto.randomUUID(), mistake: "REVERSE_UNPAID", reason: "Synthetic: taken back by mistake", ...who }, ctx.pm1.token);
/** Taking back pay that did go out is refused, whoever asks. */
export async function alreadyPaid(ctx, run, who, name) {
  const answer = await planUnpaid(ctx, run, who);
  const block = answer.data?.blocks?.find((b) => b.code === "ALREADY_PAID");
  check(`Taking back the pay of ${name}, who was already paid, is refused by name`, answer.data?.ok === false && !answer.data.freeze && !!block?.message.includes(name), `${answer.status} ${JSON.stringify(answer.data).slice(0, 900)}`);
}
const PAID_ANOTHER_WAY = "Paid another way";
/** The same year rule as for checks, on a payment made by card or abroad. */
async function outsideWrongYear(ctx, run, name, payment) {
  const m = ctx.ui.pm1;
  await onScreen(`${name}'s payment for ${YEAR} is not recorded as paid in ${today.slice(0, 4)}, and the page says what to do`, async () => {
    await m.go(`team/payroll/run/${run}`);
    const form = m.page.getByRole("form", { name: `Record ${name} as paid` });
    await form.getByLabel("Day paid").fill(today);
    await form.getByText(new RegExp(`payday is in ${YEAR}, but that day is in ${today.slice(0, 4)}`)).waitFor();
    if (!(await form.getByRole("button", { name: "Record as paid", exact: true }).isDisabled())) throw new Error("The button to record it is still on");
    if (!(await form.getByRole("link", { name: "Reverse this payment" }).count())) throw new Error("There is no link to what to do next");
  });
  refused("The database recording that payment today", await ctx.db.rpc("payroll_outside_payment_save", { p_id: crypto.randomUUID(), p_run: run, p_payment: payment, p_paid_on: today }, ctx.pm1.token), new RegExp(`payday of this payment is in ${YEAR}`));
  check("It is still owed", !(await complete(ctx, run)));
}
/** Records a payment made by card or abroad, on the pay run's own page. */
async function recordOutside(ctx, run, name, reference) {
  const m = ctx.ui.pm1;
  await onScreen(`${name}'s payment is recorded as paid outside the app`, async () => {
    await m.go(`team/payroll/run/${run}`);
    const form = m.page.getByRole("form", { name: `Record ${name} as paid` });
    if (!(await form.count())) throw new Error(`"${PAID_ANOTHER_WAY}" does not list it. ${(await m.text()).slice(0, 1200)}`);
    await form.getByLabel("Day paid").fill(today);
    await form.getByLabel(/^Confirmation or reference/).fill(reference);
    await m.press("Record as paid", form);
    await m.save("Yes, record it", form);
    await m.page.getByText(`Reference: ${reference}`).waitFor();
  });
}
const complete = async (ctx, run) => (await ctx.db.must(ctx.pm1, "payroll_payments_read", { p_run: run })).payment_complete === true;

/** A US contractor paid by check, and again by card, which the card company reports and Form 1099-NEC leaves out. */
export async function contractor(ctx) {
  const m = ctx.ui.pm1;
  const name = "Synthetic Cleaning";
  const { contractor_id: id } = await addContractor(ctx, name, async () => {
    await field(m, "Where are they").selectOption("NO");
    await field(m, "Kind of business").selectOption("INDIVIDUAL");
    await field(m, "Form on file").selectOption("W-9");
    await field(m, "Date on that form").fill(plus(today, -20));
    await field(m, "Their taxpayer number").selectOption("OK");
  });
  ctx.contractorId = id;
  ctx.contractorRun = await onScreen("A contractor payment is entered", () => saveSpecial(ctx, "US_CONTRACTOR", async () => {
    await field(m, "Flat amount for their work").fill("2100.00");
    await field(m, "Payday").or(field(m, "When should")).first().fill(paydays[3]);
  }));
  await approveItem(ctx, "pm2", "RUN", ctx.contractorRun);
  same("A contractor payment has no tax", liabilities(ctx.contractorRun), []);
  same("A contractor payment has no paystub", stubs(ctx.contractorRun), []);
  same("Approved but not yet paid: nothing toward Form 1099-NEC, all of it waiting toward the year", [(await contractorNow(ctx, id)).paid_this_year_cents, await yearOf(ctx, id)], [0, { paid: 0, pending: 210000 }]);
  const { paid } = await payPeople(ctx, ctx.contractorRun, { bank: false, checks: true });
  same("One check for 2,100.00", paid.map((p) => [p.method, p.cents]), [["CHECK", 210000]]);
  await returnWarns(ctx, (f) => f.key === `FORM_1099_NEC:${YEAR}`, [name], []);
  const sent = await markSent(ctx, ctx.contractorRun, { bank: false, checks: true });
  if (sent) await returnWarns(ctx, (f) => f.key === `FORM_1099_NEC:${YEAR}`, [], [name]);

  // The payday decides the year, for the page and for the return. An unmarked check counts for nothing yet.
  const figures = async (when, cents) => {
    same(`${when}: the contractor's page counts ${dollars(cents)} toward Form 1099-NEC`, (await contractorNow(ctx, id)).paid_this_year_cents, cents);
    const { box1, needed } = await returnBox1(ctx, name, YEAR).catch((e) => ({ box1: e.message, needed: null }));
    same(`${when}: Box 1 on the ${YEAR} return, and ${cents ? "one form" : "no form"} needed`, [box1 ?? "$0.00", needed], [dollars(cents), cents ? "1" : "0"]);
  };
  await figures(sent ? "After the check" : "While the check waits", sent ? 210000 : 0);

  const cardRun = crypto.randomUUID();
  const payment = `synthetic-${cardRun.slice(0, 8)}`;
  note("The screens offer only deposit or check for a US contractor, so the card payment itself was entered by a direct call");
  await ctx.db.must(ctx.pm1, "payroll_special_freeze", { p_id: cardRun, p_kind: "US_CONTRACTOR", p_data: { payday: paydays[4], period: { starts_on: paydays[4], ends_on: paydays[4] }, reason: "Synthetic: paid by card",
    request: { contractors: [{ paymentId: payment, contractorId: id, displayName: name, paidOn: paydays[4], grossCents: 80000, reportableCents: 80000, backupWithholdingCents: 0, netCents: 80000, method: "CARD_OR_PAYMENT_APP", account: null, memo: "Synthetic card payment" }] } } });
  ctx.cardRun = cardRun;
  await approveItem(ctx, "pm2", "RUN", cardRun);
  await payPeople(ctx, cardRun, { bank: false });
  check("Before it is recorded, the card payment is still owed", !(await complete(ctx, cardRun)));
  if (paydayNextYear(cardRun)) return outsideWrongYear(ctx, cardRun, name, payment);
  await recordOutside(ctx, cardRun, name, "SYNTHETIC-CARD-1");
  check("Once recorded, everyone in that run is paid", await complete(ctx, cardRun));
  await figures("After a card payment of $800.00, which Form 1099-NEC leaves out", 210000);
  await undoOutside(ctx, cardRun, name);
  check("After the undo it is owed again", !(await complete(ctx, cardRun)));
  await figures("After undoing that record", 210000);
  await recordOutside(ctx, cardRun, name, "SYNTHETIC-CARD-2");
  check("Recorded once more, the run is paid", await complete(ctx, cardRun));
  same("The first record is kept, with its undo", sqlJson(`select (paid_on is not null) as paid,undo_reason from workforce.outside_payments where run_id='${cardRun}' order by seq`),
    [{ paid: true, undo_reason: null }, { paid: false, undo_reason: "Synthetic: recorded on the wrong day" }, { paid: true, undo_reason: null }]);
}
async function undoOutside(ctx, run, name) {
  const m = ctx.ui.pm1;
  await onScreen(`The record of ${name}'s payment is undone`, async () => {
    await m.go(`team/payroll/run/${run}`);
    await m.page.getByText("Undo this record", { exact: true }).first().click();
    const form = m.page.getByRole("form", { name: `Undo the record for ${name}` }).first();
    await form.getByLabel("Why is this record wrong? No account numbers.").fill("Synthetic: recorded on the wrong day");
    await m.save("Undo: it is owed again", form);
    await m.page.getByText(/^Undone by .*: Synthetic: recorded on the wrong day$/).waitFor();
  });
}
/** Someone abroad, wholly on the screen: entered, approved, sent through the transfer service, recorded, undone and recorded again. */
export const frozen = (run) => sqlJson(`select (x->>'backupWithholdingCents')::int held,(x->>'netCents')::int net from workforce.payroll_runs,jsonb_array_elements(content->'request'->'contractors') x where id='${run}'`)[0];
/** The steps for contractors whose taxpayer number is missing. */
export function withheld(ctx) {
  const m = ctx.ui.pm1;
  const add = (name) => addContractor(ctx, name, async () => {
    await field(m, "Where are they").selectOption("NO");
    await field(m, "Kind of business").selectOption("INDIVIDUAL");
    await field(m, "Form on file").selectOption("W-9");
    await field(m, "Date on that form").fill(plus(today, -20));
    await field(m, "Their taxpayer number").selectOption("MISSING");
  });
  const LAST_YEAR = /need a Form 1099 for/;
  /** Fills the form as a person would, up to pressing Save. `lastYear` null: the question is not expected. */
  const enter = async (id, amount, day, lastYear) => {
    await openKind(m, "US_CONTRACTOR");
    await field(m, "Contractor").selectOption(id);
    await field(m, "Flat amount for their work").fill(amount);
    await field(m, "Payday").or(field(m, "When should")).first().fill(day);
    if (!lastYear) return;
    await m.press("Save and review");
    const ask = m.page.getByLabel(LAST_YEAR).first();
    await ask.waitFor().catch(async () => { throw new Error(`The question about last year did not come. ${await m.problem()}`); });
    await ask.selectOption(lastYear);
  };
  const pay = (what, ...facts) => onScreen(what, () => saveSpecial(ctx, null, () => enter(...facts)));
  const reverse = (what, run, contractor) => onScreen(what, async () => {
    await m.go(`team/payroll/run/${run}?reverse=1`);
    const before = m.refusals.length;
    await m.page.getByLabel("Why is this run being cancelled?").fill("Synthetic: made again");
    await m.press("Cancel this run");
    await m.settle();
    if (sql(`select workforce.is_approved('${run}')`) !== "f") throw new Error(`Still approved. ${await m.problem(before)} ${(await m.text()).slice(0, 800)}`);
    if (!(await contractorNow(ctx, contractor))) throw new Error("The contractor cannot be read");
  });
  return { add, enter, pay, reverse };
}
/** A contractor paid by direct deposit. In today's run the file is uploaded in December for a January payday, and January's year counts it. */
export async function contractorDeposit(ctx) {
  const m = ctx.ui.pm1;
  const name = "Synthetic Deposits";
  const { contractor_id: id } = await addContractor(ctx, name, async () => {
    await field(m, "Where are they").selectOption("NO");
    await field(m, "Kind of business").selectOption("INDIVIDUAL");
    await field(m, "Form on file").selectOption("W-9");
    await field(m, "Date on that form").fill(plus(today, -20));
    await field(m, "Their taxpayer number").selectOption("OK");
  });
  await onScreen("Their bank account is entered on their page", async () => {
    await m.go(`team/payroll/contractors?contractor=${id}`);
    await m.fill("Routing number", "021000021");
    await m.fill("Account number", "000123456709");
    await m.fill("Account number again", "000123456709");
    await m.save("Save bank account");
    await m.page.getByText("ending 6709").first().waitFor();
  });
  await approveItem(ctx, "pm2", "BANK_ACCOUNT", sqlJson(`select id from workforce.bank_accounts where staff_id='${id}' order by seq desc limit 1`)[0].id);
  waitOut(id);
  ctx.depositId = id;
  ctx.depositRun = await onScreen("A contractor payment by deposit is entered", () => saveSpecial(ctx, "US_CONTRACTOR", async () => {
    await field(m, "Contractor").selectOption(id);
    await field(m, "Flat amount for their work").fill("2200.00");
    await field(m, "Payday").or(field(m, "When should")).first().fill(paydays[5]);
  }));
  await approveItem(ctx, "pm2", "RUN", ctx.depositRun);
  // Before the first deposit, two people besides the one who typed the account must check it. pm2 confirms and approves, so a third pay manager reviews.
  ctx.pm3 = await ctx.db.account("third", "Synthetic", "Third");
  const access = (pay_manager) => ctx.db.command(ctx.admin, "workforce", "access", { time_manager: false, pay_manager }, ctx.pm3.id);
  await access(true);
  await signInOnScreen(ctx, "pm3");
  const { file } = await payPeople(ctx, ctx.depositRun, { reviewer: "pm3" });
  await access(false);
  same("The file pays them 2,200.00", file.credits.map((e) => [e.account, e.cents]), [["000123456709", 220000]]);
  await markSent(ctx, ctx.depositRun);
  same(`Uploaded on ${today}, it counts as paid in ${YEAR}, its payday's year, and in no other`, (await contractorNow(ctx, id)).year_totals.filter((t) => t.paid_cents || t.pending_cents).map((t) => [t.year, t.paid_cents, t.pending_cents]), [[YEAR, 220000, 0]]);
  same(`Box 1 on the ${YEAR} return`, (await returnBox1(ctx, name, YEAR)).box1, dollars(220000));
}
/** Two contractors whose taxpayer number is missing, so tax is held back once the year reaches $2,100. Payments that are approved but not sent count, in the order of their paydays. */
export async function contractorYear(ctx) {
  const m = ctx.ui.pm1;
  const { add, enter, pay, reverse } = withheld(ctx);
  const direct = (id, name, day, cents, held, threshold, lastYear) => ({ p_id: crypto.randomUUID(), p_kind: "US_CONTRACTOR", p_data: { payday: day, period: { starts_on: day, ends_on: day }, reason: "Synthetic: figures that differ",
    request: { form1099NecThresholdCents: threshold, contractors: [{ paymentId: `synthetic-${crypto.randomUUID().slice(0, 8)}`, contractorId: id, displayName: name, paidOn: day, grossCents: cents, reportableCents: cents, backupWithholdingCents: held, netCents: cents - held, method: "CHECK", account: null, memo: "Synthetic", reportedOrWithheldLastYear: lastYear }] } } });

  // ---------- Two payments that wait ----------
  const one = "Synthetic Painting";
  const { contractor_id: a } = await add(one);
  const first = await pay("$1,500.00 to someone without a taxpayer number asks about last year, and saves on No", a, "1500.00", paydays[5], "no");
  same("Under the yearly amount nothing is held back", frozen(first), { held: 0, net: 150000 });
  await approveItem(ctx, "pm2", "RUN", first);
  same("Approved and not sent, it counts as waiting", await yearOf(ctx, a), { paid: 0, pending: 150000 });
  const wrong = await ctx.db.rpc("payroll_special_freeze", direct(a, one, paydays[6], 70000, 0, 210000, false), ctx.pm1.token);
  refused("A direct $700.00 with nothing held back, while $1,500.00 waits,", wrong, /needs backup withholding/);
  // The yearly amount comes with the request, so the database alone would believe a false one. The server has its own.
  const lie = direct(a, one, paydays[6], 70000, 0, 99999999, false);
  const kept = await ctx.db.rpc("payroll_special_freeze", lie, ctx.pm1.token);
  if (kept.ok) {
    refused("The preview of a run with a false yearly amount", await ctx.db.fn("payroll-calculate", { runId: lie.p_id, mode: "PREVIEW" }, ctx.pm2.token), /WITHHOLDING_DIFFERS/);
    refused("Approving that run on the approval function", await ctx.db.fn("payroll-approvals", { kind: "RUN", id: lie.p_id }, ctx.pm2.token), /WITHHOLDING_DIFFERS/);
    const hash = sql(`select content_hash from workforce.payroll_runs where id='${lie.p_id}'`);
    const forced = await ctx.db.rpc("payroll_approve", { p_run: lie.p_id, p_content_hash: hash }, ctx.pm2.token);
    if (forced.ok) {
      note("Approving it straight in the database is accepted, because only the server knows the yearly amount", "It must then stop before any money moves");
      refused("Its calculation", await ctx.db.fn("payroll-calculate", { runId: lie.p_id, mode: "CALCULATE" }, ctx.pm2.token), /WITHHOLDING_DIFFERS/);
      // Without figures there is nothing to pay from.
      refused("Paying it, never having been calculated,", await ctx.db.fn("payroll-files", { kind: "PAYMENTS_PREVIEW", runId: lie.p_id }, ctx.pm1.token), /NOT_CALCULATED|WITHHOLDING_DIFFERS/);
      await ctx.db.must(ctx.pm1, "payroll_reverse", { p_id: crypto.randomUUID(), p_run: lie.p_id, p_reason: "Synthetic: the yearly amount was false" });
    } else pass(`The database refuses to approve it too: ${JSON.stringify(forced.data).slice(0, 200)}`);
  } else pass(`The database refuses the false yearly amount itself: ${JSON.stringify(kept.data).slice(0, 200)}`);
  same("After those tries only the first payment waits", await yearOf(ctx, a), { paid: 0, pending: 150000 });
  const second = await pay("$700.00 more on a later payday, with the first still waiting", a, "700.00", paydays[6], null);
  same("The payment that brings the year to $2,200.00 has 24% of all of it held back", frozen(second), { held: 16800, net: 53200 });
  await approveItem(ctx, "pm2", "RUN", second);
  same("The tax held back is owed on Form 945", liabilities(second), [{ agency: "IRS_945", cents: 16800 }]);
  same("Both wait now", await yearOf(ctx, a), { paid: 0, pending: 220000 });
  if (Number(today.slice(0, 4)) === YEAR) {
    for (const [run, cents] of [[first, 150000], [second, 53200]]) {
      const { paid } = await payPeople(ctx, run, { bank: false, checks: true });
      same(`One check for ${dollars(cents)}`, paid.filter((p) => p.payee_kind === "CONTRACTOR").map((p) => [p.method, p.cents]), [["CHECK", cents]]);
      await markSent(ctx, run, { bank: false, checks: true });
    }
    same("Sent, they moved from waiting to paid, and are counted once", await yearOf(ctx, a), { paid: 220000, pending: 0 });
  } else note("These two checks are not sent in this run", `A check cannot be marked in ${today.slice(0, 4)} for a payday in ${YEAR}. The run with the later clock sends them`);

  // ---------- An earlier payday ----------
  const two = "Synthetic Gardening";
  const { contractor_id: b } = await add(two);
  const late = await pay("$1,500.00 for a later payday is saved", b, "1500.00", paydays[7], "no");
  await approveItem(ctx, "pm2", "RUN", late);
  await onScreen("$700.00 for an earlier payday is refused, because the approved later payment would have too little held back", async () => {
    const said = await saveSpecial(ctx, null, () => enter(b, "700.00", paydays[5], "no")).then((run) => `it was saved as ${run}`, (e) => e.message);
    if (!/already approved for .* needs tax held back/.test(said)) throw new Error(said);
  });
  same("Only the later payment is waiting", await yearOf(ctx, b), { paid: 0, pending: 150000 });
  await reverse("The later payment is reversed, as the message says", late, b);
  const early = await pay("Now the earlier $700.00 is saved", b, "700.00", paydays[5], "no");
  same("It has nothing held back", frozen(early), { held: 0, net: 70000 });
  await approveItem(ctx, "pm2", "RUN", early);
  const again = await pay("The later $1,500.00 is made again", b, "1500.00", paydays[7], null);
  same("This time 24% of it is held back", frozen(again), { held: 36000, net: 114000 });
  await approveItem(ctx, "pm2", "RUN", again);

  // ---------- A payment number with nine digits in a row ----------
  await m.go("team/payroll/more");
  await m.page.evaluate(() => { crypto.randomUUID = () => "c1320097-5699-45d4-8889-b8a5921a1341"; });
  await m.press(TITLES.US_CONTRACTOR);
  await m.settle();
  await field(m, "Contractor").selectOption(ctx.contractorId ?? b);
  await field(m, "Flat amount for their work").fill("50.00");
  await field(m, "Payday").or(field(m, "When should")).first().fill(paydays[8]);
  const before = m.refusals.length;
  let tries = 0;
  while (tries < 2 && !/\/run\//.test(m.page.url())) { tries++; await m.press("Save and review"); await m.page.waitForURL(/\/run\//, { timeout: 6_000 }).catch(() => {}); }
  check("A payment saves whatever its own random number is", tries === 1 && /\/run\//.test(m.page.url()), `Pressed Save ${tries} times. ${await m.problem(before)}`);

  // ---------- Reported or withheld last year ----------
  const { contractor_id: c } = await add("Synthetic Plumbing");
  const small = await pay("$100.00 to someone who needed a Form 1099 last year", c, "100.00", paydays[5], "yes");
  same("Tax is held back from the first dollar", frozen(small), { held: 2400, net: 7600 });
  await approveItem(ctx, "pm2", "RUN", small);
}
export async function contractorAbroad(ctx) {
  const m = ctx.ui.pm1;
  const name = "Synthetic Overseas";
  const { contractor_id: id } = await addContractor(ctx, name, async () => {
    await field(m, "Where are they").selectOption("YES");
    await field(m, "Kind of business").selectOption("INDIVIDUAL");
    await field(m, "Form on file").selectOption("W-8BEN");
    await field(m, "Date on that form").fill(plus(today, -20));
    await field(m, "Date you confirmed all their work is done outside the US").fill(plus(today, -20));
  });
  ctx.abroadRun = await onScreen("A payment abroad is entered", () => saveSpecial(ctx, "NON_US_CONTRACTOR", async () => {
    await field(m, "Was all of this work done outside the United States?").selectOption("YES");
    await field(m, "How much, and in which currency?").fill("300.00");
    await field(m, "Day to send it").fill(paydays[4]);
  }));
  await approveItem(ctx, "pm2", "RUN", ctx.abroadRun);
  same("It has no tax", liabilities(ctx.abroadRun), []);
  await payPeople(ctx, ctx.abroadRun, { bank: false });
  check("Before it is recorded, it is still owed", !(await complete(ctx, ctx.abroadRun)));
  if (paydayNextYear(ctx.abroadRun)) return outsideWrongYear(ctx, ctx.abroadRun, name, sqlJson(`select x->>'paymentId' id from workforce.payroll_runs,jsonb_array_elements(content->'request'->'internationalTransfers') x where id='${ctx.abroadRun}'`)[0].id);
  await recordOutside(ctx, ctx.abroadRun, name, "SYNTHETIC-WIRE-1");
  check("Once recorded, it is paid", await complete(ctx, ctx.abroadRun));
  await undoOutside(ctx, ctx.abroadRun, name);
  check("After the undo it is owed again", !(await complete(ctx, ctx.abroadRun)));
  await recordOutside(ctx, ctx.abroadRun, name, "SYNTHETIC-WIRE-2");
  same("Work done abroad counts for nothing toward Form 1099-NEC", (await contractorNow(ctx, id)).paid_this_year_cents, 0);
}
export async function finalPay(ctx) {
  ctx.final = await onScreen("A final pay is entered", () => saveSpecial(ctx, "FINAL_PAY", async (m) => {
    await field(m, "Who?").selectOption(ctx.s2.id);
    await field(m, "Who ended the job").selectOption("EMPLOYEE_ENDED");
    await field(m, "What was their last day").fill(plus(today, -1));
    await field(m, "Hours worked and not yet paid").fill("4");
    await field(m, "Next regular payday").fill(paydays[4]);
    await field(m, "Payday").or(field(m, "When should")).first().fill(paydays[4]);
  }));
  const seen = await ctx.db.fn("payroll-calculate", { runId: ctx.final, mode: "PREVIEW" }, ctx.pm2.token);
  if (!check(`A final pay made in ${today.slice(0, 4)} for a ${YEAR} payday can be worked out`, seen.ok, JSON.stringify(seen.data))) throw new Error("Nothing to approve");
  const { stubs: made } = await approveRun(ctx, ctx.final, "pm2", { [ctx.s2.id]: 4 * 2500 });
  const { paid } = await payPeople(ctx, ctx.final);
  same("The final payment is the stub's take-home pay", paid.map((p) => p.cents), made.map((s) => s.net));
  await markSent(ctx, ctx.final);
  await books(ctx, ctx.final);
}

/** A final pay dated before a payroll already worked out for the same person: s3 leaves, paid by check on the earliest payday. */
export async function earlierFinalPay(ctx) {
  const later = stubs(ctx.run2).find((s) => s.staff_id === ctx.s3.id);
  ctx.earlyFinal = await onScreen(`A final pay dated ${paydays[0]}, before s3's ${paydays[1]} paycheck, is entered`, () => saveSpecial(ctx, "FINAL_PAY", async (m) => {
    await field(m, "Who?").selectOption(ctx.s3.id);
    await field(m, "Who ended the job").selectOption("EMPLOYEE_ENDED");
    await field(m, "What was their last day").fill(plus(today, -1));
    await field(m, "Hours worked and not yet paid").fill("5");
    await field(m, "Next regular payday").fill(paydays[4]);
    await field(m, "How should they be paid").selectOption("CHECK");
    await field(m, "Payday").or(field(m, "When should")).first().fill(paydays[0]);
  }));
  await approveRun(ctx, ctx.earlyFinal, "pm2", { [ctx.s3.id]: 5 * 2000 });
  await payPeople(ctx, ctx.earlyFinal, { bank: false, checks: true });
  if (await markSent(ctx, ctx.earlyFinal, { bank: false, checks: true })) await books(ctx, ctx.earlyFinal);
  same("The later paycheck did not change", stubs(ctx.run2).find((s) => s.staff_id === ctx.s3.id).content, later.content);
}

/** Journey 5: s1 was short 2 hours on the first paycheck, found after its file was sent. */
export async function underpaid(ctx) {
  const m = ctx.ui.pm1;
  const form = async () => {
    await field(m, "Payday").or(field(m, "When should")).first().fill(paydays[5]);
    await m.page.getByLabel("Amount for Synthetic Casey").fill("60.00");
  };
  ctx.fix = await onScreen("The short paycheck is found and a make-up payment entered", () => saveSpecial(ctx, "FIX_MISTAKE", async () => {
    await field(m, "Who is it about").selectOption(ctx.s1.id, { timeout: 5000 }).catch(async () => { throw new Error(`s1's paychecks are not listed. ${(await m.text()).slice(0, 500)}`); });
    await m.settle();
    const which = field(m, "Which paycheck");
    const [, month, day] = paydays[0].split("-").map(Number);
    const wanted = (await which.locator("option").allInnerTexts()).find((t) => new RegExp(`${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month - 1]}\\w* ${day},`).test(t));
    await which.selectOption({ label: wanted });
    await m.settle();
    await m.page.getByRole("button", { name: /Someone was paid too little/ }).click();
    await m.press("Pay it now on an extra payday");
    await m.settle();
    await form();
  }), async () => {
    const [stub] = stubs(ctx.run1).filter((s) => s.staff_id === ctx.s1.id);
    const id = crypto.randomUUID();
    await ctx.db.must(ctx.pm1, "payroll_special_freeze", { p_id: id, p_kind: "OFF_CYCLE", p_data: {
      payday: paydays[5], period: { starts_on: periods[0].starts_on, ends_on: periods[0].ends_on }, reason: "Synthetic: two hours were missed", corrects_run_id: ctx.run1, corrects_stub_ids: [stub.id],
      request: { reason: "FIX_MISTAKE", otherType: null, name: null, workPeriod: { periodStart: periods[0].starts_on, periodEnd: periods[0].ends_on, regular: true }, paymentSpeed: { method: "ACH", bankingDaysNeeded: 1 },
        people: [{ staffId: ctx.s1.id, earnings: [{ kind: "ADJUSTMENT", hours: null, cents: 6000 }], reimbursementCents: 0, garnishmentCents: null }] },
    } });
    return id;
  });
  await approveRun(ctx, ctx.fix, "pm2", { [ctx.s1.id]: 6000 });
  await payPeople(ctx, ctx.fix);
  await markSent(ctx, ctx.fix);
  await books(ctx, ctx.fix);
  const [first] = stubs(ctx.run1).filter((s) => s.staff_id === ctx.s1.id);
  same("The first paycheck itself did not change", first.gross, ctx.gross1[ctx.s1.id]);
}
export async function outOfOrder(ctx) {
  const m = ctx.ui.pm1;
  await onScreen("An extra payday before one already paid is refused, with the reason", async () => {
    const said = await saveSpecial(ctx, "EXTRA_PAY", async () => {
      await field(m, "Was this pay promised").selectOption("no");
      await field(m, "Payday").or(field(m, "When should")).first().fill(paydays[1]);
      await m.page.getByLabel("Amount for Synthetic Casey").fill("10.00");
    }).then((run) => `it was saved as ${run}`, (e) => e.message);
    if (!/PAY_OUT_OF_ORDER/.test(said) || !/was already worked out/.test(said)) throw new Error(said);
  });
}

export const sum = (list, of) => list.reduce((n, x) => n + of(x), 0);
export async function due(ctx) {
  const answer = await ctx.db.fn("payroll-due", { kind: "DUE" }, ctx.pm1.token);
  if (!answer.ok) throw new Error(`payroll-due: ${JSON.stringify(answer.data)}`);
  return answer.data;
}
const dueLine = (list) => list.payments.map((p) => `${p.key} before ${p.beforeCreditsCents} credit ${p.creditCents} paid ${p.paidCents} left ${p.outstandingCents}`).join("; ");

/** Journey 6: what is due before, a tax payment, a credit from a correction, and a quarterly return. */
export async function taxesDue(ctx) {
  const m = ctx.ui.pm1;
  const owed = sqlJson(`select agency,sum(cents)::int cents from workforce.liabilities where payday_year=${YEAR} group by agency order by agency`);
  const before = await due(ctx);
  if (!check(`The due list made in ${today.slice(0, 4)} includes ${YEAR} paydays`, before.payments.length > 0, `${owed.length} agencies are owed, the list is empty`)) throw new Error("Nothing is due");
  for (const o of owed) same(`What is due to ${o.agency} equals what the pay runs owe`, sum(before.payments.filter((p) => p.agency === o.agency), (p) => p.outstandingCents), o.cents);
  await onScreen("The due list shows every one of them", async () => {
    await m.go("team/payroll/due");
    const text = await m.text();
    const missing = before.payments.filter((p) => p.outstandingCents > 0 && !text.includes(p.sentence));
    if (missing.length) throw new Error(`Not shown: ${missing.map((p) => p.sentence).join(" | ")}. ${text.slice(0, 900)}`);
  });
  const item = before.payments.find((p) => p.agency === "IRS_941" && p.outstandingCents > 0);
  if (!check("A federal deposit is due", !!item, dueLine(before))) throw new Error("No federal deposit to record");
  await onScreen(`The federal deposit of ${item.outstandingCents} is recorded`, async () => {
    await m.go("team/payroll/due");
    const row = m.page.locator("li").filter({ hasText: item.sentence }).first();
    await m.press("Pay", row);
    await field(m, "Confirmation number").fill("SYNTHETIC-941");
    await m.save("Record payment");
  });
  const after = await due(ctx);
  same("Nothing is left of that deposit", after.payments.filter((p) => p.key === item.key).map((p) => p.outstandingCents).filter(Boolean), []);
  same("The other amounts did not move", after.payments.filter((p) => p.agency !== "IRS_941").map((p) => [p.key, p.outstandingCents]), before.payments.filter((p) => p.agency !== "IRS_941").map((p) => [p.key, p.outstandingCents]));
}

/** Someone was paid for an hour too many and pays it back. The original stays; the correction is its own run. */
async function overpaidStub(ctx, who, run, from, rate, name) {
  const m = ctx.ui.pm1;
  const stub = stubs(run).find((s) => s.staff_id === ctx[who].id);
  const others = sqlJson(`select id,content_sha256 from workforce.paystubs where staff_id='${ctx[who].id}' order by id`);
  const before = await due(ctx);
  const made = await onScreen(`${name}: worked out and sent for approval`, async () => {
    await openKind(m, "FIX_MISTAKE");
    await field(m, "Who is it about").selectOption(ctx[who].id, { timeout: 5000 }).catch(async () => { throw new Error(`${who}'s paychecks are not listed. ${(await m.text()).slice(0, 500)}`); });
    await m.settle();
    await field(m, "Which paycheck").selectOption(stub.id);
    await m.settle();
    await m.page.getByRole("button", { name: /Someone was paid too much/ }).click();
    await m.page.getByLabel(new RegExp(`hours \\(paid ${from}\\)`)).fill(String(from - 1));
    // The page keeps the amount as it was when the hours change, so a person has to change both.
    await m.page.getByLabel(/amount \(paid/).first().fill((((from - 1) * rate) / 100).toFixed(2));
    await field(m, "How will the extra come back").selectOption("REPAYMENT");
    await field(m, "Day they pay it back").fill(paydays[6]);
    await field(m, "Why?").fill("Synthetic: one hour too many");
    await m.save("Check what happens");
    if (!(await m.page.getByRole("button", { name: "Send for approval" }).count())) throw new Error(`The correction cannot be sent. ${(await m.text()).slice(-1800)}`);
    await m.save("Send for approval");
    return new URL(await m.page.getByRole("link", { name: "Approve and finish this fix" }).getAttribute("href"), "http://x").pathname.split("/").pop();
  }, async () => {
    const body = { runId: run, correctionRunId: crypto.randomUUID(), reason: "Synthetic: one hour too many", mistake: "OVERPAID", method: "REPAYMENT", repaymentDate: paydays[6],
      people: [{ staffId: ctx[who].id, earnings: stub.content.earnings.map((e) => ({ ...e, hours: from - 1, cents: (from - 1) * rate })) }] };
    const plan = await ctx.db.fn("payroll-calculate", { mode: "PLAN_CORRECTION", ...body }, ctx.pm1.token);
    if (!plan.data?.ok || !plan.data.expected) throw new Error(`Plan: ${JSON.stringify(plan.data).slice(0, 1800)}`);
    const saved = await ctx.db.fn("payroll-calculate", { mode: "SAVE_CORRECTION", ...body, expected: plan.data.expected }, ctx.pm1.token);
    if (!saved.ok) throw new Error(`Save: ${JSON.stringify(saved.data).slice(0, 1200)}`);
    return body.correctionRunId;
  });
  await approveItem(ctx, "pm2", "RUN", made);
  same("Its gross is one hour less", sum(stubs(made), (s) => s.gross), -rate);
  same("No earlier or later paystub was edited", sqlJson(`select id,content_sha256 from workforce.paystubs where staff_id='${ctx[who].id}' and run_id<>'${made}' order by id`), others);
  const net = sqlJson(`select coalesce(sum(cents),0)::int cents from workforce.liabilities where run_id='${made}'`)[0].cents;
  check("The correction lowers the taxes owed", net < 0, `${net}`);
  const after = await due(ctx);
  const total = (d) => sum(d.payments, (p) => p.outstandingCents) - sum(d.credits, (c) => c.leftCents);
  same("The due list went down by exactly the tax given back", total(after) - total(before), net);
  await books(ctx, made);
  return made;
}
export async function overpaid(ctx) {
  ctx.over = await overpaidStub(ctx, "s2", ctx.final, 4, 2500, "An overpaid final pay");
  const after = await due(ctx);
  check("The federal credit shows, since its deposit was already paid", after.credits.some((c) => c.agency === "IRS_941" && c.leftCents > 0), `${dueLine(after)} credits ${JSON.stringify(after.credits)}`);
  await onScreen("The due page shows the credit", async () => {
    await ctx.ui.pm1.go("team/payroll/due");
    await ctx.ui.pm1.page.getByRole("heading", { name: "Tax credits" }).waitFor();
  });
}
/** s1 has later paychecks, and an hour less on this one does not change them. */
export async function laterPaycheckUnchanged(ctx) {
  // First someone with no deductions, then s1, who has one.
  ctx.over2 = await overpaidStub(ctx, "s2", ctx.run2, 8, 2500, "An earlier paycheck corrected while later ones stay the same");
  ctx.over3 = await overpaidStub(ctx, "s1", ctx.run2, 16, 3000, "The same for someone with a regular deduction");
}

const quarterOver = () => today > quarterEnd;
/** Goes to a day after the quarter, with every clock, and opens the browsers again. Only in a run whose clock moves already. */
export async function afterTheQuarter(ctx) {
  if (!ahead) return note(`This run keeps the real date, ${today}, so ${YEAR} quarter ${QUARTER} has not ended`, "The return and the wage file must be refused here. The run with the later clock files them");
  await Screen.closeAll();
  await moveClock(daysBetween(realToday, plus(quarterEnd, 12)));
  ctx.ahead = ahead;
  ctx.ui = {};
  await signInOnScreen(ctx, ...["pm1", "pm2", "admin", "s1", "cpa"].filter((key) => ctx[key]?.secret));
  const page = await ctx.ui.pm1.page.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver" }).format(new Date()));
  same("The database, the functions and the browser agree on the day after the quarter", [sql("select (now() at time zone 'America/Denver')::date"), (await due(ctx)).today, page], [today, today, today]);
}
/** Before the quarter ends only a final return may be recorded. It is removed again, so the ordinary return can follow. */
export async function finalReturn(ctx) {
  const m = ctx.ui.pm1;
  const filing = (await due(ctx)).filings.find((f) => f.recordAs.form === "941" && f.periodStart === quarterStart);
  if (!check("The federal return is on the list", !!filing)) return;
  const file = async (last) => {
    await m.go(`team/payroll/filings?return=${encodeURIComponent(filing.key)}`);
    await m.page.getByLabel("Confirmation number").fill("SYNTHETIC-FINAL");
    if (last) await m.page.getByLabel("This is our final return because the business has stopped paying wages").check();
    return m.save("Record as filed").then(() => "it was saved", (e) => e.message);
  };
  await onScreen(`On ${today}, without the final return box, it is refused`, async () => {
    const said = await file(false);
    if (!/It cannot be filed before then/.test(said)) throw new Error(said);
  });
  await onScreen("With the box ticked it is recorded as the final return", async () => {
    const said = await file(true);
    if (said !== "it was saved") throw new Error(said);
    await m.page.getByText("Final return.").first().waitFor();
  });
  same("It is kept as a final return", sqlJson(`select final_return from workforce.tax_filings where form='941' and period_start='${quarterStart}'`), [{ final_return: true }]);
  await onScreen("It is removed again on the history page", async () => {
    await m.go("team/payroll/due");
    await m.page.getByRole("tab", { name: "History" }).click();
    const row = m.page.locator("li").filter({ hasText: "Final return" }).first();
    await m.press("Recorded wrong?", row);
    await row.getByLabel("Why was it recorded wrong?").fill("Synthetic: the business goes on");
    await m.save("Remove this record", row);
  });
  check("The return is due again", (await due(ctx)).filings.find((f) => f.key === filing.key)?.done === false);
}
export async function quarterlyReturn(ctx) {
  const m = ctx.ui.pm1;
  const list = await due(ctx);
  const filing = list.filings.find((f) => f.recordAs.form === "941" && f.periodStart === quarterStart);
  if (!check(`The federal return for ${YEAR} quarter ${QUARTER} is on the list`, !!filing, JSON.stringify(list.filings.map((f) => [f.key, f.recordAs.form, f.periodStart])))) return;
  const wages = sqlJson(`select coalesce(sum(gross_cents),0)::int cents from workforce.paystubs s where payday between '${filing.periodStart}' and '${filing.periodEnd}' and s.correction_role is distinct from 'REVERSAL' and not workforce.stub_corrected(s.id)`)[0].cents;
  await onScreen(`${filing.form} opens with its figures`, async () => {
    await m.go(`team/payroll/filings?return=${encodeURIComponent(filing.key)}`);
    await m.page.getByRole("heading", { name: "Checks", exact: true }).waitFor();
    ctx.return941 = await m.text();
  });
  check(`The return shows the quarter's wages, ${dollars(wages)}`, ctx.return941?.includes(dollars(wages).slice(1)), ctx.return941?.slice(0, 1500));
  if (!quarterOver()) {
    const early = await ctx.db.rpc("payroll_ledger_command", { p_action: "filing", p_id: crypto.randomUUID(), p_data: { ...filing.recordAs, period_start: filing.periodStart, period_end: filing.periodEnd, filed_on: today, confirmation: "SYNTHETIC-EARLY", figures: { title: "Synthetic early return" } } }, ctx.pm1.token);
    refused(`Recording the return as filed on ${today}, before the quarter ends`, early);
    return;
  }
  await onScreen(`${filing.form} is recorded as filed`, async () => {
    await m.page.getByLabel("Confirmation number").fill("SYNTHETIC-RETURN");
    await m.save("Record as filed");
  });
  same("It is kept once, with the figures shown", sqlJson(`select count(*)::int n,bool_and(figures is not null) figures from workforce.tax_filings f where form='941' and period_start='${quarterStart}' and reverses_id is null and not exists(select 1 from workforce.tax_filings r where r.reverses_id=f.id)`), [{ n: 1, figures: true }]);
  check("The return is marked done", (await due(ctx)).filings.find((f) => f.key === filing.key)?.done === true);
}

/** Journey 7, second half: the accountant reads a pay run and can change nothing. */
export async function accountantReads(ctx) {
  const s = ctx.ui.cpa;
  await onScreen("The accountant reads the first pay run and its paystubs", async () => {
    await s.go("team/payroll/accountant");
    await field(s, "Year").selectOption(String(YEAR));
    await s.settle();
    await field(s, "Show").selectOption("stubs");
    await s.settle();
    const text = await s.text();
    if (!text.includes("Synthetic Casey") || !text.includes("720.00")) throw new Error(text.slice(0, 1200));
    for (const part of ["runs", "owed", "paid", "filed", "approvals", "files", "posted", "evidence", "log"]) {
      const before = s.refusals.length;
      await field(s, "Show").selectOption(part);
      await s.settle();
      const alerts = await s.page.getByRole("alert").allInnerTexts();
      if (alerts.length || /could not be loaded/.test(await s.text())) throw new Error(`"${part}": ${alerts.join(" | ")} ${s.refusals.slice(before).join(" || ")}`);
    }
  });
  for (const [name, args] of [["payroll_approve", { p_run: ctx.run1, p_content_hash: "0".repeat(64) }], ["payroll_payments_read", { p_run: ctx.run1 }], ["payroll_safety_save", { p_data: {}, p_version: 1 }], ["payroll_sensitive_read", { p_staff: null }]]) refused(`The accountant calling ${name}`, await ctx.db.rpc(name, args, ctx.cpa.token), /42501|TWO_STEP/);
  for (const body of [["payroll-files", { kind: "PAYMENTS_PREVIEW", runId: ctx.run1 }], ["payroll-calculate", { runId: ctx.run1, mode: "PREVIEW" }]]) refused(`The accountant calling ${body[0]}`, await ctx.db.fn(...body, ctx.cpa.token));
}

/** The two quarterly wage files hold Social Security numbers, so each needs a second person every time it is made. */
export async function wageFile(ctx) {
  await oneWageFile(ctx, "CO_UI_WAGES", "CO UI", "The unemployment wage file");
  await oneWageFile(ctx, "CO_FAMLI_WAGES", "CO FAMLI", "The family leave wage file");
  await practiceW2(ctx);
  // The form refuses such a number, so it is put in the test row for one call and taken out again.
  const row = "update workforce.employer_tax_versions set co_ui_account=";
  sql(`set session_replication_role=replica;${row}'123' where co_ui_account='${OLD_UI.filed}'`);
  const answer = await ctx.db.fn("payroll-files", { kind: "CO_UI_WAGES", year: YEAR, quarter: QUARTER }, ctx.pm1.token);
  sql(`set session_replication_role=replica;${row}'${OLD_UI.filed}' where co_ui_account='123'`);
  refused("A wage file with a wrong stored unemployment number", answer, /ACCOUNT_NUMBER_WRONG/);
}
/** The withholding number goes only in Colorado's W-2 file. Its practice version may be made during the year. */
async function practiceW2(ctx) {
  const m = ctx.ui.pm1;
  const list = (await due(ctx)).filings;
  const filing = list.find((f) => f.key === `W2_COLORADO:${YEAR}`);
  if (!check(`Colorado's W-2 file for ${YEAR} is on the list`, !!filing, JSON.stringify(list.map((f) => f.key)))) return;
  const open = () => m.go(`team/payroll/filings?return=${encodeURIComponent(filing.key)}`);
  await onScreen("The practice W-2 file asks for a second person too", async () => {
    await open();
    await m.press("Download practice draft");
    await m.settle();
    if (!(await m.page.getByLabel("What is the file for? (no numbers)").count())) throw new Error(await m.problem());
    await m.fill("What is the file for? (no numbers)", "Synthetic practice file");
    await m.press("Ask for approval");
    await m.page.getByText(/Asked\. A second person approves it/).waitFor();
  });
  await approveItem(ctx, "pm2", "EXPORT", sqlJson("select id from workforce.export_requests order by seq desc limit 1")[0].id);
  const text = await onScreen("Once approved, the practice W-2 file downloads", async () => {
    await open();
    const before = m.refusals.length;
    const wait = m.page.waitForEvent("download").catch(async () => { throw new Error(`No download. ${await m.problem(before)}`); });
    wait.catch(() => {});
    await m.press("Download practice draft");
    return fs.readFileSync(await (await wait).path(), "utf8");
  });
  const people = text.split(/\r?\n/).filter((l) => l.startsWith("RS"));
  same("It has the withholding number without its site number, for all three people", people.map((l) => l.slice(247, 267).trim()), Array(3).fill(WITHHOLDING.filed));
}
async function oneWageFile(ctx, kind, form, name) {
  const m = ctx.ui.pm1;
  const body = { kind, year: YEAR, quarter: QUARTER };
  const list = (await due(ctx)).filings;
  const filing = list.find((f) => f.recordAs.form === form && f.periodStart === quarterStart);
  if (!check(`${name}: its return is on the list`, !!filing, JSON.stringify(list.map((f) => [f.key, f.recordAs.form])))) return;
  if (!quarterOver()) return refused(`${name} for a quarter that has not ended`, await ctx.db.fn("payroll-files", body, ctx.pm1.token), /PERIOD_NOT_OVER/);
  const open = () => m.go(`team/payroll/filings?return=${encodeURIComponent(filing.key)}`);
  await onScreen(`${name}: it is refused until a second person agrees, and the page asks for one`, async () => {
    await open();
    await m.press("Download upload file");
    await m.settle();
    if (!(await m.page.getByLabel("What is the file for? (no numbers)").count())) throw new Error(await m.problem());
    await m.fill("What is the file for? (no numbers)", "Synthetic quarterly wage file");
    await m.press("Ask for approval");
    await m.page.getByText(/Asked\. A second person approves it/).waitFor();
  });
  const [ask] = sqlJson("select id from workforce.export_requests order by seq desc limit 1");
  refused(`${name}: the person who asked approving their own request`, await ctx.db.rpc("payroll_export_decide", { p_id: ask.id, p_decision: "APPROVED", p_note: "" }, ctx.pm1.token));
  refused(`${name}: making it before the second person agrees`, await ctx.db.fn("payroll-files", body, ctx.pm1.token), /EXPORT_NOT_APPROVED/);
  await approveItem(ctx, "pm2", "EXPORT", ask.id);
  const text = await onScreen(`${name}: once approved it downloads`, async () => {
    await open();
    const before = m.refusals.length;
    const wait = m.page.waitForEvent("download").catch(async () => { throw new Error(`No download. ${await m.problem(before)}`); });
    wait.catch(() => {});
    await m.press("Download upload file");
    return fs.readFileSync(await (await wait).path(), "utf8");
  });
  const missing = ["078051120", "219099999", "123456789"].filter((n) => !text.replace(/-/g, "").includes(n));
  check(`${name}: all three people's numbers are in it`, !missing.length, `${missing.length} of 3 are missing`);
  if (kind === "CO_UI_WAGES") same(`${name}: every row has the changed unemployment number`, [...new Set(text.trim().split(/\r?\n/).map((l) => l.split(",")[0]))], [OLD_UI.filed]);
  if (kind === "CO_FAMLI_WAGES") {
    const [head, ...rows] = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/).map((l) => l.split(","));
    const wages = sqlJson(`select coalesce(sum(gross_cents),0)::int cents from workforce.paystubs s where payday between '${quarterStart}' and '${quarterEnd}' and s.correction_role is distinct from 'REVERSAL' and not workforce.stub_corrected(s.id)`)[0].cents;
    same(`${name}: every row has the family leave number`, [...new Set(rows.map((r) => r[head.indexOf("EmployerFAMLIId")]))], [FAMLI_ID]);
    same(`${name}: its wages equal the quarter's paystubs`, sum(rows, (r) => Math.round(Number(r[head.indexOf("GrossWagesThisQtr")]) * 100)), wages);
  }
  refused(`${name}: a second file from the same approval`, await ctx.db.fn("payroll-files", { ...body, replaceReason: "Synthetic: made again" }, ctx.pm1.token), /EXPORT_NOT_APPROVED/);
}

/** The stored numbers move to a new key, the old key goes away, and a direct deposit file still opens them. */
export async function keyRotation(ctx) {
  const state = readState();
  const old = JSON.parse(state.secrets.PAYROLL_FIELD_KEYS);
  const fresh = randomBytes(32).toString("base64");
  const secrets = { ...state.secrets, PAYROLL_FIELD_KEYS: JSON.stringify({ ...old, "local-2": fresh }), PAYROLL_FIELD_ACTIVE_KEY_ID: "local-2" };
  await serveFunctions({ ...state, secrets });
  refused("A pay manager asking for a rotation", await ctx.db.fn("payroll-sensitive", { kind: "ROTATE", what: "KEYS" }, ctx.pm1.token));
  let after = null;
  let answer;
  let done = 0;
  for (let i = 0; i < 20; i++) {
    answer = await ctx.db.worker("payroll-sensitive", { kind: "ROTATE", what: "KEYS", ...(after ? { after } : {}) });
    if (!check(`Rotation step ${i + 1} is accepted from the server key`, answer.ok, `${answer.status} ${JSON.stringify(answer.data)}`)) return;
    done += answer.data.done;
    after = answer.data.next;
    if (!after) break;
  }
  same("Nothing is left under the old key, and nothing was unreadable", [answer.data.left, answer.data.unreadable, done > 0], [0, 0, true]);
  same("Every stored number names the new key", sqlJson("select distinct key_id from workforce.sensitive_values where ciphertext is not null"), [{ key_id: "local-2" }]);
  // From here on the old key does not exist.
  await serveFunctions({ ...state, secrets: { ...secrets, PAYROLL_FIELD_KEYS: JSON.stringify({ "local-2": fresh }) } });
  ctx.rotated = await onScreen("A bonus after the rotation is entered", () => saveSpecial(ctx, "EXTRA_PAY", async (m) => {
    await field(m, "Was this pay promised").selectOption("no");
    await field(m, "Payday").or(field(m, "When should they be paid")).first().fill(paydays[7]);
    await m.page.getByLabel("Amount for Synthetic Casey").fill("100.00");
  }));
  await approveRun(ctx, ctx.rotated, "pm2", { [ctx.s1.id]: 10000 });
  const { file } = await payPeople(ctx, ctx.rotated);
  same("The file after the rotation holds the right account", file.credits.map((e) => e.account), ["000123456701"]);
  await markSent(ctx, ctx.rotated);
}
