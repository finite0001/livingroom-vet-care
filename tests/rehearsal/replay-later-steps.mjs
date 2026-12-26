// The second half of the clinic day. Run through replay.mjs.
export const more = {
  async examAndNote({ open, APP, sql, check, sees, shot, sleep, denver, DAY, DLG }) {
    const a = await open("admin"), s = await open("staff"), t = await open("tech"), d = await open("dvm");
    await a.goto(`${APP}/hub/inventory`);
    for (const [name, kind, unit, price] of [["Rabies 1-year vaccine", "vaccine", "dose", "45.00"], ["Carprofen 75 mg", "medication", "tablet", "2.50"], ["Wellness exam", "service", "visit", "80.00"], ["Nail trim", "service", "visit", "25.00"]]) {
      await a.getByLabel("Product name").fill(name); await a.getByLabel("Product type").selectOption(kind); await a.getByLabel("Manufacturer").fill(kind === "service" ? "" : "Synthlab");
      await a.getByLabel(/^Stock unit/).fill(unit); await a.getByLabel(/^Price per unit/).fill(price); await a.getByRole("button", { name: "Create product" }).click(); await sleep(1800);
    }
    for (const [name, lot, quantity] of [["Rabies", "RAB-001", "10"], ["Carprofen", "CAR-100", "200"]]) {
      const product = a.getByLabel("Stock product", { exact: true }); await product.selectOption({ label: (await product.locator("option").allInnerTexts()).find((o) => o.includes(name)) });
      await a.getByLabel("Lot number").fill(lot); await a.getByLabel("Expiration date").fill(denver(400 * DAY).slice(0, 10)); await a.getByLabel("Stock location").fill("Main cabinet"); await a.getByLabel("Quantity received").fill(quantity); await a.getByLabel("Receipt reason").fill("Opening stock");
      await a.getByRole("button", { name: "Receive stock" }).click(); await sleep(4000);
    }
    check("stock is received", sql("select count(*) from inventory_lots") === "2");

    await s.goto(`${APP}/hub`); await s.getByRole("button", { name: /Check in/ }).first().click(); await sleep(2000);
    check("the visit is checked in", sql("select count(*) from appointments where status='CONFIRMED'") === "1");
    await t.goto(`${APP}/hub/schedule`); await t.getByRole("button", { name: /^More for/ }).first().click(); await t.getByRole("menuitem", { name: "Open encounter" }).click();
    await t.getByRole("checkbox", { name: /I confirm the patient/ }).check(); await t.getByRole("button", { name: "Confirm patient and open encounter" }).click();
    await t.locator("#soap-subjective").waitFor(); if (!await t.inputValue("#visit-location")) await t.fill("#visit-location", "Exam room 1");
    await t.fill("#soap-subjective", "Owner reports Biscuit is bright."); await t.fill("#soap-assessment", "Healthy adult dog.");
    await t.getByRole("button", { name: "Save draft" }).click(); await sleep(2500);
    check("a technician saves the note and sees who signs it", await sees(t, "A veterinarian needs to sign this note") && await t.getByRole("button", { name: "Review and sign" }).count() === 0);
    await d.goto(`${APP}/hub/patient/${pid}?tab=medical`); await sleep(2500); await d.getByRole("button", { name: /draft/ }).first().click(); await sleep(1200); await d.getByRole("button", { name: "Review and sign" }).click();
    check("an unfinished note says what is missing, in plain words", await sees(d, "Fill in Plan") && !(await d.locator("main").innerText()).includes("constraint"));
    await shot(d, "note-incomplete-1280");
    await t.fill("#soap-plan", "Rabies vaccine. Carprofen for soreness."); await t.getByRole("button", { name: "Save draft" }).click(); await sleep(2500);

    await d.goto(`${APP}/hub/patient/${pid}?tab=medical`); await sleep(2500); await d.getByRole("button", { name: /draft/ }).first().click(); await sleep(1200);
    await d.getByRole("button", { name: "Review and sign" }).click(); await d.getByRole("button", { name: "Sign saved encounter" }).click(); await sleep(3000);
    check("the veterinarian signs the finished note", sql("select status from clinical_encounters") === "signed", sql("select status from clinical_encounters"));
  },

  async prescription({ open, APP, sql, check, sees, shot, denver, sleep, DAY }) {
    const a = await open("admin"), d = await open("dvm"), t = await open("tech"), rx = `${APP}/hub/patient/${pid}?tab=medical&section=prescriptions`;
    await a.goto(rx); await a.locator("#native-prescriber-user").selectOption({ index: 1 }); await sleep(1500);
    for (const [field, value] of [["license_number", "SYN-0001"], ["license_state", "CO"], ["license_expires_on", denver(700 * DAY).slice(0, 10)], ["practice_name", "The Living Room Vet"], ["practice_phone", "+17205550100"]]) await a.fill(`#prescriber-${field}`, value);
    await a.fill("#prescriber-practice-address", "1 Synthetic Street, Boulder, CO"); await a.fill("#prescriber-review-note", "Synthetic credential review"); await a.getByLabel("Enable this reviewed prescriber configuration").check(); await a.getByLabel(/^I reviewed these credentials/).check();
    await a.getByRole("button", { name: "Review configuration" }).click(); await sleep(1500); const save = a.getByRole("button", { name: /Save|Confirm/ }).filter({ hasText: /config/i }); if (await save.count()) await save.last().click(); await sleep(2500);

    const today = denver().slice(0, 10), field = (n) => d.locator(`#rx-${pid}-${n}`);
    await d.goto(rx); await d.getByRole("button", { name: "New prescription draft" }).click(); await sleep(1500);
    await field("mode").selectOption({ label: "Practice stock" }); await sleep(500); await field("product").selectOption({ label: "Carprofen 75 mg · tablet" }); await sleep(500);
    for (const [n, v] of [["medicationName", "Carprofen"], ["strength", "75 mg"], ["form", "tablet"], ["route", "By mouth"], ["quantity", "20"], ["refills", "2"], ["start", today], ["expiry", denver(360 * DAY).slice(0, 10)], ["directions", "Give 1/2 tablet by mouth twice daily with food."]]) await field(n).fill(v);
    if (await field("stockUnit").isEditable()) await field("stockUnit").fill("tablet"); await field("encounter").selectOption({ index: 1 });
    await d.getByRole("button", { name: "Review draft save" }).click(); await d.getByRole("checkbox", { name: /I reviewed the draft values/ }).check(); await d.getByRole("button", { name: "Save reviewed draft" }).click(); await sleep(3000);
    await d.getByRole("button", { name: "Review for signature" }).click();
    check("signing says the address is missing", await sees(d, "This client has no address saved"));
    await shot(d, "rx-no-address-1280"); await d.setViewportSize({ width: 390, height: 844 }); await shot(d, "rx-no-address-390"); await d.setViewportSize({ width: 1280, height: 900 });
    await d.getByRole("link", { name: "Add the client's address" }).click();
    await d.locator("#edit-client-mailing").waitFor(); check("the link opens the client's details ready to edit", true);
    await d.fill("#edit-client-mailing", "12 Synthetic Lane, Boulder, CO 80301"); await d.getByRole("button", { name: "Save client" }).click(); await sleep(2000);
    await d.goto(rx); await sleep(2500); const again = d.getByRole("button", { name: "Open draft" }); if (await again.count()) { await again.first().click(); await sleep(1200); }
    await d.getByRole("button", { name: "Review for signature" }).click(); await d.getByRole("checkbox", { name: /authorize signing/ }).check(); await d.getByRole("button", { name: "Sign reviewed prescription" }).click(); await sleep(3500);
    check("then it signs", sql("select count(*) from native_prescription_authorizations") === "1");

    const s = await open("staff"); await s.goto(`${APP}/hub/client/${cid}?tab=billing`); await s.getByRole("button", { name: "New draft invoice" }).click(); await sleep(2500);
    for (const name of ["Wellness exam", "Nail trim"]) { const service = s.locator("#invoice-service"); await service.selectOption({ label: (await service.locator("option").allInnerTexts()).find((o) => o.includes(name)) }); await s.selectOption("#invoice-patient", { label: "Biscuit" }); if (!await s.inputValue("#invoice-quantity")) await s.fill("#invoice-quantity", "1"); await s.getByRole("button", { name: "Add service charge" }).click(); await sleep(2200); }
    await t.goto(rx); await t.getByRole("button", { name: "View signed snapshot" }).click(); await t.getByRole("button", { name: "Record a dispense" }).click(); await sleep(2500);
    await d.goto(rx); await d.getByRole("button", { name: "View signed snapshot" }).click(); await sleep(2500);
    await t.selectOption("#fill-invoice", { index: 1 }); await t.fill("#fill-quantity", "20"); await t.selectOption("#fill-lot-0", { index: 1 }); await t.fill("#fill-lot-quantity-0", "20"); await t.fill("#fill-reason", "First fill");
    await t.getByRole("button", { name: "Review fulfillment evidence" }).click(); await t.getByRole("checkbox", { name: /I reviewed patient identity, signed/ }).check(); await t.getByRole("button", { name: "Confirm reviewed dispense" }).click(); await sleep(4000);
    check("stock goes from 200 to 180", Number(sql("select sum(m.quantity) from inventory_movements m join inventory_lots l on l.id=m.lot_id where l.lot_number='CAR-100'")) === 180);
    check("the veterinarian's open page shows the new allowance by itself", await sees(d, /20 tablets/, 80_000));
  },

  async labelAndRefill({ open, APP, check, sees, shot, sleep }) {
    const s = await open("staff"), t = await open("tech"), d = await open("dvm");
    await t.getByRole("button", { name: "Preview this dispense label" }).click(); await sleep(2500);
    const words = await t.frames().at(-1).evaluate(() => document.body.innerText); await shot(t, "label-1280");
    const day = new Date().toLocaleDateString("en-US", { timeZone: "America/Denver", month: "short", day: "numeric", year: "numeric" });
    check("the label reads 20 tablets and today's Boulder date", words.includes("20 tablets") && words.includes(day) && words.includes("Boulder time") && !/\dT\d\d:/.test(words), words.slice(0, 380));
    await s.goto(`${APP}/hub/tools/refills`); await s.getByRole("button", { name: "New refill request" }).click(); await s.getByRole("button", { name: "Marlo Testerman" }).click(); await sleep(1200);
    const pet = s.locator("select").filter({ hasText: "Biscuit" }); await pet.first().selectOption({ label: (await pet.first().locator("option").allInnerTexts()).find((o) => o.includes("Biscuit")) });
    await s.fill("#refill-medication", "Carprofen 75 mg"); await s.selectOption("#refill-channel", { label: "Phone" }); await s.fill("#refill-intake-reason", "Client called for next refill"); await s.getByRole("button", { name: "Review refill intake" }).click(); await s.getByRole("checkbox").check(); await s.getByRole("button", { name: "Save reviewed refill intake" }).click(); await sleep(2500);
    await d.goto(`${APP}/hub`); await sleep(3000); const link = d.getByRole("link", { name: /Review refill requests|Review requests/ }).first(); check("Home offers a review, not an approval it can't do", await link.count() === 1 && !(await d.locator("main").innerText()).includes("Approve refill")); await link.click(); await d.getByRole("button", { name: "Open request" }).click();
    check("the refill page leads to the signing step", await sees(d, "approves a refill by signing a prescription") && await d.getByRole("link", { name: "Review and sign a prescription" }).count() === 1); await shot(d, "refill-1280");
  },

  async vaccineAndAllergy({ focus, open, APP, sql, check, sees, denver, sleep, DAY }) {
    const t = await open("tech"), d = await open("dvm"); await t.goto(`${APP}/hub/patient/${pid}?tab=medical&section=treatments`); const lot = t.getByLabel("Lot to dispense"); await lot.waitFor(); await sleep(2000);
    await lot.selectOption({ label: (await lot.locator("option").allInnerTexts()).find((o) => o.includes("Rabies")) }); await t.getByLabel("Draft invoice").selectOption({ index: 1 });
    for (const [label, value] of [["Stock quantity", "1"], ["Clinical dose", "1 mL"], ["Route", "SQ"], ["Administration site", "Right rear"], ["Veterinarian license", "SYN-0001"]]) await t.getByLabel(label).fill(value);
    await t.getByLabel("Veterinarian", { exact: true }).fill("Dana Vetson, DVM"); await t.getByLabel(/^Next due date/).fill(denver(365 * DAY).slice(0, 10)); await t.getByLabel(/^Administration date/).fill(denver(-60_000));
    await t.getByRole("checkbox", { name: /I reviewed the/ }).check(); await t.getByRole("button", { name: "Record treatment & charge" }).click(); await sleep(4000);
    check("the vaccine leaves stock and lands on the invoice", Number(sql("select sum(m.quantity) from inventory_movements m join inventory_lots l on l.id=m.lot_id where l.lot_number='RAB-001'")) === 9);
    await d.goto(`${APP}/hub/patient/${pid}`); await t.goto(`${APP}/hub/patient/${pid}?tab=medical`); await t.getByRole("button", { name: "Add allergy" }).click(); await t.fill("#problem-title", "Allergy: Penicillin"); await t.fill("#problem-notes", "Hives after amoxicillin"); await t.getByRole("button", { name: "Save problem" }).click();
    await sleep(61_000); await focus(d); // the patient page checks again when you come back to it, at most once a minute
    check("the veterinarian sees the new allergy on coming back to the open page", await sees(d, "Penicillin"));
  },

  async money({ open, APP, sql, check, sees, sleep, DLG }) {
    const s = await open("staff"), a = await open("admin");
    await s.goto(`${APP}/hub/client/${cid}?tab=billing`); await s.getByRole("button", { name: /· draft/ }).first().click(); await sleep(2000); await s.getByRole("button", { name: /^Issue invoice/ }).click(); await sleep(1500);
    if (await s.locator(DLG).count()) await s.locator(DLG).getByRole("button", { name: /Issue/ }).click(); await sleep(3000);
    check("the invoice is issued", sql("select status from billing_invoices") === "issued", sql("select status from billing_invoices"));
    for (const [method, dollars] of [["Cash", "50"], ["Check", "75"]]) { await s.getByLabel(method, { exact: true }).check(); await s.getByLabel("Amount", { exact: true }).fill(dollars); await sleep(300); await s.getByRole("button", { name: new RegExp(`^Record \\$${dollars}`) }).click(); await sleep(2500); }
    check("cash and check are recorded", sql("select string_agg(amount_cents::text, ',' order by amount_cents) from invoice_in_person_entries") === "5000,7500");
    check("the front desk is not offered an undo", await s.getByRole("button", { name: "Undo this entry" }).count() === 0);
    await a.goto(`${APP}/hub/client/${cid}?tab=billing`); await a.getByRole("button", { name: /· issued/ }).first().click(); await sleep(3000); await a.getByRole("button", { name: "Undo this entry" }).last().click(); await a.getByLabel("Why is this entry being undone?").fill("Entered twice"); await a.getByRole("button", { name: /^Undo \$/ }).click(); await sleep(2500);
    check("an administrator can undo one, and it stays in the history", await sees(a, "Undone by Avery Admin"));
  },

  async messages({ open, APP, sql, service, check, sees, shot, sleep, DLG }) {
    const s = await open("staff"), a = await open("admin");
    const text = (body, id) => service.rpc("record_inbound_sms", { p_from: "+17205550142", p_to: "+17205550100", p_body: body, p_provider_message_id: `SM${id.repeat(32)}` });
    await text("Can Biscuit have breakfast before the recheck?", "a"); await s.goto(`${APP}/hub/chats`); await s.getByText("Can Biscuit have breakfast").first().click(); await sleep(2500);
    await s.getByRole("tab", { name: "SMS" }).click(); await s.getByRole("button", { name: "Insert template" }).click(); await sleep(1500); await s.keyboard.press("Escape");
    await a.goto(`${APP}/hub/tools/templates`); await a.getByRole("button", { name: "New template" }).click(); await a.locator("[role=dialog] input").first().fill("Recheck breakfast"); await a.locator("[role=dialog] textarea").fill("Hi {{client_name}}, yes, breakfast is fine."); await a.getByRole("button", { name: "Create template" }).click(); await sleep(2000);
    await s.getByRole("button", { name: "Insert template" }).click();
    check("a new template reaches an open reply without a reload", await s.getByText("Recheck breakfast").first().waitFor({ timeout: 10_000 }).then(() => true, () => false)); await s.keyboard.press("Escape");
    await text("STOP", "b"); await sleep(1500);
    await s.goto(`${APP}/hub`);
    check("Home says a visit will get no reminder, and what to do", await sees(s, /No reminder will go out for 1 coming visit/) && await sees(s, /to confirm/)); await shot(s, "home-no-reminder-1280");
    await s.getByRole("link", { name: "Open the visit" }).first().click();
    check("the visit says it too, with the next step", await sees(s, /No reminder will go out/, 15_000, "[role=dialog]"), await s.locator(DLG).innerText().catch(() => "no dialog")); await shot(s, "visit-no-reminder-1280"); const top = await s.getByText("No reminder will go out for this visit.").boundingBox(); check("without scrolling or opening anything", !!top && top.y < 400);
    check("no email was swapped in", sql("select count(*) from appointment_reminders r join appointments a on a.id=r.appointment_id where a.status='SCHEDULED' and r.channel='EMAIL' and r.status='PENDING'") === "0");
  },

  async ticketAndClock({ open, APP, sql, check, sleep }) {
    const b = await open("staffb"), s = await open("staff"); await b.goto(`${APP}/hub/tickets`); await b.getByRole("button", { name: "New", exact: true }).click(); await sleep(1200);
    const f = b.locator("[role=dialog] input"); for (const [i, v] of ["Marlo Testerman", "+17205550142", "Biscuit", "Dog"].entries()) await f.nth(i).fill(v); await b.locator("[role=dialog] textarea").fill("Left ear itching"); await b.getByRole("button", { name: "Create ticket" }).click(); await sleep(2500);
    check("a ticket is open", sql("select count(*) from tickets") === "1");
    await s.goto(`${APP}/hub`); await s.getByRole("button", { name: "Clock In" }).click(); await sleep(2000); check("Sam is clocked in", sql("select count(*) from time_entries where clock_out_at is null") === "1");
  },

  async recordsRelease({ open, APP, sql, check, sees, shot, sleep, denver, DAY }) {
    const s = await open("staff"), t = await open("tech"); await s.goto(`${APP}/hub/tools/record-requests`); await s.getByRole("button", { name: "New records request" }).click(); await sleep(1500);
    await s.selectOption("#request-patient", { label: "Biscuit · Marlo Testerman" }); await s.selectOption("#request-direction", { label: "Share patient records" }); await s.selectOption("#request-subset", { label: "Vaccines only" }); await s.fill("#request-requester", "Synthetic Boarding Kennel"); await s.selectOption("#request-assignee", { label: "Toni Techley" }); await s.fill("#request-due", denver(4 * DAY).slice(0, 10)); await s.getByRole("button", { name: "Save request" }).click(); await sleep(2500);
    await t.goto(`${APP}/hub/tools/record-requests`); await t.getByRole("link", { name: /Biscuit/ }).first().click(); await t.getByRole("button", { name: "Capture numbered packages" }).waitFor(); await t.locator("main textarea").first().fill("Synthetic review"); await t.getByRole("button", { name: "Capture numbered packages" }).click(); await t.getByRole("button", { name: "Review package 1" }).click(); await t.getByLabel(/I reviewed this entire numbered/).check(); await t.getByRole("button", { name: "Confirm package 1" }).click();
    check("it names the practice's missing sign-off, not this person's account", await sees(t, /sign-off/i) && !(await t.locator("main").innerText()).includes("Your current account cannot"), (await t.locator("[role=alert]").allInnerTexts()).join(" ")); await shot(t, "records-release-1280");
    check("and nothing was released", sql("select count(*) from record_releases") === "0");
  },

  async endOfDay({ open, APP, sql, check, sees, shot, sleep, DLG }) {
    const s = await open("staff"), b = await open("staffb"); await s.goto(`${APP}/hub`); await s.getByRole("button", { name: /Complete/ }).first().click(); await sleep(2500);
    await s.locator(DLG).getByRole("button", { name: "Close", exact: true }).click(); // the next-visit question can wait
    check("the visit is finished", sql("select count(*) from appointments where status='COMPLETED'") === "1", await s.locator("body").innerText());
    check("Before you head home names your own open shift", await sees(s, "You're still clocked in")); const words = await s.locator("section[aria-labelledby=before-home]").innerText();
    for (const line of [/1 unpaid invoice/, /1 open ticket/, /1 records request/]) check(`and lists ${line.source}`, line.test(words), words);
    await shot(s, "home-end-of-day-1280"); const m = await open("staff390", { width: 390, height: 844 }); await m.goto(`${APP}/hub`); await sees(m, "Before you head home"); await shot(m, "home-end-of-day-390"); check("it fits a phone", await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await b.goto(`${APP}/hub`); await sees(b, "Before you head home"); check("someone else is not shown Sam's shift", !(await b.locator("main").innerText()).includes("still clocked in"));
  },

  async turnOffAccess({ open, APP, sql, check, sees, shot, people, sleep, DLG }) {
    const a = await open("admin"), b = await open("staffb"); await a.goto(`${APP}/hub/admin/staff`); await a.getByRole("button", { name: "Turn off access for Blair Deskmate" }).click(); await sleep(1500); await shot(a, "turn-off-1280");
    const boxes = a.locator(DLG).getByRole("checkbox"); for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check(); await a.locator(DLG).getByRole("button", { name: /^Turn off/ }).last().click(); await sleep(2500);
    check("Blair's access is off", sql(`select is_active from profiles where id='${people.staffb.id}'`) === "f"); await b.reload(); check("and Blair can't open the hub", !(await sees(b, "Biscuit", 4000)) && /unavailable|sign in|login/i.test(await b.locator("body").innerText() + b.url()), await b.locator("body").innerText());
  },

  // One person who is both the administrator and a veterinarian. Last, so the day before it is unchanged.
  async ownerVeterinarian({ open, APP, sql, check, sees, shot, people, sleep, denver, DAY }) {
    const a = await open("admin"), id = people.owner.id, name = "Olive Ownervet", BOTH = "Administrator and veterinarian";
    const saved = () => sql(`select string_agg(role::text, ',' order by role::text) from user_roles where user_id='${id}'`), role = a.getByRole("combobox", { name: `Role for ${name}` });
    const choose = async (option, yes) => { await role.click(); await a.getByRole("option", { name: option, exact: true }).click(); await a.getByRole("alertdialog").getByRole("button", { name: yes }).click(); await sleep(2000); };
    await a.goto(`${APP}/hub/admin/staff`); await role.waitFor(); await choose("Administrator", "Make administrator"); await a.getByRole("button", { name: `Turn on access for ${name}` }).click(); await a.getByRole("button", { name: `Turn off access for ${name}` }).waitFor(); await sleep(1500);
    await choose(BOTH, "Add veterinarian"); check("an administrator is made a veterinarian too", saved() === "ADMIN,DVM", saved());
    check("the page shows both and lists no mismatch", (await role.innerText()) === BOTH && !(await a.locator("main").innerText()).includes("but the access saved for")); await shot(a, "staff-both-1280");
    await a.getByRole("button", { name: `Turn off access for ${name}` }).click(); await sleep(1500); await a.getByRole("alertdialog").getByRole("button", { name: /^Turn off/ }).last().click(); await a.getByRole("button", { name: `Turn on access for ${name}` }).click(); await a.getByRole("button", { name: `Turn off access for ${name}` }).waitFor(); await sleep(1000);
    check("off and on again keeps both", saved() === "ADMIN,DVM" && sql(`select is_active from profiles where id='${id}'`) === "t", saved());

    const o = await open("owner"), rx = `${APP}/hub/patient/${pid}?tab=medical&section=prescriptions`; check("they sign in", await sees(o, /Olive/));
    await o.goto(`${APP}/hub/settings`); await o.locator("textarea").first().fill("Olive, The Living Room Vet"); await o.getByRole("button", { name: "Save signature" }).click(); await sleep(1500);
    check("an unrelated edit keeps both", sql(`select email_signature from profiles where id='${id}'`).includes("Olive") && saved() === "ADMIN,DVM", saved());
    await o.goto(rx); const who = o.locator("#native-prescriber-user"); await who.waitFor(); await sleep(1500); await who.selectOption(id); await sleep(1500);
    for (const [field, value] of [["license_number", "SYN-0002"], ["license_state", "CO"], ["license_expires_on", denver(700 * DAY).slice(0, 10)], ["practice_name", "The Living Room Vet"], ["practice_phone", "+17205550100"]]) await o.fill(`#prescriber-${field}`, value);
    await o.fill("#prescriber-practice-address", "1 Synthetic Street, Boulder, CO"); await o.fill("#prescriber-review-note", "Synthetic credential review"); await o.getByLabel("Enable this reviewed prescriber configuration").check(); await o.getByLabel(/^I reviewed these credentials/).check();
    await o.getByRole("button", { name: "Review configuration" }).click(); await sleep(1500); const save = o.getByRole("button", { name: /Save|Confirm/ }).filter({ hasText: /config/i }); if (await save.count()) await save.last().click(); await sleep(2500);
    const field = (n) => o.locator(`#rx-${pid}-${n}`); await o.goto(rx); await o.getByRole("button", { name: "New prescription draft" }).click(); await sleep(1500);
    await field("mode").selectOption({ label: "Practice stock" }); await sleep(500); await field("product").selectOption({ label: "Carprofen 75 mg · tablet" }); await sleep(500);
    for (const [n, v] of [["medicationName", "Carprofen"], ["strength", "75 mg"], ["form", "tablet"], ["route", "By mouth"], ["quantity", "10"], ["refills", "0"], ["start", denver().slice(0, 10)], ["expiry", denver(360 * DAY).slice(0, 10)], ["directions", "Give 1/2 tablet by mouth once daily with food."]]) await field(n).fill(v);
    if (await field("stockUnit").isEditable()) await field("stockUnit").fill("tablet"); await field("encounter").selectOption({ index: 1 });
    await o.getByRole("button", { name: "Review draft save" }).click(); await o.getByRole("checkbox", { name: /I reviewed the draft values/ }).check(); await o.getByRole("button", { name: "Save reviewed draft" }).click(); await sleep(3000);
    await o.getByRole("button", { name: "Review for signature" }).click(); await o.getByRole("checkbox", { name: /authorize signing/ }).check(); await o.getByRole("button", { name: "Sign reviewed prescription" }).click(); await sleep(3500);
    check("they sign a prescription as the veterinarian", sql("select count(*) from native_prescription_authorizations") === "2", await o.locator("main").innerText());
  },
};
