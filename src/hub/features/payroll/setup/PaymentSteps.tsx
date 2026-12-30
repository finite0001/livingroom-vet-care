import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { setupChecklist, type SetupVariant } from "../../../../../supabase/functions/_shared/payroll/schedule/setupChecklist";
import type { Agency } from "../../../../../supabase/functions/_shared/payroll/contract";
import { readEmployer, readMapping, readPaymentSetup, readRegistrations, readSafety, save as send } from "./api";
import { Card, Check, Field, Form, Grid, Result, Section, Select, useRead, waiting } from "./fields";
import { Approvers } from "./SecondPeople";
import {
  accountRows, achConfig, agencyNames, longDay, mappingFrom, neededAgencies, siteConfig, todayInDenver, whole,
  type AccountRow, type PaymentSetup, type Registration,
} from "./model";
import { useSave } from "./use-save";
import { money } from "../model";

const methods = { AGENCY_SITE: "Pay on the agency's website", CHECK: "By mailed check", ACH: "Direct payment from the bank (needs your accountant)" };
type Parts = Record<string, { value?: unknown; source?: string; confirmedOn?: string | null } | undefined>;

/** A saved change that payments do not use until a second person approves it. */
function Decision({ subject, version, canDecide, savedBy, inUse, managers = true }: { subject: string; version: number; canDecide: boolean; savedBy?: string | null; inUse: string; managers?: boolean }) {
  const save = useSave();
  const decide = (decision: "APPROVED" | "REJECTED", done: string) =>
    void save.run(() => send("payroll_payment_setup_decide", { p_subject: subject, p_version: version, p_decision: decision, p_note: "" }), done);
  return (
    <div className="space-y-2 rounded-lg border border-primary/40 p-3 text-sm">
      <p className="font-medium">Waiting for a second person. Saved by {savedBy ?? "a pay manager"}.</p>
      <p>{inUse}</p>
      {canDecide ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={save.pending} onClick={() => decide("APPROVED", "Approved.")}>Approve</Button>
          <Button type="button" variant="outline" disabled={save.pending} onClick={() => decide("REJECTED", "Rejected.")}>Reject</Button>
        </div>
      ) : (
        <>
          {managers && <Approvers savedBy={savedBy} />}
          <Button type="button" variant="outline" disabled={save.pending} onClick={() => decide("REJECTED", "Taken back.")}>Take it back</Button>
        </>
      )}
      <Result save={save} />
    </div>
  );
}

type SavedAgency = PaymentSetup["agencies"][number];
const usingNow = (saved: SavedAgency) =>
  saved.in_use ? `Until it is approved, payments use version ${saved.in_use.version}: ${methods[saved.in_use.method as keyof typeof methods] ?? saved.in_use.method}.` : "Nothing is in use until it is approved.";

/** What the waiting change says, for the person deciding. */
function AgencyFacts({ saved }: { saved: SavedAgency }) {
  const from = ((saved.method === "ACH" ? saved.ach : saved.site) ?? {}) as Parts;
  return (
    <ul className="break-all text-sm">
      <li>How: {methods[saved.method]}</li>
      {Object.entries(from).filter(([, v]) => v && typeof v === "object" && "value" in v).map(([key, v]) => (
        <li key={key}>{key.replace(/([A-Z])/g, " $1").toLowerCase()}: {typeof v!.value === "string" ? v!.value : JSON.stringify(v!.value)}</li>
      ))}
    </ul>
  );
}

const agencyStatus = (saved?: SavedAgency) =>
  !saved ? "Needs setup" : saved.status === "WAITING" ? "Waiting for a second person" : saved.status === "REJECTED" && !saved.in_use ? "Rejected" : "In use";

function AgencyCard({ agency, saved }: { agency: Agency; saved?: SavedAgency }) {
  const [method, setMethod] = useState<string>(saved?.method ?? "AGENCY_SITE");
  const save = useSave();
  const site = (saved?.site ?? {}) as Parts;
  const ach = (saved?.ach ?? {}) as Parts;
  const was = (from: Parts, key: string) => {
    const value = from[key]?.value;
    return value == null ? "" : typeof value === "string" ? value : JSON.stringify(value);
  };
  const steps = site.steps?.value;
  return (
    <Section title={agencyNames[agency]} status={agencyStatus(saved)} done={agencyStatus(saved) === "In use"}>
        {saved?.status === "WAITING" && (
          <>
            <AgencyFacts saved={saved} />
            <Decision subject={agency} version={saved.version} canDecide={!!saved.can_decide} savedBy={saved.saved_by} inUse={usingNow(saved)} />
          </>
        )}
        {saved?.status === "REJECTED" && <p className="text-sm">The last change was rejected.{saved.in_use ? ` Version ${saved.in_use.version} is still in use.` : ""}</p>}
        <Form
          save={save}
          onSubmit={(get) =>
            void save.run(() =>
              send("payroll_agency_setup_save", {
                p_agency: agency,
                p_version: saved?.version ?? 0,
                p_data: {
                  method,
                  ach: method === "ACH" ? achConfig(agency, get) : (saved?.ach ?? null),
                  site: method === "AGENCY_SITE" ? siteConfig(agency, get, (saved?.site as { extraFieldsToRecord?: unknown } | null)?.extraFieldsToRecord) : (saved?.site ?? null),
                },
              }),
            )
          }
        >
          <Select name="method" label="How you pay this office" placeholder={null} options={{ AGENCY_SITE: methods.AGENCY_SITE, CHECK: methods.CHECK }} value={method === "ACH" ? "AGENCY_SITE" : method} onChange={(e) => setMethod(e.target.value)} />
          <Check
            label="Set up direct payment from the bank (optional)"
            checked={method === "ACH"}
            onChange={(e) => setMethod(e.target.checked ? "ACH" : "AGENCY_SITE")}
          />
          {method === "AGENCY_SITE" && (
            <Grid>
              <Field name="siteName" label="Website name" defaultValue={was(site, "siteName")} />
              <Field name="siteUrl" label="Website address" type="url" defaultValue={was(site, "siteUrl")} help="Starts with https://" />
              <Field name="taxTypeLabel" label="Tax type, as the website words it" defaultValue={was(site, "taxTypeLabel")} />
              <Select name="periodLabelStyle" label="How the website names the period" options={{ QUARTER: "Quarter", MONTH: "Month", YEAR: "Year", PERIOD_END_DATE: "Period end date" }} defaultValue={was(site, "periodLabelStyle")} />
              <label className="space-y-1 text-sm md:col-span-2">
                <span className="font-medium">Payment steps, one per line</span>
                <Textarea name="steps" rows={4} defaultValue={Array.isArray(steps) ? steps.join("\n") : ""} />
              </label>
              <Field name="source" label="Where you got these" defaultValue={site.siteName?.source ?? ""} />
              <Field name="confirmedOn" label="Date you checked them" type="date" defaultValue={site.siteName?.confirmedOn ?? todayInDenver()} />
            </Grid>
          )}
          {method === "ACH" && (
            <Grid>
              <Field name="routingNumber" label="Tax office routing number" inputMode="numeric" defaultValue={was(ach, "routingNumber")} />
              <Field name="accountNumber" label="Tax office account number" inputMode="numeric" defaultValue={was(ach, "accountNumber")} />
              <Select name="accountType" label="Account type" options={{ CHECKING: "Checking", SAVINGS: "Savings" }} defaultValue={was(ach, "accountType")} />
              <Field name="receivingName" label="Receiving name" maxLength={22} defaultValue={was(ach, "receivingName")} />
              <Field name="companyEntryDescription" label="Entry description" maxLength={10} defaultValue={was(ach, "companyEntryDescription")} />
              <Field name="taxTypeCode" label="Tax type code" defaultValue={was(ach, "taxTypeCode")} />
              <Field name="identificationKey" label="Which number identifies you" defaultValue={was(ach, "identificationKey")} />
              <label className="space-y-1 text-sm md:col-span-2">
                <span className="font-medium">Tax payment details line</span>
                <span className="block text-muted-foreground">Ask your accountant for this text and paste it here; the bank sends it with the payment.</span>
                <Textarea name="txpLayout" rows={4} spellCheck={false} defaultValue={was(ach, "txpLayout")} />
              </label>
              <Field name="achSource" label="Where you got these" defaultValue={ach.routingNumber?.source ?? ""} />
              <Field name="achConfirmedOn" label="Date you checked them" type="date" defaultValue={ach.routingNumber?.confirmedOn ?? todayInDenver()} />
            </Grid>
          )}
        </Form>
    </Section>
  );
}

export function AgencyStep() {
  const payment = useRead("payment", readPaymentSetup);
  const employer = useRead("employer", readEmployer);
  const state = waiting("Tax office payment setup", payment, employer);
  if (state) return state;
  const agencies: Agency[] = [...neededAgencies(!!employer.data!.settings?.denver_opt_enabled), "IRS_945"];
  return (
    <div className="max-w-3xl space-y-3">
      <p className="text-sm text-muted-foreground">Open each office and say how you pay it. The Form 945 one is only needed if tax is ever held back from a contractor.</p>
      {agencies.map((agency) => {
        const saved = payment.data!.agencies.find((g) => g.agency === agency);
        return <AgencyCard key={`${agency}-${saved?.version ?? 0}`} agency={agency} saved={saved} />;
      })}
    </div>
  );
}

const bankFields: [string, string, string?][] = [
  ["immediateDestination", "Bank's number for the file (9 digits)"], ["immediateDestinationName", "Bank's name"],
  ["immediateOrigin", "Your sender number", "9 or 10 characters."], ["immediateOriginName", "Your sender name"],
  ["companyName", "Company name in the file"], ["companyId", "Company ID from the bank"], ["odfiRouting", "Your bank's routing number"],
  ["contractorEntryDescription", "Words for contractor payments", "10 characters or fewer."],
  ["companyDiscretionaryData", "Extra company text (optional)"], ["referenceCode", "Reference code (optional)"],
];

type PaymentValues = Pick<PaymentSetup, "limits" | "originator" | "bank_lead_days" | "transfer_service" | "handout_hold_minutes">;
const paymentWords = (v: PaymentValues) =>
  [
    v.limits
      ? `Flag payments ${v.limits.maxOverAverageBasisPoints / 100}% above usual, after ${v.limits.minHistoryCount} past payments; tax office details checked on or after ${v.limits.agencyConfirmedOnOrAfter}.`
      : "No payment limits.",
    v.bank_lead_days == null ? "Bank notice not set." : `The bank needs ${v.bank_lead_days} business days.`,
    v.transfer_service ? `Payments abroad go through ${v.transfer_service}.` : "No service for payments abroad.",
    v.handout_hold_minutes == null
      ? "Replacing a downloaded payment file always asks whether it was uploaded."
      : `Replacing a payment file asks whether it was uploaded for ${v.handout_hold_minutes} minutes after a download.`,
  ].join(" ");
const paymentNow = (setup: PaymentSetup) => (setup.in_use ? `In use now (version ${setup.in_use.version}): ${paymentWords(setup.in_use)}` : "Nothing is in use until it is approved.");

function PaymentFacts({ setup }: { setup: PaymentSetup }) {
  const o = setup.originator ?? {};
  return (
    <div className="space-y-1 break-words text-sm">
      <p><span className="font-medium">Waiting change:</span> {paymentWords(setup)}</p>
      {bankFields.some(([key]) => o[key]) && (
        <ul className="text-muted-foreground">
          {bankFields.filter(([key]) => o[key]).map(([key, label]) => <li key={key}>{label}: {String(o[key])}</li>)}
        </ul>
      )}
    </div>
  );
}

/** The limit is how far ABOVE usual: 50 flags anything over one and a half times the usual amount. */
function OverLimit({ saved }: { saved: number | null }) {
  const [over, setOver] = useState(saved === null ? "" : String(saved));
  const percent = /^\d{1,4}$/.test(over.trim()) ? Number(over.trim()) : null;
  return (
    <Field name="over" label="Flag a payment this many percent above the person's usual" inputMode="numeric" value={over} onChange={(e) => setOver(e.target.value)}
      help={`Example: at ${percent ?? 50} percent, someone usually paid $1,000.00 is flagged above ${money(100000 + 1000 * (percent ?? 50))}.`} />
  );
}

/** For an administrator who is not a pay manager but is the only second person: what waits for them, and nothing else. */
export function AdminDecisions() {
  const payment = useRead("payment", readPaymentSetup);
  const state = waiting("What is waiting for you", payment);
  if (state) return state;
  const p = payment.data!;
  const agencies = p.agencies.filter((a) => a.status === "WAITING" && a.can_decide);
  if (p.status !== "WAITING" && !agencies.length) return <p>Only a pay manager can set this up. Nothing is waiting for you.</p>;
  return (
    <div className="max-w-3xl space-y-3">
      {p.status === "WAITING" && (
        <Card title="Payment limits">
          <PaymentFacts setup={p} />
          <Decision subject="PAYMENT_SETUP" version={p.version} canDecide={!!p.can_decide} savedBy={p.saved_by} inUse={paymentNow(p)} managers={false} />
        </Card>
      )}
      {agencies.map((a) => (
        <Card key={a.agency} title={agencyNames[a.agency as Agency] ?? a.agency}>
          <AgencyFacts saved={a} />
          <Decision subject={a.agency} version={a.version} canDecide savedBy={a.saved_by} inUse={usingNow(a)} managers={false} />
        </Card>
      ))}
    </div>
  );
}

function PaymentForm({ setup }: { setup: PaymentSetup }) {
  const save = useSave();
  const o = (setup.originator ?? null) as Record<string, string | boolean> | null;
  return (
    <Card title="Payment limits">
      {setup.status === "WAITING" && (
        <>
          <PaymentFacts setup={setup} />
          <Decision subject="PAYMENT_SETUP" version={setup.version} canDecide={!!setup.can_decide} savedBy={setup.saved_by} inUse={paymentNow(setup)} />
        </>
      )}
      {setup.status === "IN_USE" && <p className="text-sm font-medium text-success">Version {setup.version} is in use.</p>}
      {setup.status === "REJECTED" && <p className="text-sm">The last change was rejected.{setup.in_use ? ` Version ${setup.in_use.version} is still in use.` : ""}</p>}
      <Form
        save={save}
        onSubmit={(get) =>
          void save.run(() => {
            const over = whole(get("over"));
            const history = whole(get("history"));
            const since = get("since") || null;
            if ([over, history, since].some((v) => v === null) && [over, history, since].some((v) => v !== null)) throw new Error("Fill in all three limits, or none.");
            if (over !== null && (over < 1 || over > 10000)) throw new Error("The percent above usual is 1 to 10,000.");
            const bank = Object.fromEntries(bankFields.map(([key]) => [key, get(key)]));
            const hold = whole(get("handout"));
            if (hold !== null && hold > 10080) throw new Error("The minutes are 0 to 10080 (one week).");
            const usesBank = bankFields.some(([key]) => bank[key]);
            const lead = whole(get("lead"));
            if (lead !== null && lead > 10) throw new Error("The bank's notice is 0 to 10 business days.");
            return send("payroll_payment_setup_save", {
              p_version: setup.version,
              p_data: {
                limits: over === null ? null : { maxOverAverageBasisPoints: over * 100, minHistoryCount: history, agencyConfirmedOnOrAfter: since },
                originator: usesBank ? { ...bank, balanced: get("balanced") === "on", lineEnding: get("lineEnding") || "CRLF" } : null,
                reason: setup.version ? get("reason") : "First setup",
                bank_lead_days: lead,
                transfer_service: get("transfer") || null,
                handout_hold_minutes: hold,
              },
            });
          })
        }
      >
        <Grid>
          <OverLimit saved={setup.limits ? setup.limits.maxOverAverageBasisPoints / 100 : null} />
          <Field name="history" label="Past payments needed before comparing" inputMode="numeric" defaultValue={setup.limits?.minHistoryCount ?? ""} />
          <Field name="since" label="Tax office details must be checked on or after" type="date" defaultValue={setup.limits?.agencyConfirmedOnOrAfter ?? ""} />
          <Field name="lead" label="Business days the bank needs before payday" inputMode="numeric" defaultValue={setup.bank_lead_days ?? ""} help="0 to 10. Your bank says." />
          <Field name="transfer" label="Service used to pay people outside the US" maxLength={100} defaultValue={setup.transfer_service ?? ""} help="Its name only. Leave blank if you pay nobody abroad." />
          <Field name="handout" label="Minutes after a download that we ask if the file was uploaded" inputMode="numeric" defaultValue={setup.handout_hold_minutes ?? ""} help="Asked before a payment file is made again or cancelled. Leave blank to always ask (safest). 10080 is one week." />
          {setup.version > 0 && <Field name="reason" label="What changed" />}
        </Grid>
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">Direct deposit file settings (your bank gives these)</summary>
          <Grid>
            {bankFields.map(([key, label, help]) => (
              <Field key={key} name={key} label={label} help={help} defaultValue={String(o?.[key] ?? "")} />
            ))}
            <Select name="lineEnding" label="Line ending" placeholder={null} options={{ CRLF: "Windows (CRLF)", LF: "Unix (LF)" }} defaultValue={String(o?.lineEnding ?? "CRLF")} />
            <Check name="balanced" label="The bank wants a balanced file" defaultChecked={o?.balanced === true} />
          </Grid>
        </details>
      </Form>
    </Card>
  );
}

/** A safety change does nothing until someone other than its author approves it. */
function SafetyDecision({ pending, change }: { pending: { version?: number; saved_by?: string | null; can_decide?: boolean }; change: string }) {
  const save = useSave();
  const decide = (decision: "APPROVED" | "REJECTED", done: string) =>
    void save.run(() => send("payroll_safety_decide", { p_version: pending.version, p_decision: decision }), done);
  return (
    <div className="space-y-2 rounded-lg border border-primary/40 p-3 text-sm">
      <p className="font-medium">Waiting for a second person. Saved by {pending.saved_by ?? "a pay manager"}.</p>
      <p>Asked for: {change}</p>
      {pending.can_decide ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={save.pending} onClick={() => decide("APPROVED", "Approved.")}>Approve</Button>
          <Button type="button" variant="outline" disabled={save.pending} onClick={() => decide("REJECTED", "Rejected.")}>Reject</Button>
        </div>
      ) : (
        <>
          <Approvers savedBy={pending.saved_by} />
          <Button type="button" variant="outline" disabled={save.pending} onClick={() => decide("REJECTED", "Taken back.")}>Take it back</Button>
        </>
      )}
      <Result save={save} />
    </div>
  );
}

export function SafetyStep() {
  const safety = useRead("safety", readSafety);
  const payment = useRead("payment", readPaymentSetup);
  const save = useSave();
  const state = waiting("Payment safety settings", safety, payment);
  if (state) return state;
  const s = safety.data!;
  const waits = s.pending;
  const days = (n: number | null) => (n == null ? "not set" : `${n} days`);
  const values = (v: { bank_hold_days?: number | null; sensitive_retention_days?: number | null }) =>
    `changed bank accounts wait ${days(v.bank_hold_days)}; numbers are kept ${days(v.sensitive_retention_days)} after someone leaves.`;
  return (
    <>
      <Card title="Bank accounts and stored numbers">
        <p className="text-sm">In force now: {values(s)}</p>
        {waits && <SafetyDecision pending={waits} change={values(waits)} />}
        <Form
          key={s.version}
          save={save}
          button="Send to a second person"
          onSubmit={(get) =>
            void save.run(
              () => send("payroll_safety_save", { p_version: s.version, p_data: { bank_hold_days: whole(get("hold")), sensitive_retention_days: whole(get("keep")) } }),
              "Saved. A second person has to approve it before it counts.",
            )
          }
        >
          <Grid>
            <Field name="hold" label="Days a new or changed bank account waits" inputMode="numeric" defaultValue={(waits ?? s).bank_hold_days ?? ""} help="1 to 60. This gives time to catch a fake change." />
            <Field name="keep" label="Days to keep numbers after someone leaves" inputMode="numeric" defaultValue={(waits ?? s).sensitive_retention_days ?? ""} help="Ask your accountant." />
          </Grid>
        </Form>
      </Card>
      <PaymentForm key={payment.data!.version} setup={payment.data!} />
    </>
  );
}

function AccountsForm({ saved, version }: { saved: Parameters<typeof accountRows>[0]; version: number }) {
  const [rows, setRows] = useState<AccountRow[]>(() => accountRows(saved));
  const save = useSave();
  const set = (index: number, name: string) => setRows((all) => all.map((r, i) => (i === index ? { ...r, name } : r)));
  return (
    <Card title="Account names, as your books spell them">
      <p className="text-sm text-muted-foreground">Suggested names are shown under each box. Nothing is saved until you press Save. Ask your accountant.</p>
      <Button type="button" variant="outline" onClick={() => setRows((all) => all.map((r) => ({ ...r, name: r.name || r.suggested })))}>
        Fill empty boxes with the suggested names
      </Button>
      <Form save={save} onSubmit={() => void save.run(() => send("payroll_accounting_mapping_save", { p_version: version, p_accounts: mappingFrom(rows, saved) }))}>
        <Grid>
          {rows.map((row, i) => (
            <Field key={row.roles[0]} label={row.suggested} value={row.name} onChange={(e) => set(i, e.target.value)} help={row.note || undefined} />
          ))}
        </Grid>
      </Form>
    </Card>
  );
}
export function AccountsStep() {
  const mapping = useRead("mapping", readMapping);
  const state = waiting("Accounting accounts", mapping);
  if (state) return state;
  return <AccountsForm key={mapping.data!.version} saved={mapping.data!.accounts} version={mapping.data!.version} />;
}

function RegistrationDone({ item, done }: { item: string; done?: Registration }) {
  const save = useSave();
  const record = (day: string | null, note: string) => void save.run((id) => send("payroll_setup_registration_save", { p_id: id, p_item: item, p_done_on: day, p_note: note }));
  if (done)
    return (
      <div className="space-y-2">
        <p className="font-medium text-success">
          Done {longDay(done.done_on)}{done.recorded_by && `, recorded by ${done.recorded_by}`}.{done.note && ` ${done.note}`}
        </p>
        <Button type="button" variant="ghost" disabled={save.pending} onClick={() => record(null, "")}>Not done after all</Button>
        <Result save={save} />
      </div>
    );
  return (
    <details>
      <summary className="flex min-h-11 cursor-pointer items-center font-medium">Mark as done</summary>
      <Form
        save={save}
        button="Record as done"
        onSubmit={(get) => {
          record(get("done_on") || todayInDenver(), get("note"));
        }}
      >
        <Grid>
          <Field name="done_on" label="Day it was finished" type="date" defaultValue={todayInDenver()} />
          <Field name="note" label="Note (optional)" maxLength={300} help="No account numbers, codes or PINs." />
        </Grid>
      </Form>
    </details>
  );
}

export function RegistrationsStep() {
  const [variant, setVariant] = useState<SetupVariant>("NEW_EMPLOYER");
  const recorded = useRead("registrations", readRegistrations);
  const list = setupChecklist(variant);
  const state = waiting("Registrations", recorded);
  if (state) return state;
  return (
    <div className="max-w-3xl space-y-3">
      <Select
        label="Which fits the clinic?"
        placeholder={null}
        options={{ NEW_EMPLOYER: "A new employer", EXISTING_EMPLOYER_NEW_LOCATION: "Already an employer, adding a location" }}
        value={variant}
        onChange={(e) => setVariant(e.target.value as SetupVariant)}
      />
      <p className="text-sm text-muted-foreground">Longest waits first. Checked against official sources on {list.asOf}.</p>
      <ol className="space-y-3">
        {list.items.map((item) => (
          <li key={item.id} className="min-w-0 space-y-1 break-words rounded-xl border bg-card p-4 text-sm">
            <h2 className="font-display text-base">{item.title}</h2>
            <p className="font-medium text-primary">{item.allow}{item.hasMailedCodeOrWait ? " Involves mail or a wait." : ""}</p>
            <p>{item.why}</p>
            <p className="text-muted-foreground">
              Where: {item.where.startsWith("https://") && !item.where.includes(" ") ? <a className="underline" href={item.where} target="_blank" rel="noreferrer">{item.where}</a> : item.where}
            </p>
            {item.notConfirmed && <p className="text-muted-foreground">Not confirmed: {item.notConfirmed}</p>}
            <RegistrationDone item={item.id} done={recorded.data!.find((r) => r.item === item.id)} />
          </li>
        ))}
      </ol>
    </div>
  );
}
