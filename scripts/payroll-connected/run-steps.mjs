// The steps every pay run goes through, with the money checked at each one.
import fs from "node:fs";
import { sql, sqlJson } from "./stack.mjs";
import { approveItem } from "./setup.mjs";
import { check, note, onScreen, refused, same } from "./report.mjs";
import { paydays, today } from "./dates.mjs";

const sum = (list, of) => list.reduce((n, x) => n + of(x), 0);
export const stubs = (run) => sqlJson(`select id,staff_id,gross_cents::int gross,net_cents::int net,content from workforce.paystubs where run_id='${run}' order by staff_id`);
export const liabilities = (run) => sqlJson(`select agency,sum(cents)::int cents from workforce.liabilities where run_id='${run}' group by agency order by agency`);
export const latestRun = (period) => sql(`select id from workforce.payroll_runs where period_id='${period}' order by version desc limit 1`);

/** Reads a direct deposit file by its published layout: entry rows start with 6, the file total row with 9. */
export function readBankFile(text) {
  const rows = text.split(/\r?\n/).filter(Boolean);
  const entries = rows.filter((r) => r[0] === "6").map((r) => ({ code: r.slice(1, 3), routing: r.slice(3, 12), account: r.slice(12, 29).trim(), cents: Number(r.slice(29, 39)), name: r.slice(54, 76).trim() }));
  const end = rows.find((r) => r[0] === "9" && r !== "9".repeat(94));
  const credits = entries.filter((e) => ["22", "32"].includes(e.code));
  return { rows, entries, credits, creditCents: Number(end.slice(43, 55)), debitCents: Number(end.slice(31, 43)), wide: rows.every((r) => r.length === 94), dates: rows.filter((r) => r[0] === "5").map((r) => r.slice(69, 75)) };
}

export async function payday(ctx, period, day, by = "pm1") {
  await onScreen(`Payday ${day} is set`, async () => {
    const m = ctx.ui[by];
    await m.go("team/payroll");
    await m.page.getByLabel("Pay period").selectOption(period);
    await m.settle();
    const form = m.page.locator("form").filter({ has: m.page.locator("input[name=payday]") });
    await form.locator("input[name=payday]").fill(day);
    await m.save("Save", form);
    if (sql(`select payday from workforce.paydays where period_id='${period}'`) !== day) throw new Error(`The payday was not saved. ${await m.problem()}`);
  });
}

export async function saveHours(ctx, period, by = "pm1") {
  await onScreen("The period is closed and the hours saved", async () => {
    const m = ctx.ui[by];
    await m.go("team/payroll");
    await m.page.getByLabel("Pay period").selectOption(period);
    await m.settle();
    if (await m.page.getByRole("button", { name: "Close pay period" }).count()) await m.save("Close pay period");
    const button = m.page.getByRole("button", { name: "Save these hours" });
    if (await button.isDisabled()) throw new Error(`"Save these hours" is off. ${(await m.text()).slice(0, 1500)}`);
    await m.save("Save these hours");
    if (!latestRun(period)) throw new Error(`No run was saved. ${await m.problem()}`);
  });
  return latestRun(period);
}

/** Second person: the pay run, then the paystubs that approval makes. */
export async function approveRun(ctx, run, by, expect = {}) {
  await approveItem(ctx, by, "RUN", run);
  const made = stubs(run);
  const owed = liabilities(run);
  if (made.length) (ctx.approved ??= {})[run] = true;
  check("The approval made the paystubs", made.length > 0, `none for ${run}; ${ctx.ui[by].refusals.slice(-2).join(" || ")}`);
  for (const s of made) {
    const c = s.content;
    const taxes = sum(c.taxes ?? c.employeeTaxes ?? [], (t) => t.cents);
    const held = sum(c.deductions ?? [], (d) => d.cents);
    const back = c.reimbursementCents ?? 0;
    check(`A stub adds up: ${s.gross} - ${taxes} - ${held} + ${back} = ${s.net}`, s.gross - taxes - held + back === s.net, JSON.stringify(c).slice(0, 1500));
    if (expect[s.staff_id] !== undefined) same("Gross pay is hours times rate", s.gross, expect[s.staff_id]);
  }
  const all = made.flatMap((s) => [...(s.content.taxes ?? s.content.employeeTaxes ?? []), ...(s.content.employerTaxes ?? [])]);
  same("What is owed to the tax offices equals the taxes on the stubs", sum(owed, (o) => o.cents), sum(all, (t) => t.cents));
  return { stubs: made, owed };
}

/** Answers every question about the payments, as the first person does before the second approves them. */
export async function settlePayments(ctx, run, reviewer = "pm1") {
  const r = ctx.ui[reviewer];
  await onScreen(`${reviewer} opens the payments and settles what is flagged`, async () => {
    await r.go(`team/payroll/run/${run}`);
    for (let i = 0; i < 12; i++) {
      const forms = r.page.locator("form").filter({ has: r.page.getByRole("button", { name: "I checked, allow it" }) });
      if (!(await forms.count())) break;
      await forms.first().getByLabel("What did you check?").fill("Synthetic: called the payee");
      await r.save("I checked, allow it", forms.first());
    }
    const left = await r.page.locator("p.text-destructive").allInnerTexts();
    left.push(...await r.page.getByRole("alert").allInnerTexts());
    if (left.length) throw new Error(`Still blocked: ${left.join(" | ")}. ${(await r.text()).slice(0, 1200)}`);
    ctx.lastPayments = await r.text();
  });
}
export async function payPeople(ctx, run, { reviewer = "pm1", approver = "pm2", sender = "pm1", bank = true, checks = false } = {}) {
  const net = sum(stubs(run), (s) => s.net);
  await settlePayments(ctx, run, reviewer);
  await approveItem(ctx, approver, "PAYMENTS", run);
  const m = ctx.ui[sender];
  let file = null;
  if (bank) {
    file = await onScreen(`${sender} downloads the direct deposit file`, async () => {
      await m.go(`team/payroll/run/${run}`);
      const before = m.refusals.length;
      const wait = m.page.waitForEvent("download", { timeout: 15_000 }).catch(async () => { throw new Error(`No download. ${await m.problem(before)} ${(await m.text()).slice(0, 700)}`); });
      wait.catch(() => {});
      await m.press("Download direct deposit file");
      const got = await wait;
      return readBankFile(fs.readFileSync(await got.path(), "latin1"));
    });
    check("Every row of the file is 94 characters, in blocks of ten", file.wide && file.rows.length % 10 === 0, `${file.rows.length} rows`);
    same("The file's own total equals its entries", file.creditCents, sum(file.credits, (e) => e.cents));
  }
  if (checks) {
    await onScreen(`${sender} writes the checks`, async () => {
      await m.go(`team/payroll/run/${run}`);
      const rows = m.page.locator("form").filter({ has: m.page.getByRole("button", { name: "Save number" }) });
      for (let i = 0; i < (await rows.count()); i++) {
        await rows.nth(i).locator("input").fill(String(ctx.nextCheck = (ctx.nextCheck ?? 1000) + 1));
        await m.save("Save number", rows.nth(i));
      }
      await m.save("Show what to write on each check");
      await m.page.getByText(`Check ${ctx.nextCheck}:`).first().waitFor();
      ctx.lastChecks = await m.text();
    });
  }
  const paid = sqlJson(`select i.method,i.payee_kind,i.amount_cents::int cents,i.payee_id from workforce.payment_items i join workforce.payroll_files f on f.id=i.file_id where i.run_id='${run}' and not exists(select 1 from workforce.payroll_file_voids v where v.file_id=f.id)`);
  if (net) same("Take-home pay on the stubs equals what is paid", sum(paid.filter((p) => p.payee_kind !== "AGENCY"), (p) => p.cents), net);
  if (file) same("The file total equals the direct deposits", file.creditCents, sum(paid.filter((p) => p.method === "ACH"), (p) => p.cents));
  return { file, paid, net };
}

const paydayOf = (run) => sql(`select content->>'payday' from workforce.payroll_runs where id='${run}'`);
/** True when today is in an earlier year than the payday. A check handed over now would be in the wrong year, so it cannot be marked yet. */
export const paydayNextYear = (run) => paydayOf(run).slice(0, 4) > today.slice(0, 4);
const complete = async (ctx, run, by) => (await ctx.db.must(ctx[by], "payroll_payments_read", { p_run: run })).payment_complete === true;
const HANDED_OVER = "What date were the checks handed over or ready to collect?";
/** Opens the question about the checks and types a day. Gives back the button that would record it. */
async function typeCheckDay(m, day) {
  await m.press("The checks are written");
  await m.page.getByLabel(HANDED_OVER).fill(day);
  await m.settle();
  return m.page.getByRole("button", { name: "Yes, every check is written", exact: true });
}
/** A day in another year than the payday: refused on the page, with a link to what to do instead, and refused by the server and the database. */
export async function checksWrongYear(ctx, run, day, sender = "pm1") {
  const m = ctx.ui[sender];
  const due = paydayOf(run);
  await onScreen(`A check with a payday in ${due.slice(0, 4)} is not marked with a day in ${day.slice(0, 4)}, and the page says what to do`, async () => {
    await m.go(`team/payroll/run/${run}`);
    const yes = await typeCheckDay(m, day);
    await m.page.getByText(new RegExp(`payday is in ${due.slice(0, 4)}, but that day is in ${day.slice(0, 4)}`)).first().waitFor().catch(async () => {
      const box = m.page.getByLabel(HANDED_OVER);
      throw new Error(`It says nothing about the year. The day in the box: ${(await box.count()) ? (await box.inputValue()) || "empty" : "the question is closed"}. ${await m.problem()} ${(await m.text()).slice(-1200)}`);
    });
    if (!(await yes.isDisabled())) throw new Error("The button to record it is still on");
    if (!(await m.page.getByRole("link", { name: "Reverse this payment" }).count())) throw new Error("There is no link to what to do next");
  });
  const file = sql(`select f.id from workforce.payroll_files f where f.run_id='${run}' and f.kind='CHECKS' and workforce.file_live(f.id) order by f.created_at desc limit 1`);
  refused(`The server recording those checks on ${day}`, await ctx.db.fn("payroll-files", { kind: "MARK_SENT", runId: run, fileId: file, sentOn: day }, ctx[sender].token), /WRONG_YEAR/);
  refused(`The database recording those checks on ${day}`, await ctx.db.rpc("payroll_file_sent", { p_file: file, p_sent_on: day }, ctx[sender].token), new RegExp(`payday of this payment is in ${due.slice(0, 4)}`));
  if (due > today) refused(`Recording those checks on their payday, ${due}, which is still to come,`, await ctx.db.fn("payroll-files", { kind: "MARK_SENT", runId: run, fileId: file, sentOn: due }, ctx[sender].token), /cannot be in the future/);
}
export async function uploaded(ctx, run, sender = "pm1") {
  const m = ctx.ui[sender];
  await onScreen("The direct deposit file is marked as uploaded", async () => {
    await m.go(`team/payroll/run/${run}`);
    await m.press("I uploaded it");
    await m.save("Yes, I uploaded it");
    await m.page.getByText("Direct deposit: marked as uploaded.").or(m.page.getByRole("heading", { name: "Done", exact: true })).first().waitFor();
  });
}
/** Records the money as sent. `on` is the day the checks were handed over. False when the checks have to wait for the payday's year. */
export async function markSent(ctx, run, { sender = "pm1", bank = true, checks = false, on = today } = {}) {
  const m = ctx.ui[sender];
  if (bank) await uploaded(ctx, run, sender);
  if (checks && paydayNextYear(run)) {
    await checksWrongYear(ctx, run, today, sender);
    check("Until the checks are marked, the database does not say everyone is paid", !(await complete(ctx, run, sender)));
    note("These checks stay unmarked in this run", `Their payday is in ${paydayOf(run).slice(0, 4)}, and it is ${today}. The run with the later clock marks them`);
    return false;
  }
  if (checks) await onScreen(`The checks are marked as handed over on ${on}`, async () => {
    await m.go(`team/payroll/run/${run}`);
    const ask = m.page.getByRole("button", { name: "The checks are written", exact: true });
    if (!(await ask.count())) throw new Error(`The page does not ask whether the checks are written. ${(await m.text()).slice(0, 900)}`);
    await typeCheckDay(m, on);
    await m.save("Yes, every check is written");
  });
  await onScreen("The page says Done", async () => {
    await m.go(`team/payroll/run/${run}`);
    await m.page.getByRole("heading", { name: "Done", exact: true }).waitFor();
  });
  check("The database says everyone is paid", await complete(ctx, run, sender));
  return true;
}

/** The journal of a run as the server makes it, for runs whose page has no QuickBooks button. */
export async function journal(ctx, run) {
  const answer = await ctx.db.fn("payroll-accounting", { runId: run, action: "FILES" }, ctx.pm1.token);
  if (!answer.ok) throw new Error(`The journal: ${JSON.stringify(answer.data).slice(0, 700)}`);
  const { date, debitCents, creditCents, lines } = answer.data;
  return { date, debitCents, creditCents, lines };
}

export async function books(ctx, run, by = "pm1") {
  const m = ctx.ui[by];
  const text = await onScreen("The QuickBooks file downloads", async () => {
    await m.go(`team/payroll/run/${run}`);
    const before = m.refusals.length;
    const wait = m.page.waitForEvent("download").catch(async () => { throw new Error(`No download. ${await m.problem(before)}`); });
    wait.catch(() => {});
    await m.press("Download QuickBooks file");
    return fs.readFileSync(await (await wait).path(), "utf8");
  });
  const [head, ...rows] = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/).map((l) => [...l.matchAll(/("([^"]|"")*"|[^,]*)(,|$)/g)].map((x) => x[1].replace(/^"|"$/g, "")));
  const column = (name) => head.findIndex((h) => h.toLowerCase().includes(name));
  const cents = (name) => sum(rows, (r) => Math.round(Number((r[column(name)] || "0").replace(/,/g, "")) * 100));
  const [debit, credit] = [cents("debit"), cents("credit")];
  check(`The journal balances: ${debit} = ${credit}`, debit > 0 && debit === credit, text.slice(0, 1200));
  return { text, debit };
}
export { paydays };
