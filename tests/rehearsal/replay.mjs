// Replays the clinic day against a running rig and checks what each person sees.
//
//   node tests/rehearsal/clinic-day.mjs --run-synthetic-local      (first window, wait for "Ready")
//   node tests/rehearsal/replay.mjs [step ...] [--shots=/some/folder]
//
// With no step named it runs all of them in order; later steps build on earlier ones, so start from
// a fresh rig. The provider's answer is made up: nothing is ever sent.
import fs from "node:fs";
import path from "node:path";

const shotsArg = process.argv.find((a) => a.startsWith("--shots="))?.slice(8);
if (shotsArg) fs.mkdirSync(shotsArg, { recursive: true });
const wanted = process.argv.slice(2).filter((a) => !a.startsWith("--"));

// Runs inside the rig before every step.
const prelude = (shots) => {
  const g = globalThis;
  g.shot = async (p, name) => { if (shots) await p.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };
  g.denver = (ms = 0) => new Date(Date.now() + ms).toLocaleString("sv-SE", { timeZone: "America/Denver" }).slice(0, 16).replace(" ", "T");
  g.DAY = 864e5;
  g.DLG = "[role=dialog],[role=alertdialog]";
  // Waits for words to appear, then says whether they did.
  g.sees = async (p, words, ms = 15_000, sel = "main") => {
    const re = words instanceof RegExp ? words : new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 400)))
      if (re.test(await p.locator(sel).first().innerText().catch(() => ""))) return true;
    return false;
  };
};

const steps = {
  async access({ open, APP, sql, check, sees, people, errs, shot, sleep }) {
    const a = await open("admin");
    await a.goto(`${APP}/hub/admin/staff`);
    for (const [key, name, role] of [["dvm", "Dana Vetson", "Veterinarian"], ["tech", "Toni Techley", "Technician"], ["staff", "Sam Frontdesk", null], ["staffb", "Blair Deskmate", null]]) {
      const on = a.getByRole("button", { name: `Turn on access for ${name}` });
      await on.waitFor();
      if (role) {
        await a.getByRole("combobox", { name: `Role for ${name}` }).click();
        await a.getByRole("option", { name: role }).click();
        await sleep(1200);
      }
      await on.click();
      await a.getByRole("button", { name: `Turn off access for ${name}` }).waitFor();
      const saved = sql(`select string_agg(role::text, ',') from user_roles where user_id='${people[key].id}'`);
      check(`${name} is given exactly the role shown`, saved === { dvm: "DVM", tech: "TECH" }[key] || (!role && saved === "STAFF"), saved);
    }
    const s = await open("staff");
    check("a new front-desk person lands on Home", await sees(s, /Sam/) && !(await s.locator("body").innerText()).includes("Staff access unavailable"));
    sql(`delete from user_roles where user_id='${people.staffb.id}'`);
    await a.reload();
    check("a person with no saved role is named, not guessed", await sees(a, "Blair Deskmate can't use the hub yet"));
    await shot(a, "staff-needs-role-1280");
    await a.getByRole("button", { name: "Save as Front desk & staff" }).click();
    await sleep(1500);
    check("one click repairs it", sql(`select role from user_roles where user_id='${people.staffb.id}'`) === "STAFF");
    check("the change is in the audit log", Number(sql("select count(*) from audit_logs where table_name='staff_access'")) >= 5);
    errs("admin");
  },

  async inquiry({ open, APP, sql, check, sees, shot, sleep }) {
    const v = await open("visitor", { signedIn: false });
    const send = async (name, email, phone, subject, consent) => {
      await v.goto(`${APP}/contact`);
      await v.fill("#name", name); await v.fill("#email", email); await v.fill("#subject", subject); await v.fill("#phone", phone);
      if (consent) await v.locator("#sms_consent").click();
      await v.fill("#message", "Synthetic message for the rehearsal."); await v.getByRole("button", { name: "Send Message" }).click(); await sleep(4000);
    };
    await send("Marlo Testerman", "marlo@example.test", "720-555-0142", "New puppy visit", true);
    await send("Noa Notexts", "noa@example.test", "720-555-0143", "Cat visit", false);
    const s = await open("staff");
    for (const [subject, name, pet] of [["New puppy visit", "Marlo Testerman", "Biscuit"], ["Cat visit", "Noa Notexts", "Pickle"]]) {
      await s.goto(`${APP}/hub/inquiries`);
      await s.getByRole("button", { name: new RegExp(subject) }).click();
      await s.getByRole("button", { name: new RegExp(`Add ${name}`) }).click();
      await s.fill("#new-client-pet", pet);
      await s.locator("[role=dialog]").getByRole("button", { name: "Create Client" }).click(); await sleep(3000);
      const detail = s.locator("section[aria-label='Inquiry detail']");
      check(`${name}: nothing is recorded before a person decides`, sql(`select count(*) from sms_consent c join clients k on k.id=c.client_id where k.full_name='${name}'`) === "0");
      const record = s.getByRole("button", { name: "Save this text consent" });
      if (name === "Marlo Testerman") {
        await detail.getByRole("checkbox").first().check(); await detail.getByLabel("Review evidence").fill("Called back and confirmed by phone");
        await detail.getByRole("button", { name: "Confirm reply destination" }).click(); await sleep(2000);
        await shot(s, "inquiry-consent-1280");
        await record.click(); await sleep(2500);
        const saved = sql("select phone_number||' '||opted_in||' '||consent_method from sms_consent");
        check("website consent carries over for the same number", /7205550142 true WEB_FORM/.test(saved), saved);
      } else check("a client who did not agree is not offered it", (await record.count()) === 0);
    }
    globalThis.cid = sql("select id from clients where first_name='Marlo'"); globalThis.pid = sql("select id from pets where name='Biscuit'");
    check("client and pet were made", !!cid && !!pid);
  },

  async booking({ open, APP, sql, check, sees, shot, denver, sleep, DAY }) {
    const a = await open("admin");
    await a.goto(`${APP}/hub/tools/care-reminders`); await a.getByText("Reminder setup").first().click();
    for (const [name, channel, body] of [["Visit reminder email", "Email", "Hello from The Living Room Vet. {{patient_name}} has {{care_name}} on {{due_date}}."], ["Visit reminder text", "SMS", "The Living Room Vet: {{patient_name}} has {{care_name}} on {{due_date}}. Reply STOP to opt out."]]) {
      await a.getByRole("button", { name: "New reviewed reminder wording" }).click(); await a.fill("#care-setting-name", name); await a.locator("#care-channel").selectOption(channel); await a.fill("#care-offset", "1"); await a.fill("#care-body", body);
      await a.getByLabel("Active setting").setChecked(true); await a.fill("#care-review", "Synthetic review"); await a.getByRole("button", { name: "Save reviewed care settings" }).click(); await sleep(2000);
    }
    for (const [key, name] of [["email", "Visit reminder email"], ["sms", "Visit reminder text"]]) {
      await a.getByRole("button", { name: `Review clinic appointments ${key} policy` }).click(); await a.getByLabel("Enable this reviewed delivery policy").check();
      const label = (await a.locator("#delivery-wording option").allInnerTexts()).find((o) => o.includes(name));
      await a.locator("#delivery-wording").selectOption({ label }); if (key === "email") await a.fill("#delivery-subject", "Your upcoming visit"); await a.fill("#delivery-review", "Synthetic approval");
      const boxes = a.getByRole("checkbox", { name: /verified|confirm/i }); for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check();
      await a.getByRole("button", { name: "Save reviewed delivery policy" }).click(); await sleep(2000);
    }
    const b = await open("staffb"); await b.goto(`${APP}/hub/schedule`);
    const d = await open("dvm"); await d.goto(`${APP}/hub`);
    globalThis.bookVisit = async (p, when, reason) => {
      await p.goto(`${APP}/hub/schedule?book=1&client=${cid}&pet=${pid}`); await p.locator("#booking-reason").waitFor(); await sleep(1200);
      await p.selectOption("#booking-pet", { label: "Biscuit" }).catch(() => {}); await p.fill("#booking-reason", reason); await p.selectOption("#booking-clinician", { label: "Dana Vetson" }); await p.fill("#booking-time", when);
      await p.getByRole("button", { name: "Save appointment" }).click(); await sleep(2500);
    };
    const s = await open("staff");
    await bookVisit(s, denver(20 * 60_000), "Wellness exam");
    check("another person's open Schedule shows it without a click", await sees(b, "Biscuit", 45_000));
    check("the veterinarian's open Home shows it without a click", await sees(d, "Biscuit", 45_000));
    await bookVisit(s, `${denver(4 * DAY).slice(0, 10)}T10:00`, "Recheck ear"); await bookVisit(s, `${denver(5 * DAY).slice(0, 10)}T14:00`, "Nail trim");
    check("three visits, reminders pending for the coming two", sql("select count(distinct a.id)||'/'||count(distinct r.appointment_id) filter (where r.status='PENDING' and r.remind_at>now()) from appointments a left join appointment_reminders r on r.appointment_id=a.id") === "3/2");
  },

  async moveAndCancel({ open, APP, sql, check, service, denver, sleep, DLG, DAY }) {
    const s = await open("staff");
    const day = (n) => denver(n * DAY).slice(0, 10);
    const menu = async (date, item) => { await s.goto(`${APP}/hub/schedule?date=${date}`); await s.getByRole("button", { name: /^More for/ }).first().click(); await s.getByRole("menuitem", { name: item }).click(); };
    if (sql("select count(*) from appointments where status='CANCELLED'") === "0") {
    await menu(day(4), "Edit"); await s.locator("#booking-time").waitFor(); await sleep(1000); await s.fill("#booking-time", `${day(6)}T09:00`); await s.getByRole("button", { name: /Save/ }).last().click(); await sleep(2500);
    await menu(day(5), /Cancel visit/); await s.locator(DLG).getByRole("button", { name: /^Cancel visit/ }).click(); await sleep(2000);
    }
    check("moved and cancelled", sql("select count(*) filter (where status='CANCELLED')||'/'||count(*) filter (where (scheduled_at at time zone 'America/Denver')::date='" + day(6) + "') from appointments") === "1/1");
    globalThis.runReminders = async () => { const id = crypto.randomUUID(); const start = await service.rpc("start_reminder_scheduler_run", { p_run_id: id, p_limit: 25 }); if (start.error) throw new Error(start.error.message); const run = await service.rpc("execute_reminder_scheduler_run", { p_run_id: id }); if (run.error) throw new Error(run.error.message); };
    // Stands in for the sending worker. No provider is called.
    globalThis.worker = async (outcome = "failed", code = "provider_http_422") => {
      const { data: r, error } = await service.rpc("claim_communication"); if (error) throw new Error(error.message); if (!r?.id) return "nothing to claim";
      const start = await service.rpc("start_communication_attempt", { p_id: r.id, p_lease_token: r.lease_token, p_provider_config: r.channel === "EMAIL" ? { from: "hub@example.test", reply_to: "inbox@example.test" } : { from: "+17205550100", provider: "cloudtalk" } });
      if (start.error) throw new Error(start.error.message); if (start.data.state !== "claimed") return `stopped ${start.data.last_error}`;
      const end = await service.rpc("finish_communication_attempt", { p_id: r.id, p_lease_token: r.lease_token, p_outcome: outcome, p_provider_message_id: outcome === "accepted" ? crypto.randomUUID() : null, p_error_code: outcome === "accepted" ? null : code });
      if (end.error) throw new Error(end.error.message); return outcome;
    };
    sql("update appointment_reminders set remind_at=now()-interval '1 minute' where id=(select r.id from appointment_reminders r join appointments a on a.id=r.appointment_id where r.status='PENDING' and a.status='SCHEDULED' order by a.scheduled_at desc, r.remind_at limit 1)");
    await runReminders();
    check("the moved visit's reminder is queued", sql("select state from communication_outbox") === "pending", sql("select state from communication_outbox"));
    await menu(day(6), "Edit"); await s.locator("#booking-time").waitFor(); await sleep(1000); await s.fill("#booking-time", `${day(6)}T10:30`); await s.getByRole("button", { name: /Save/ }).last().click(); await sleep(2500);
    const said = await worker("accepted");
    check("a reminder with the old time never goes out", /stopped|nothing/.test(said), said);
    const conv = sql("select conversation_id from messages m where exists (select 1 from communication_outbox o where o.message_id=m.id) limit 1");
    await s.goto(`${APP}/hub/conversation/${conv}`); await sleep(4000);
    const words = await s.locator("main").innerText();
    check("the conversation says it was not sent", /Not sent\. When this reminder came due/.test(words) && !/No tracked delivery receipt/.test(words), words.slice(-260));
    globalThis.conv = conv;
  },
};
export { steps };

const { more } = await import("./replay-later-steps.mjs");
Object.assign(steps, more);
let failed = 0;
for (const name of wanted.length ? wanted : Object.keys(steps)) {
  if (!steps[name]) throw new Error(`No step called ${name}. Choose from: ${Object.keys(steps).join(", ")}`);
  const body = `(${prelude})(${JSON.stringify(shotsArg ? path.resolve(shotsArg) : "")});
    const check = (label, ok, detail) => print((ok ? "  ok    " : "  FAIL  ") + label + (ok || detail === undefined ? "" : "\\n        saw: " + String(detail).replace(/\\n/g, " / ").slice(0, 400)));
    const {shot, denver, sees, DAY, DLG} = globalThis;
    await (${steps[name].toString().replace(/^async \w+/, "async function")})({ open, P, text, errs, focus, mark, diff, sql, service, people, sleep, APP, print, check, shot, denver, sees, DAY, DLG });`;
  const answer = await (await fetch("http://127.0.0.1:8311", { method: "POST", body, signal: AbortSignal.timeout(280_000) })).text();
  failed += (answer.match(/^( {2}FAIL|ERR )/gm) ?? []).length;
  console.log(`${name}\n${answer.trimEnd()}`);
}
console.log(failed ? `${failed} check${failed === 1 ? "" : "s"} failed` : "Every check passed");
process.exitCode = failed ? 1 : 0;
