// One deposit and one check in the same payroll. The deposit is uploaded, and then the only person paid by check is taken back.
// The page has to keep saying that the check is void, also when nobody is left who is paid by check. It works on both clocks.
import { randomUUID } from "node:crypto";
import { onScreen, note, same, check } from "./report.mjs";
import { approveItem } from "./setup.mjs";
import { addContractor, contractorNow, field, waitOut } from "./journeys.mjs";
import { payPeople, uploaded } from "./run-steps.mjs";
import { paydays, plus, today, YEAR } from "./dates.mjs";

export async function onlyCheck(ctx) {
  const m = ctx.ui.pm1;
  const name = "Synthetic Fencing";
  const { contractor_id: id } = await addContractor(ctx, name, async () => {
    await field(m, "Where are they").selectOption("NO");
    await field(m, "Kind of business").selectOption("INDIVIDUAL");
    await field(m, "Form on file").selectOption("W-9");
    await field(m, "Date on that form").fill(plus(today, -20));
    await field(m, "Their taxpayer number").selectOption("OK");
  });
  const deposit = await contractorNow(ctx, ctx.depositId);
  waitOut(ctx.depositId);
  const row = (c, gross, account = null) => ({ paymentId: `synthetic-${randomUUID().slice(0, 8)}`, contractorId: c, displayName: account ? deposit.name : name, paidOn: paydays[8], grossCents: gross, reportableCents: gross, backupWithholdingCents: 0, netCents: gross, method: account ? "ACH" : "CHECK", account, memo: "Synthetic" });
  const rows = [row(ctx.depositId, 30000, { ...deposit.account, fingerprint: "on-file" }), row(id, 20000)];
  const run = randomUUID();
  note("The screens make one contractor payment at a time, so the payroll with two contractors was entered by a direct call");
  await ctx.db.must(ctx.pm1, "payroll_special_freeze", { p_id: run, p_kind: "US_CONTRACTOR", p_data: { payday: paydays[8], period: { starts_on: paydays[8], ends_on: paydays[8] }, reason: "Synthetic: two contractors", request: { form1099NecThresholdCents: 210000, contractors: rows } } });
  await approveItem(ctx, "pm2", "RUN", run);
  await payPeople(ctx, run, { reviewer: "pm2", checks: true });
  const number = ctx.nextCheck;
  await uploaded(ctx, run);
  const fix = await onScreen(`${name}, the only one paid by check, is taken back, and the page warns about the check first`, async () => {
    await m.go(`team/payroll/run/${run}?reverse=1`);
    await m.page.getByText(`Do not hand over check ${number} for ${name}.`).waitFor();
    await field(m, "Why did this pay not go out").fill("Synthetic: the check was never given");
    await m.save("Check what happens");
    if (!(await m.page.getByRole("button", { name: "Send for approval", exact: true }).count())) throw new Error(`It cannot be sent. ${(await m.text()).slice(-1800)}`);
    await m.save("Send for approval");
    return new URL(await m.page.getByRole("link", { name: "Approve and finish this reversal" }).getAttribute("href"), "http://x").pathname.split("/").pop();
  });
  await approveItem(ctx, "pm2", "RUN", fix);
  const state = await ctx.db.must(ctx.pm1, "payroll_payments_read", { p_run: run });
  const items = state.files.filter((f) => f.kind === "CHECKS").flatMap((f) => f.items);
  same("The only check is void, with its number, and nothing is left to pay", [items.map((i) => [i.void, i.check_number]), state.outstanding], [[[true, String(number)]], []]);
  await m.go(`team/payroll/run/${run}`);
  const page = await m.text();
  check(`The page still says not to hand over check ${number}`, page.includes(`Do not hand over check ${number} `), page.slice(0, 2000));
  check("The payroll does not say that the pay rules are missing, because this payday's year has them", !/tax tables and pay rules are not in the app yet/.test(page), page.slice(0, 2000));
  await onScreen(`"Pay them in a new run" opens a payment to ${name}, with a payday in ${YEAR}`, async () => {
    await m.page.getByRole("region", { name: "Reversed: pay them again" }).getByRole("link", { name: "Pay them in a new run" }).click();
    await m.settle();
    if (!(await field(m, "Flat amount for their work").count())) throw new Error((await m.text()).slice(0, 1200));
  });
}
