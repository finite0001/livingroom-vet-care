// Journey 9: every payroll call in the database and every payroll function, as six kinds of people, with input that is valid.
// The input is what the screens and the earlier journeys sent and the server accepted, or is written here for the calls no journey makes.
// Each database call is first tried as the person it is meant for, inside a transaction that is rolled back, to prove the input itself is good.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { APP, WORK, sql, sqlJson } from "./stack.mjs";
import { accepted } from "./people.mjs";
import { check, note, same } from "./report.mjs";
import { aheadMs, plus, today, YEAR } from "./dates.mjs";

// One's own details. Everyone on the staff may use these for themselves, and only a pay manager for someone else.
const OWN = new Set(["payroll_tax_profile_read", "payroll_tax_profile_save", "payroll_bank_accounts_read", "payroll_pay_split_read", "payroll_pay_split_save", "payroll_notices_read", "payroll_notice_seen", "payroll_sensitive_read",
  "payroll_stubs_read", "payroll_ytd", "payroll_my_address_save", "payroll_staff_info_read", "payroll_deductions_read", "payroll_waiting_for_me", "payroll_denver_other_employer_read"]);
// These answer everyone on the staff, with less in it. What is left out is checked below.
const LESS = new Set(["people_read", "payroll_read", "payroll_rate_requests_read"]);
const AUDITOR = ["runs", "approvals", "stubs", "liabilities", "deposits", "filings", "payment_files", "accounting_postings", "audit", "audit_verify", "employer_accounts"];
const WHO = [["none", "no sign-in"], ["staff", "staff"], ["time", "time manager"], ["password", "pay manager, password only"], ["expired", "accountant, access ended"], ["active", "accountant, access current"]];

const said = (a) => JSON.stringify(a.data ?? null);
const isRefusal = (a) => a.status === 401 || a.status === 403 || /"42501"|TWO_STEP|"NOT_WAITING"/.test(said(a));
const why = (a) => (a.data?.message ?? a.data?.error?.message ?? a.data?.error ?? a.data?.code ?? said(a)).toString().replace(/\s+/g, " ").slice(0, 90);
const empty = (data) => data === null || data === "" || (typeof data === "object" && Object.keys(data).length === 0);
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
function argument(value, type) {
  if (value === null || value === undefined) return `null::${type}`;
  if (type === "jsonb") return `${literal(JSON.stringify(value))}::jsonb`;
  if (type.endsWith("[]")) return `array[${value.map(literal).join(",")}]::${type}`;
  return `${literal(value)}::${type}`;
}

/** Runs a call in the database as one person with both sign-in steps, then takes everything back. */
function rehearse(person, call, body) {
  const claims = JSON.stringify({ sub: person.id, role: "authenticated", aal: "aal2" });
  const list = Object.entries(body).map(([name, value]) => `${name}=>${argument(value, call.kinds[name] ?? "text")}`).join(",");
  try {
    sql(`\\set VERBOSITY verbose\nbegin;select set_config('request.jwt.claims',${literal(claims)},true);set local role authenticated;select public.${call.name}(${list});rollback;`);
    return { ok: true, text: "works" };
  } catch (error) {
    const [, code = "?", text = ""] = error.message.match(/ERROR:\s+(\w{5}):\s+([^\n]*)/) ?? [null, "?", error.message.slice(-200)];
    // Past the checks of person and form: the record has moved on since (already decided, already paid, saved in a newer version).
    return { ok: code === "PT409", code, text };
  }
}

/** Input for the calls that no journey makes on its way. */
async function written(ctx) {
  const { db, pm1, s1, s2 } = ctx;
  const one = (query) => sql(query).split("\n")[0] || randomUUID();
  const period = await db.command(pm1, "workforce", "period", { starts_on: today, ends_on: plus(today, 6) }).catch((e) => { note("No open pay period could be made for the bonus and rate calls", e.message); return ctx.period1; });
  const bonus = await db.command(pm1, "people", "bonus", { staff_id: s1.id, period_id: period, amount_cents: 1000, reason: "Synthetic access check" }).catch((e) => { note("No bonus could be made for the access check", e.message); return randomUUID(); });
  const [review] = sqlJson("select id,key from workforce.law_reviews order by seq limit 1");
  if (review) await db.worker("payroll-law", { kind: "FINDINGS", findings: [{ key: review.key, year: YEAR, kind: "TEXT_CHANGED", seenOn: today, excerpt: "Synthetic finding" }] });
  const file = one("select id from workforce.payroll_files where run_id is not null order by created_at limit 1");
  const item = one("select id from workforce.payment_items where payee_kind='STAFF' limit 1");
  const account = one(`select id from workforce.bank_accounts where staff_id='${s2.id}' order by seq desc limit 1`);
  const split = randomUUID();
  await db.rpc("payroll_pay_split_save", { p_id: split, p_staff: s2.id, p_parts: [{ account_id: account, rule: { kind: "REMAINDER" } }] }, s2.token);
  const rate = randomUUID();
  await db.rpc("payroll_rate_request", { p_action: "request", p_id: rate, p_data: { staff_id: s1.id, effective_on: plus(today, 40), amount_cents: 3100, basis: "HOURLY", reason: "Synthetic access check" } }, pm1.token);
  const plan = randomUUID();
  const planBody = { p_id: plan, p_run: ctx.run1, p_data: { agency: "CO_DOR", due_on: plus(today, 60), pay_on: plus(today, 30), method: "AGENCY_SITE", run_ids: [ctx.run1] } };
  await db.rpc("payroll_deposit_plan_save", planBody, pm1.token);
  // The codes belong to an outside payroll provider, so one is named in the test row; a deduction, an export and a returned payment wait for an answer.
  sql("update workforce.settings set payroll_provider='synthetic' where true");
  const exported = randomUUID();
  await db.rpc("payroll_export_request", { p_id: exported, p_kind: "CO_UI_WAGES", p_period: `${YEAR}-Q4`, p_draft: false, p_reason: "Synthetic access check" }, pm1.token);
  const returned = one(`select id from workforce.payment_items where payee_kind='STAFF' and id<>'${item}' order by amount_cents limit 1`);
  const bounced = await db.rpc("payroll_payment_return", { p_item: returned, p_reason: "Synthetic access check" }, pm1.token);
  if (!bounced.ok) note("No payment could be marked as returned for the access check", said(bounced));
  const back = randomUUID();
  sql(`insert into workforce.payroll_send_backs(id,run_id,kind,reason,sent_by) values('${back}','${ctx.run1}','PAYMENTS','Synthetic access check','${ctx.pm2.id}')`);
  const run = ctx.run1;
  return {
    payroll_accounting_posted: { p_id: randomUUID(), p_run: run, p_deposit: null, p_version: 1, p_mapping_version: 1, p_entry_sha256: null },
    payroll_accounting_postings_read: { p_run: run, p_deposit: null, p_year: null },
    payroll_approval_read: { p_period: null, p_run: run },
    payroll_audit_read: { p_filters: {}, p_before: null, p_limit: 50 },
    payroll_bank_account_decide: { p_account: account, p_decision: "CONFIRMED", p_note: "" },
    payroll_bonus_kind_save: { p_bonus: bonus, p_discretionary: true },
    payroll_codes_save: { p_provider: "synthetic", p_codes: {}, p_version: 0 },
    payroll_deductions_decide: { p_id: one("select id from workforce.deduction_sets order by seq desc limit 1"), p_decision: "APPROVED", p_note: "" },
    payroll_export_decide: { p_id: exported, p_decision: "APPROVED", p_note: "" },
    payroll_denver_other_employer_save: { p_id: randomUUID(), p_staff: s1.id, p_data: { covered: false, effective_from: today } },
    payroll_denver_pay_save: { p_id: randomUUID(), p_run: run, p_people: [{ staff_id: s1.id, earnings_cents: 1000 }], p_month: null },
    payroll_deposit_plan_cancel: { p_id: plan },
    payroll_deposit_plan_save: planBody,
    payroll_employer_filing_read: {},
    payroll_export_request: { p_id: randomUUID(), p_kind: "CO_UI_WAGES", p_period: `${YEAR}-Q1`, p_draft: false, p_reason: "Synthetic access check" },
    payroll_file_sent: { p_file: file, p_sent_on: today },
    payroll_file_void: { p_file: file, p_reason: "Synthetic access check", p_confirm: false },
    payroll_law_challenge_decide: { p_id: review?.id ?? randomUUID(), p_decision: "CONFIRMED", p_note: "" },
    payroll_law_finding_close: { p_id: one("select id from workforce.law_findings order by recorded_at desc limit 1"), p_status: "REVIEWED", p_reason: "" },
    payroll_law_read: { p_year: YEAR, p_deposit_rules: null },
    payroll_ledger_read: { p_year: YEAR },
    payroll_liabilities_read: { p_year: YEAR },
    payroll_my_address_save: { p_address: { deliveryAddress: "3 Synthetic Way", city: "Boulder", state: "CO", zip: "80302" }, p_version: 1 },
    payroll_pay_split_decide: { p_id: split, p_decision: "CONFIRMED", p_note: "" },
    payroll_pay_split_save: { p_id: randomUUID(), p_staff: s1.id, p_parts: [] },
    // In today's run no payment for next year can be recorded as paid yet, so there is no accepted call to play back.
    ...([...accepted.keys()].some((k) => k.startsWith("payroll_outside_payment_save:")) ? {} : { payroll_outside_payment_save: { p_id: randomUUID(), p_run: ctx.cardRun, p_payment: `synthetic-${ctx.cardRun?.slice(0, 8)}`, p_paid_on: null, p_reference: "", p_reason: "Synthetic access check" } }),
    payroll_payment_resend: { p_id: randomUUID(), p_item: returned, p_send_on: plus(today, 5) },
    payroll_payment_return: { p_item: item, p_reason: "Synthetic access check" },
    payroll_payment_review: { p_id: randomUUID(), p_run: run, p_payee: s1.id, p_code: "AMOUNT_ABOVE_AVERAGE", p_note: "Synthetic access check" },
    payroll_period: { p_id: ctx.period1 },
    payroll_rate_request: { p_action: "decide", p_id: rate, p_data: { decision: "APPROVED", version: 1 } },
    payroll_reverse: { p_id: randomUUID(), p_run: run, p_reason: "Synthetic access check" },
    payroll_second_people_read: { p_first: null, p_about: null, p_run: run },
    payroll_send_back: { p_id: randomUUID(), p_run: run, p_kind: "PAYMENTS", p_reason: "Synthetic access check" },
    payroll_send_back_answer: { p_id: back, p_note: "Synthetic access check" },
    payroll_sensitive_erase: { p_staff: s2.id },
    payroll_setup_registration_save: { p_id: randomUUID(), p_item: "synthetic-item", p_done_on: today, p_note: "" },
    payroll_special_read: { p_year: YEAR },
    payroll_stubs_read: { p_year: YEAR, p_staff: s1.id },
    payroll_ytd: { p_year: YEAR, p_staff: s1.id, p_before: null },
  };
}

/** The six sign-ins. The accountant whose access ended really had it: the end date is moved into the past in the test row, as time would. */
async function people(ctx) {
  const { db, admin } = ctx;
  if (!ctx.tm) {
    ctx.tm = await db.account("times", "Synthetic", "Times");
    await db.command(admin, "workforce", "access", { time_manager: true, pay_manager: false }, ctx.tm.id);
  }
  const grant = async (key, name) => {
    ctx[key] ??= await db.account(key, "Synthetic", name, { staff: false });
    const id = randomUUID();
    await db.must(admin, "payroll_auditor_command", { p_action: "grant", p_id: id, p_data: { auditor_email: ctx[key].email, expires_at: new Date(Date.now() + aheadMs() + 30 * 86_400_000).toISOString(), note: "", show_account_numbers: true } });
    await db.signInTwice(ctx[key]);
    return id;
  };
  if (!sql(`select count(*) from workforce.auditor_grants where auditor_id='${ctx.cpa?.id ?? randomUUID()}' and revoked_at is null and expires_at>now()`).match(/^[1-9]/)) await grant("cpa", "Accountant");
  await db.signInTwice(ctx.cpa);
  const ended = await grant("cpa2", "Former");
  const before = await db.rpc("auditor_read", { p_resource: "runs", p_params: { year: YEAR } }, ctx.cpa2.token);
  check("The second accountant can read while their access is current", before.ok, said(before));
  sql(`set session_replication_role=replica; update workforce.auditor_grants set granted_at=now()-interval '3 days',expires_at=now()-interval '1 minute' where id='${ended}';`);
  await db.signInTwice(ctx.tm);
  return { none: null, staff: ctx.s1.token, time: ctx.tm.token, password: await db.signIn(ctx.pm1), expired: ctx.cpa2.token, active: ctx.cpa.token };
}

export async function accessMatrix(ctx) {
  const { db, s1, s2, s3, pm1, pm2, admin } = ctx;
  for (const key of ["admin", "pm1", "pm2", "s1", "s2"]) await db.signInTwice(ctx[key]);
  // Taken before this journey's own calls are added to it.
  const played = [...accepted.values()].map((c) => ({ ...c, body: structuredClone(c.body) }));
  const tokens = await people(ctx);
  const byHand = await written(ctx);
  const calls = sqlJson(`select p.proname name,coalesce(p.proargnames,'{}') names,pronargs::int count,pronargdefaults::int defaults,coalesce((select array_agg(format_type(t,null) order by n) from unnest(p.proargtypes) with ordinality x(t,n)),'{}') types,
    has_function_privilege('authenticated',p.oid,'execute') users from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and(p.proname like 'payroll\\_%' or p.proname in('people_read','people_command')) order by 1`);
  const rows = [];
  const wrong = { allowed: [], unclear: [], own: [] };
  const unproven = [];
  const add = (name, cells) => rows.push([name, ...WHO.map(([key]) => cells[key] ?? "-")]);
  const cell = (a) => `${a.ok ? "allowed" : isRefusal(a) ? "refused" : "other"}: ${a.ok ? (empty(a.data) ? "nothing in it" : "answered") : why(a)}`;
  const others = (who) => (who === "password" ? [s1.id, s2.id, s3.id] : [s2.id, s3.id]);
  const showsOthers = (who, a) => { const { staff: _names, ...rest } = Array.isArray(a.data) ? { list: a.data } : a.data ?? {}; return others(who).some((id) => JSON.stringify(rest).includes(id)); };

  // ---------- The database ----------
  for (const c of calls) {
    c.kinds = Object.fromEntries(c.types.map((t, i) => [c.names[i], t]));
    const captured = played.filter((p) => p.name === c.name).map((p) => p.body);
    const hand = byHand[c.name];
    const blank = { uuid: ctx.run1, integer: YEAR, bigint: 1, boolean: false, jsonb: {}, "text[]": ["SSN"], "uuid[]": [s1.id], text: "x" };
    let inputs = hand ? [hand, ...captured.filter((b) => b.p_action && b.p_action !== hand.p_action)] : captured;
    const guessed = !inputs.length;
    if (guessed) inputs = [Object.fromEntries(c.types.slice(0, c.count - c.defaults).map((t, i) => [c.names[i], blank[t] ?? "x"]))];
    for (const body of inputs) {
      const label = body.p_action ? `${c.name} ${body.p_action}` : c.name;
      if (c.users) {
        const tries = (OWN.has(c.name) ? [s1, s2, pm1] : [pm1, pm2, admin]).map((p) => rehearse(p, c, body));
        const best = tries.find((t) => t.ok) ?? tries.find((t) => t.code !== "42501") ?? tries[0];
        if (!best.ok) unproven.push(`${label}: ${best.code} ${best.text.slice(0, 140)}`);
      } else if (guessed) c.server = true;
      const cells = {};
      for (const [who] of WHO) {
        // Own details: once for oneself, once for someone else.
        const mine = { staff: s1.id, time: ctx.tm.id, password: pm1.id }[who];
        if (OWN.has(c.name) && mine) {
          const forSelf = { ...body, ..."p_staff" in c.kinds ? { p_staff: mine } : {}, ..."p_id" in c.kinds && /_save$/.test(c.name) ? { p_id: randomUUID() } : {} };
          const a = await db.rpc(c.name, forSelf, tokens[who]);
          cells[who] = `own ${cell(a)}`;
          if (who !== "password" && isRefusal(a)) wrong.own.push(`${who} ${label} for themselves -> ${a.status} ${why(a)}`);
          if (a.ok && !empty(a.data) && showsOthers(who, a)) wrong.allowed.push(`${who} ${label} for themselves shows someone else`);
          if ("p_staff" in c.kinds) {
            const b = await db.rpc(c.name, { ...forSelf, p_staff: who === "staff" ? s2.id : s1.id }, tokens[who]);
            cells[who] += `; someone else's ${cell(b)}`;
            if (b.ok && !empty(b.data)) wrong.allowed.push(`${who} ${label} for someone else -> ${said(b).slice(0, 200)}`);
            else if (!b.ok && !isRefusal(b)) wrong.unclear.push(`${who} ${label} for someone else -> ${b.status} ${why(b)}`);
          }
          continue;
        }
        const a = await db.rpc(c.name, body, tokens[who]);
        cells[who] = cell(a);
        if (LESS.has(c.name) && mine) {
          if (a.ok && showsOthers(who, a)) wrong.allowed.push(`${who} ${label} shows someone else's rows`);
          if (["people_read", "payroll_read"].includes(c.name)) {
            if (!a.ok) wrong.own.push(`${who} ${label} -> ${a.status} ${why(a)}`);
            else if ((a.data.two_step_needed === true) !== (who === "password")) wrong.own.push(`${who} ${label}: two_step_needed is ${a.data.two_step_needed}`);
            cells[who] += `, two_step_needed ${a.data?.two_step_needed}`;
          }
        } else if (who === "password" && c.name === "payroll_codes_read") {
          // Decided: it shows no one's pay, so a password is enough for a pay manager.
          if (!a.ok) wrong.own.push(`${who} ${label} -> ${a.status} ${why(a)}`);
        } else if (a.ok) wrong.allowed.push(`${who} ${label} -> ${said(a).slice(0, 200)}`);
        else if (!isRefusal(a)) wrong.unclear.push(`${who} ${label} -> ${a.status} ${why(a)}`);
      }
      add(c.server ? `${label} (server only; the grant refuses before any input is read)` : label, cells);
    }
  }
  for (const resource of AUDITOR) {
    const cells = {};
    for (const [who] of WHO) {
      const a = await db.rpc("auditor_read", { p_resource: resource, p_params: ["audit", "audit_verify", "employer_accounts"].includes(resource) ? {} : { year: YEAR } }, tokens[who]);
      cells[who] = cell(a);
      if (who === "active" ? !a.ok && !(resource === "employer_accounts" && isRefusal(a)) : !isRefusal(a)) (a.ok ? wrong.allowed : wrong.unclear).push(`${who} auditor_read ${resource} -> ${a.status} ${why(a)}`);
    }
    add(`auditor_read ${resource}`, cells);
  }

  // ---------- The functions ----------
  const run = ctx.run1;
  const defaults = [["payroll-sensitive", { requestId: randomUUID(), staffId: s2.id, kind: "SSN", ssn: "078-05-1120" }], ["payroll-calculate", { runId: run, mode: "PREVIEW" }], ["payroll-calculate", { runId: run, mode: "CALCULATE" }], ["payroll-files", { kind: "PAYMENTS_PREVIEW", runId: run }],
    ["payroll-accounting", { runId: run, action: "FILES" }], ["payroll-due", { kind: "DUE" }], ["payroll-due", { kind: "YEAR_CHECKS", year: YEAR }], ["payroll-law", { kind: "STATUS", year: YEAR }], ["payroll-law", { kind: "SIGN", year: YEAR, requestId: randomUUID() }], ["payroll-approvals", { kind: "RUN", id: run }]];
  const key = (name, b) => `${name} ${b.mode ?? b.kind ?? b.action ?? ""}`.trim();
  const bodies = new Map(defaults.map(([name, body]) => [key(name, body), { name, body }]));
  // Playing back a stored number must be about someone else, or it would be the person's own right.
  for (const p of played) if (p.name.startsWith("payroll-") && !(p.name === "payroll-sensitive" && p.body.kind === "ROTATE")) bodies.set(key(p.name, p.body), { name: p.name, body: p.name === "payroll-sensitive" ? { ...p.body, staffId: s2.id, requestId: randomUUID() } : p.body });
  for (const [label, { name, body }] of [...bodies].sort(([a], [b]) => a.localeCompare(b))) {
    const cells = {};
    for (const [who] of WHO) {
      const a = await db.fn(name, body, tokens[who]);
      cells[who] = cell(a);
      const may = who === "active" && name === "payroll-law" && ["STATUS", "SIGN"].includes(body.kind);
      if (may ? isRefusal(a) : a.ok) wrong[may ? "own" : "allowed"].push(`${who} ${label} -> ${a.status} ${why(a)}`);
      else if (!may && !isRefusal(a)) wrong.unclear.push(`${who} ${label} -> ${a.status} ${why(a)}`);
    }
    add(label, cells);
  }
  // Requests meant for the scheduler carry the server key and no Origin. No person's token may pass for it, not even a pay manager's with both steps.
  const jobs = [];
  for (const [name, body] of [["payroll-audit-anchor", {}], ["payroll-law", { kind: "FINDINGS", findings: [] }], ["payroll-sensitive", { kind: "ROTATE", what: "KEYS" }]]) {
    const cells = {};
    for (const [who, token] of [...Object.entries(tokens), ["manager", pm1.token]]) for (const headers of [{ origin: APP }, {}]) {
      const a = await db.fn(name, body, token, headers);
      cells[who] = cell(a);
      // A pay manager may look at the audit summary. Only the server key may record it as sent.
      if (a.ok && !(who === "manager" && name === "payroll-audit-anchor" && a.data?.recorded === false && a.data?.sent === false)) jobs.push(`${who}, ${headers.origin ? "with" : "without"} an Origin: ${name} -> ${a.status} ${said(a).slice(0, 200)}`);
    }
    add(`${name} (the scheduler's request)`, cells);
  }
  const elsewhere = await db.fn("payroll-due", { kind: "DUE" }, pm1.token, { origin: "https://elsewhere.example.test" });

  const file = path.join(WORK, `access-matrix-${ctx.clock}.tsv`);
  fs.writeFileSync(file, [["call", ...WHO.map(([, label]) => label)], ...rows].map((r) => r.join("\t")).join("\n") + "\n");
  console.log(`\n${["call", ...WHO.map(([, label]) => label)].join(" | ")}\n${rows.map((r) => r.join(" | ")).join("\n")}\n`);
  const names = new Set(calls.map((c) => c.name));
  const functions = new Set([...bodies.values()].map((b) => b.name)).add("payroll-audit-anchor");
  note(`${rows.length} calls to ${names.size} database functions, auditor_read and ${functions.size} edge functions were tried as ${WHO.length} people`, `The whole table is ${path.basename(file)} in the work folder`);
  same("Every payroll edge function was tried", functions.size, fs.readdirSync(path.join(WORK, "tree/supabase/functions")).filter((f) => f.startsWith("payroll-")).length);
  check("Nobody was given anything they may not have", !wrong.allowed.length, wrong.allowed.join("\n      "));
  check("Each refusal was about the person, not about what they sent", !wrong.unclear.length, wrong.unclear.join("\n      "));
  check("Everyone keeps what is theirs, and two_step_needed is true only for a pay manager with a password alone", !wrong.own.length, wrong.own.join("\n      "));
  check("No person's sign-in passes for the scheduler", !jobs.length, jobs.join("\n      "));
  check("Another website gets no answer", !elsewhere.ok, `${elsewhere.status}`);
  if (unproven.length) note(`${unproven.length} calls: the right person's own try was turned down too, so for these a refusal proves less`, unproven.join("\n      "));
}
