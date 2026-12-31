// Journey 1, first half: from an empty database to a clinic that can pay people.
import { randomUUID } from "node:crypto";
import { sql, sqlJson } from "./stack.mjs";
import { Screen, totp } from "./people.mjs";
import { check, defect, note, onScreen, pass, refused, same } from "./report.mjs";
import { paydays, periods, plus, today, YEAR } from "./dates.mjs";

export async function accounts(ctx) {
  const { db } = ctx;
  ctx.admin = await db.account("admin", "Synthetic", "Administrator", { role: "ADMIN" });
  ctx.pm1 = await db.account("manager", "Synthetic", "Manager");
  ctx.pm2 = await db.account("second", "Synthetic", "Second");
  ctx.s1 = await db.account("casey", "Synthetic", "Casey");
  ctx.s2 = await db.account("riley", "Synthetic", "Riley");
  // No bank account, so always paid by check.
  ctx.s3 = await db.account("morgan", "Synthetic", "Morgan");
  ctx.cpa = await db.account("accountant", "Synthetic", "Accountant", { staff: false });
}

/** The first day of a clinic: an administrator who has a password only, no authenticator and no payroll access, and nobody else who has any. Everything is done on the screen. */
export async function firstAdministrator(ctx) {
  const { db, admin, pm1, pm2 } = ctx;
  same("Nobody has payroll or time access, and the administrator has no authenticator", [Number(sql("select count(*) from workforce.access where time_manager or pay_manager")), Number(sql(`select count(*) from auth.mfa_factors where user_id='${admin.id}'`))], [0, 0]);
  const password = await db.signIn(admin);
  const give = (id, data, token) => db.rpc("workforce_command", { p_action: "access", p_id: id, p_data: data }, token);
  refused("Giving payroll access with only a password", await give(pm1.id, { time_manager: true, pay_manager: true }, password), /TWO_STEP_REQUIRED/);
  refused("The administrator giving it to themselves with only a password", await give(admin.id, { time_manager: true, pay_manager: true }, password), /TWO_STEP_REQUIRED/);
  refused("Someone on the staff giving it to themselves", await give(pm1.id, { time_manager: true, pay_manager: true }, await db.signIn(pm1)), /Administrator required/);
  const s = await Screen.open(admin);
  ctx.ui.admin = s;
  await onScreen("The administrator signs in with only a password", () => s.signIn());
  const pick = async (who, time) => {
    await s.page.getByLabel("Employee", { exact: true }).selectOption(who.id);
    await s.page.getByLabel("Approve time and leave", { exact: true }).setChecked(time);
    await s.page.getByLabel("Manage private pay and benefits", { exact: true }).setChecked(true);
  };
  const has = (who) => sqlJson(`select time_manager time,pay_manager pay from workforce.access where staff_id='${who.id}'`);
  await onScreen("Giving access asks for two-step sign-in first, and leads to its page", async () => {
    await s.go("team/time-off?tab=access");
    await pick(pm1, true);
    await s.press("Save");
    await s.page.getByText("Not saved yet: this needs your sign-in code.").waitFor();
    await s.page.locator('[role=alert] a[href*="/hub/account/two-step"]').first().click();
    await s.page.waitForURL(/account\/two-step/);
    await s.settle();
  });
  same("Nothing was given yet", has(pm1), []);
  await onScreen("They set up an authenticator there and go back to the same choices", async () => {
    await s.press("Set up");
    admin.secret = (await s.page.locator("p.font-mono").innerText()).trim();
    await s.page.getByLabel("6-digit code").fill(totp(admin.secret));
    await s.press("Finish");
    await s.page.getByText("You can save payroll now.").waitFor();
    await s.page.getByRole("link", { name: "Go back" }).click();
    await s.page.getByText("Assign approver permissions").waitFor();
    await s.settle();
    const kept = [await s.page.getByLabel("Employee", { exact: true }).inputValue(), await s.page.getByLabel("Approve time and leave", { exact: true }).isChecked(), await s.page.getByLabel("Manage private pay and benefits", { exact: true }).isChecked()];
    if (JSON.stringify(kept) !== JSON.stringify([pm1.id, true, true])) throw new Error(`The choices were not kept: ${JSON.stringify(kept)}`);
  });
  for (const [who, time] of [[pm1, true], [pm2, false]]) await onScreen(`The administrator gives ${who.name} access`, async () => {
    await pick(who, time);
    const before = s.refusals.length;
    await s.press("Save");
    await s.page.getByText("Saved.", { exact: true }).waitFor().catch(async () => { throw new Error(await s.problem(before)); });
    await s.settle();
    if (JSON.stringify(has(who)) !== JSON.stringify([{ time, pay: true }])) throw new Error(`Stored: ${JSON.stringify(has(who))}`);
  });
  await db.signInTwice(admin);
}

/** The clinic's own details, from a finished screen outside payroll. */
export async function clinicDetails(ctx) {
  const { db } = ctx;
  // The clinic's legal name comes from Clinic settings, a finished screen outside payroll.
  const { version, ...details } = (await db.rpc("public_clinic_details")).data;
  await db.must(ctx.admin, "save_clinic_details", { p_actor_id: ctx.admin.id, p_id: randomUUID(), p_expected_version: version, p_reason: "Synthetic setup",
    p_definition: { ...details, legal_name: "Synthetic Clinic LLC", email: "synthetic@example.test", phone: "(303) 555-0100", address: { ...details.address, street: "1 Synthetic Way" } } });
}

export async function signInOnScreen(ctx, ...keys) {
  for (const key of keys) {
    const screen = await Screen.open(ctx[key]);
    await screen.signIn();
    await screen.twoStep();
    ctx.ui[key] = screen;
    await ctx.db.signInTwice(ctx[key]);
  }
}

/** Hours, rates and employment types: the time side, which has its own tests. Entered by direct call. */
export async function timeRules(ctx) {
  const { db, pm1, pm2, s1, s2, s3 } = ctx;
  await db.command(pm1, "workforce", "settings", { version: 1, workweek_start: 0, weekly_hours: 40, daily_hours: 12, auto_close_hours: null, late_grace_minutes: null, payroll_provider: null });
  const type = (by, who, kind) => db.must(by, "workforce_time_rules_command", { p_action: "employment_type", p_id: randomUUID(), p_data: { staff_id: who.id, effective_from: plus(today, -60), kind, version: null } });
  await type(pm1, s1, "HOURLY");
  await type(pm1, s2, "HOURLY");
  await type(pm1, s3, "HOURLY");
  await type(pm1, pm2, "HOURLY");
  for (const [who, cents] of [[s1, 3000], [s2, 2500], [s3, 2000]]) await db.command(pm1, "people", "rate", { staff_id: who.id, effective_on: plus(today, -60), amount_cents: cents, basis: "HOURLY", reason: "Synthetic opening rate" });
}

export async function closePeriod(ctx, period, shifts) {
  const { db, pm1 } = ctx;
  const id = await db.command(pm1, "workforce", "period", period);
  for (const [who, days] of shifts) {
    for (const day of days) sql(`insert into public.time_entries(staff_id,clock_in_at,clock_out_at) values('${who.id}','${day}T16:00Z','${day}T23:59Z'),('${who.id}','${plus(day, 1)}T00:00Z','${plus(day, 1)}T00:01Z')`);
    await db.command(who, "workforce", "submit_time", {}, id);
    await db.command(pm1, "workforce", "approve_time", { staff_id: who.id }, id);
  }
  return id;
}

// Made-up numbers in the shapes the agencies print. The wage files are read for `filed`.
export const OLD_UI = { typed: "123456.12-1", filed: "01234561" };
export const WITHHOLDING = { typed: "12345678-001", filed: "12345678" };
export const FAMLI_ID = "9876543210";

export async function clinicSetup(ctx) {
  const { db } = ctx;
  const m = ctx.ui.pm1;
  const step = (name) => m.go(`team/payroll/setup?step=${name}`);
  await onScreen("Setup list opens on an empty database", async () => {
    await m.go("team/payroll/setup");
    await m.page.getByText("Tax year check").waitFor();
    if (m.refusals.length) throw new Error(await m.problem());
  });
  await onScreen("Employer name and contact", async () => {
    await step("employer");
    await m.fill("Contact person", "Synthetic Contact");
    await m.fill("Contact phone", "3035550100");
    await m.fill("Contact email", "synthetic.contact@example.test");
    await m.fill("Social Security online user ID (if you have it)", "SYNTHET1");
    await m.save("Save and next");
  });
  const says = (value) => m.page.getByText(`Colorado filings will use ${value}.`).waitFor();
  const numbers = () => sqlJson("select ein,co_ui_account ui,co_withholding_account withholding,co_famli_account famli from workforce.employer_tax_versions order by version desc limit 1")[0];
  await onScreen("Account numbers: one that is too short is refused with the rule", async () => {
    await step("accounts");
    await m.fill("Colorado unemployment account", "1234567");
    const said = await m.save("Save and next").then(() => "it was saved", (e) => e.message);
    if (!/must be 8 digits/.test(said)) throw new Error(said);
    if (numbers()) throw new Error("It was stored");
  });
  await onScreen("Account numbers: an old unemployment number and a withholding number with a site number show what will be filed", async () => {
    await step("accounts");
    await m.fill("Federal employer number", "12-0000000");
    await m.fill("Colorado unemployment account", OLD_UI.typed);
    await says(OLD_UI.filed);
    await m.fill("Colorado withholding account", WITHHOLDING.typed);
    await says(WITHHOLDING.filed);
    await m.fill("Colorado family leave account", FAMLI_ID);
    await m.save("Save and next");
  });
  note("How the two numbers are stored", JSON.stringify(numbers()));
  await onScreen("Opened again, the form still says which withholding number is filed", async () => {
    await step("accounts");
    const ui = await m.page.getByLabel("Colorado unemployment account", { exact: true }).inputValue();
    if (ui !== OLD_UI.filed) await says(OLD_UI.filed);
    await says(WITHHOLDING.filed);
  });
  await onScreen("Tax choices", async () => {
    await step("choices");
    await m.choose("How often staff are paid", "26");
    await m.choose("Federal deposit schedule", "MONTHLY");
    await m.choose("How often you pay Colorado withholding", "QUARTERLY");
    await m.choose("Does the clinic pay the employer share of Colorado family leave?", "false");
    await m.choose("Does anyone work inside Denver?", "false");
    await m.fill("What changed", "Synthetic setup");
    await m.save("Save and next");
  });
  await onScreen(`Unemployment rates for ${YEAR}`, async () => {
    await step("rates");
    await m.fill("Base rate (%)", "1.53");
    await m.fill("Support surcharge (%)", "0.17");
    await m.fill("Extra unemployment rate (on your rate notice) (%)", "0");
    await m.fill("Where these came from", "Synthetic rate notice");
    await m.fill("First payday covered", `${YEAR}-01-01`);
    await m.save("Save and next");
  });
  // This list answers for today, so rates that start next year still count as missing in December.
  ctx.employerMissing = (await db.must(ctx.pm1, "payroll_employer_read")).needs_setup;
  await onScreen("Bank account wait and retention", async () => {
    await step("safety");
    await m.fill("Days a new or changed bank account waits", "3");
    await m.fill("Days to keep numbers after someone leaves", "1460");
    await m.save(/^(Save|Send to a second person)$/, m.page.getByRole("region", { name: "Bank accounts and stored numbers" }), "Saved.");
  });
  await approveItem(ctx, "pm2", "SAFETY", "SAFETY", async () => db.must(ctx.pm2, "payroll_safety_decide", { p_version: (await db.must(ctx.pm2, "payroll_safety_read")).version, p_decision: "APPROVED" }));
  same("The wait is in force after the second person approved it", (await db.must(ctx.pm1, "payroll_safety_read")).bank_hold_days, 3);
  await onScreen("Payment limits and direct deposit settings", async () => {
    await step("safety");
    const card = m.page.getByRole("region", { name: "Payment limits" });
    await m.fill("Flag a payment this many percent above the person's usual", "50");
    await m.fill("Past payments needed before comparing", "3");
    await m.fill("Tax office details must be checked on or after", plus(today, -30));
    await m.fill("Business days the bank needs before payday", "1");
    await m.fill("Service used to pay people outside the US", "Synthetic Transfer");
    await card.getByText("Direct deposit file settings").click();
    for (const [label, value] of [["Bank's number for the file (9 digits)", "021000021"], ["Bank's name", "SYNTHETIC BANK"], ["Your sender number", "1000000000"], ["Your sender name", "SYNTHETIC CLINIC"],
      ["Company name in the file", "SYNTHETIC CLINIC"], ["Company ID from the bank", "1000000000"], ["Your bank's routing number", "021000021"], ["Words for contractor payments", "CONTRACT"]]) await m.fill(label, value);
    await m.save("Save", card, "Waiting for a second person");
  });
  await approveItem(ctx, "pm2", "PAYMENT_SETUP", "PAYMENT_SETUP");
  for (const [agency, title] of [["IRS_941", null], ["IRS_940", null], ["CO_DOR", null], ["CO_UI", null], ["CO_FAMLI", null]]) {
    await onScreen(`How ${agency} is paid`, async () => {
      await step("agencies");
      const card = m.page.locator("details").filter({ has: m.page.getByRole("heading", { level: 2 }) }).nth(["IRS_941", "IRS_940", "CO_DOR", "CO_UI", "CO_FAMLI"].indexOf(agency));
      await card.locator("summary").first().click();
      for (const [label, value] of [["Website name", "Synthetic tax site"], ["Website address", "https://tax.example.test"], ["Tax type, as the website words it", "Synthetic tax"], ["Where you got these", "Synthetic letter"]]) await m.fill(label, value, card);
      await m.choose("How the website names the period", "QUARTER", card);
      await card.getByLabel("Payment steps, one per line").fill("Sign in\nPay the amount shown");
      await m.save("Save", card);
      const saved = (await db.must(ctx.pm1, "payroll_payment_setup_read")).agencies.find((a) => a.agency === agency);
      if (!saved) throw new Error(`Nothing was saved for ${agency}${title ?? ""}. ${await m.problem()}`);
    });
    await approveItem(ctx, "pm2", "AGENCY_SETUP", agency);
  }
  await onScreen("Accounting account names", async () => {
    await step("books");
    await m.press("Fill empty boxes with the suggested names");
    await m.save("Save and next");
  });
}

/** The second person's own page: the item is in their list, opens, shows its figures and takes the answer. */
export async function approveItem(ctx, by, kind, id, otherwise = null, button = /^(Approve|Approve this payroll|Approve these payments)$/) {
  const s = ctx.ui[by];
  const rows = (await ctx.db.must(ctx[by], "payroll_waiting_for_me")).filter((w) => w.kind === kind && w.id === id);
  check(`${kind} waits for ${by} exactly once`, rows.length === 1, JSON.stringify(rows));
  await onScreen(`${by} approves ${kind} ${kind === id ? "" : `${id.slice(0, 12)} `}from Waiting for you`, async () => {
    await s.go("team/payroll");
    const before = s.refusals.length;
    const link = s.page.getByRole("region", { name: "Waiting for you" }).locator(`a[href$="/approve/${kind}/${id}"]`);
    if (!(await link.count())) throw new Error(`No link to /approve/${kind}/${id}. ${await s.problem(before)}`);
    await link.first().click();
    await s.page.waitForURL(new RegExp(`/approve/${kind}/`));
    await s.settle();
    const press = s.page.getByRole("button", { name: button });
    if (!(await press.count())) throw new Error(`No approve button. ${await s.problem(before)} Page: ${(await s.text()).slice(0, 500)}`);
    if (await press.isDisabled()) throw new Error(`The approve button is off. ${(await s.text()).slice(0, 700)}`);
    ctx.lastApproval = await s.text();
    await s.save(button);
    const left = (await ctx.db.must(ctx[by], "payroll_waiting_for_me")).some((w) => w.kind === kind && w.id === id);
    if (left) throw new Error(`Still waiting after approving. ${await s.problem(before)}`);
  }, otherwise);
}

export async function taxYear(ctx, year, signers) {
  const m = ctx.ui.pm1;
  await onScreen(`${year} checklist opens`, async () => {
    await m.go(`team/payroll/year/${year}`);
    await m.page.getByRole("heading", { name: `Ready for ${year}` }).waitFor();
    await m.page.getByRole("region", { name: "Sign off" }).waitFor();
  });
  const early = await ctx.db.fn("payroll-law", { kind: "SIGN", year, requestId: randomUUID() }, ctx.pm1.token);
  check("Signing before the list is finished is refused", early.status === 409 && early.data?.code === "NOT_READY_TO_SIGN", JSON.stringify(early));
  await onScreen(`${year}: every value reviewed one by one`, async () => {
    for (let i = 0; i < 80; i++) {
      const group = m.page.getByRole("region", { name: /Please check these/ });
      if (!(await group.count())) return;
      for (const d of await group.locator("details:not([open])").all()) await d.locator("summary").first().click().catch(() => {});
      const button = group.getByRole("button", { name: "Still correct" }).first();
      const title = await group.getAttribute("aria-label");
      const before = m.refusals.length;
      await button.click();
      await m.page.waitForFunction((was) => ![...document.querySelectorAll("section")].some((s) => s.getAttribute("aria-label") === was), title, { timeout: 15_000 }).catch(async () => { throw new Error(`The list did not move on. ${await m.problem(before)}`); });
    }
    throw new Error("More than 80 values to review");
  });
  await onScreen(`${year}: the clinic's own items`, async () => {
    if (await m.page.getByRole("button", { name: "Yes, confirm" }).count()) await m.save("Yes, confirm");
    await m.page.getByLabel(/Employees reported to Colorado family leave/).fill("4");
    await m.save("Save count");
  });
  for (const key of signers) {
    await onScreen(`${year}: ${key} signs`, async () => {
      const s = ctx.ui[key];
      await s.go(`team/payroll/year/${year}`);
      await s.save(`Sign off ${year}`);
    });
  }
}

/** The form rightly refuses numbers from the never-issued ranges, so these are two published sample numbers that Social Security voided for good, and the placeholder the repository's own tests use. The routing numbers are the banks' published test ones. */
/** [key, last name, Social Security number or null, account number or null] */
const HIRES = [["s1", "Casey", "078-05-1120", "000123456701"], ["s2", "Riley", "219-09-9999", "000123456702"], ["s3", "Morgan", "123-45-6789", null]];
export async function newHires(ctx, hires = HIRES) {
  const m = ctx.ui.pm1;
  for (const [key, last, ssn, account] of hires) {
    const who = ctx[key];
    const s = ctx.ui[key];
    await onScreen(`${key} enters their own W-4`, async () => {
      await s.go("team/payroll/my-details");
      const part = s.page.locator("details").filter({ hasText: "2. Tax forms" });
      if (!(await part.getAttribute("open")) && (await part.getAttribute("open")) !== "") await part.locator("summary").click();
      await s.choose("Step 1(c) filing status", "SINGLE_OR_MFS", part);
      await s.save("Save my form", part);
      const saved = await ctx.db.must(who, "payroll_tax_profile_read", { p_staff: who.id });
      if (!saved.forms.some((f) => f.kind === "W4")) throw new Error(`No W-4 stored. ${await s.problem()}`);
    });
    if (ssn) await onScreen(`${key} enters their own SSN`, async () => {
      await s.go("team/payroll/my-details");
      const part = s.page.locator("details").filter({ hasText: "3. Social Security number" });
      if ((await part.getAttribute("open")) === null) await part.locator("summary").click();
      await s.fill("Social Security number", "900-00-0001", part);
      const invalid = await s.save("Save number", part).then(() => "it was accepted", (e) => e.message);
      if (!/not a valid Social Security number/.test(invalid)) throw new Error(`A never-issued number: ${invalid}`);
      await s.fill("Social Security number", ssn, part);
      await s.save("Save number", part);
      await part.getByText(`On file, ending ${ssn.slice(-4)}.`).waitFor({ state: "attached" });
    });
    if (account) await onScreen(`${key} enters their own bank account`, () => bankAccount(s, "4. Bank account", "021000021", account));
    await onScreen(`A manager enters ${key}'s name, address and job`, async () => {
      await m.go(`team/payroll/people-setup?person=${who.id}`);
      const part = m.page.locator("details").filter({ hasText: "Name, address and job" });
      await part.locator("summary").click();
      for (const [label, value] of [["First name", "Synthetic"], ["Last name", last], ["Street address", "2 Synthetic Way"], ["City", "Boulder"], ["State (2 letters)", "CO"], ["ZIP code", "80302"], ["Workers' compensation class", "8831"]]) await m.fill(label, value, part);
      await m.choose("Staff group", "TECHNICIANS", part);
      await m.choose("Owner or officer of the business?", "false", part);
      await m.save("Save", part, "Saved.");
    });
    await onScreen(`A manager enters ${key}'s regular deductions`, async () => {
      await m.go(`team/payroll/people-setup?person=${who.id}`);
      const part = m.page.locator("details").filter({ hasText: "Regular deductions" });
      await part.locator("summary").click();
      if (key === "s1") {
        await m.press("Add a deduction", part);
        await m.choose("Kind", "OTHER_POSTTAX", part);
        await m.fill("Name on the pay stub", "Synthetic uniform", part);
        await m.fill("Dollars each paycheck", "12.50", part);
      }
      await m.fill("First payday", today, part);
      await m.fill("Why it is changing", "Synthetic hire", part);
      await m.save("Save deductions", part);
      const saved = await ctx.db.must(ctx.pm1, "payroll_deductions_read", { p_staff: who.id });
      if (!saved.length) throw new Error(`Nothing was saved. ${await m.problem()}`);
    });
  }
  const [{ staff_id, ciphertext }] = sqlJson("select staff_id,ciphertext from workforce.sensitive_values order by staff_id limit 1");
  check("Stored SSNs are encrypted", !!staff_id && !/078051120|078-05-1120|219099999/.test(Buffer.from(ciphertext, "base64").toString("latin1")), "plain digits were found");
}

export async function bankAccount(s, title, routing, number, route = "team/payroll/my-details") {
  await s.go(route);
  const part = s.page.locator("details").filter({ hasText: title }).first();
  if ((await part.getAttribute("open")) === null) await part.locator("summary").first().click();
  await s.fill("Routing number", routing, part);
  await s.fill("Account number", number, part);
  await s.fill("Account number again", number, part);
  await s.save("Save bank account", part);
  await part.getByText(`ending ${number.slice(-4)}`).first().waitFor({ state: "attached" });
}
export { pass, defect, paydays, periods };
