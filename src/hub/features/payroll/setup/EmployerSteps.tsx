import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useClinicDetails } from "@/shared/clinic-details-store";
import type { ClinicDetailsView } from "@/shared/clinic-details-store";
import { readContractors, readEmployer, readFiling, save as send } from "./api";
import { Card, Field, Form, Grid, Select, useRead, waiting } from "./fields";
import { cleanStateAccount, type StateAccount } from "../../../../../supabase/functions/_shared/payroll/filings/stateAccounts.ts";
import { longDay, millionths, percent, todayInDenver, type ChecklistInput, type Employer, type EmployerSettings } from "./model";
import { useSave } from "./use-save";

/** The legal name and address are entered once, in Clinic settings. Null until they have been read. */
export function clinicFacts({ details, builtIn }: ClinicDetailsView): ChecklistInput["clinic"] {
  if (builtIn) return null;
  const a = details.address;
  return { legalName: details.legal_name, address: { deliveryAddress: a.street, city: a.city, state: a.state, zip: a.postal_code.slice(0, 5) } };
}

export function EmployerStep() {
  const clinic = clinicFacts(useClinicDetails());
  const filing = useRead("filing", readFiling);
  const save = useSave();
  const state = waiting("Employer details", filing);
  if (state) return state;
  if (!clinic?.legalName)
    return (
      <p>
        Enter the clinic's legal name in <Link className="underline" to="/hub/clinic-settings">Clinic settings</Link>, then come back.
      </p>
    );
  const { employer, version } = filing.data!;
  return (
    <Card title="Who is the employer">
      <p className="text-sm">
        {clinic.legalName}, {clinic.address.deliveryAddress}, {clinic.address.city}, {clinic.address.state} {clinic.address.zip}.{" "}
        <Link className="underline" to="/hub/clinic-settings">Change in Clinic settings</Link>
      </p>
      <Form
        key={version}
        save={save}
        onSubmit={(get) =>
          void save.run(() =>
            send("payroll_employer_filing_save", {
              p_version: version,
              p_data: {
                legal_name: clinic.legalName,
                address: clinic.address,
                contact_name: get("contact_name"),
                contact_phone: get("contact_phone").replace(/\D/g, ""),
                contact_email: get("contact_email"),
                ssa_user_id: get("ssa_user_id") || null,
              },
            }),
          )
        }
      >
        <Grid>
          <Field name="contact_name" label="Contact person" defaultValue={employer?.contact_name} />
          <Field name="contact_phone" label="Contact phone" type="tel" inputMode="tel" defaultValue={employer?.contact_phone} help="10 digits." />
          <Field name="contact_email" label="Contact email" type="email" defaultValue={employer?.contact_email} />
          <Field name="ssa_user_id" label="Social Security online user ID (if you have it)" defaultValue={employer?.ssa_user_id ?? ""} help="Needed to send W-2s. You can add it later." />
        </Grid>
      </Form>
    </Card>
  );
}

/** The database keeps one whole set of employer settings, so each form sends the others back unchanged. */
function EmployerForm({ title, children, changes, keepDate }: {
  title: string;
  /** One added answer: it starts when the saved settings do, so neither a date nor a reason is asked. */
  keepDate?: boolean;
  changes: (get: (name: string) => string) => Partial<EmployerSettings>;
  children: (settings: EmployerSettings | null) => ReactNode;
}) {
  const employer = useRead("employer", readEmployer);
  const save = useSave();
  const state = waiting(title, employer);
  if (state) return state;
  const data: Employer = employer.data!;
  return (
    <Card title={title}>
      {data.version > 0 && data.in_force_version !== data.version && (
        <p className="text-sm text-warning">The latest saved settings start {longDay(data.settings!.effective_from)}. Check the date before saving.</p>
      )}
      <Form
        key={data.version}
        save={save}
        onSubmit={(get) =>
          void save.run(async () => {
            const { effective_from: _earlier, ...current } = data.settings ?? ({} as EmployerSettings);
            const kept = keepDate && data.version > 0;
            return send("payroll_employer_save", {
              p_version: data.version,
              p_data: {
                ...current,
                ...changes(get),
                effective_from: kept ? data.settings!.effective_from : get("effective_from") || data.today,
                reason: kept ? title : data.version ? get("reason") : "First setup",
              },
            });
          })
        }
      >
        <Grid>
          {children(data.settings)}
          {!(keepDate && data.version > 0) && <Field name="effective_from" label="Takes effect" type="date" defaultValue={data.today ?? todayInDenver()} />}
          {!keepDate && data.version > 0 && <Field name="reason" label="What changed" />}
        </Grid>
      </Form>
    </Card>
  );
}

const stateFields = [
  ["co_withholding_account", "CO_WITHHOLDING", "Colorado withholding account"],
  ["co_ui_account", "CO_UI", "Colorado unemployment account"],
  ["co_famli_account", "CO_FAMLI", "Colorado family leave account"],
] as const;

/** Saved as typed when the database can hold it, so nothing is cut off for good. Blank means not issued yet. */
function stateNumber(agency: StateAccount, typed: string) {
  if (!typed) return null;
  const clean = cleanStateAccount(agency, typed);
  if (clean.ok === false) throw new Error(clean.message);
  return /^[0-9A-Za-z-]{1,30}$/.test(typed) ? typed : clean.value;
}

interface StateAccountFieldProps {
  name: string;
  agency: StateAccount;
  label: string;
  saved: string;
}

/** The rule in words, from the same helper the files use. A number the files would change is shown before saving. */
function StateAccountField({ name, agency, label, saved }: StateAccountFieldProps) {
  const [typed, setTyped] = useState(saved);
  const blank = cleanStateAccount(agency, "");
  const rule = blank.ok === false ? blank.message : "";
  const clean = cleanStateAccount(agency, typed);
  const changed = clean.ok === true && clean.value !== typed.replace(/[\s-]/g, "") ? clean.value : "";
  const help = changed ? (
    <span role="status" className="text-warning">Colorado filings will use {changed}. Check this against your letter.</span>
  ) : saved && typed === saved && !clean.ok ? (
    <span className="text-warning">Needs a fix. {rule}</span>
  ) : (
    <>{rule} Leave blank until it is issued.</>
  );
  return <Field name={name} label={label} value={typed} onChange={(e) => setTyped(e.target.value)} help={help} />;
}

export function AccountNumbersStep() {
  return (
    <EmployerForm
      title="Account numbers"
      changes={(get) => ({
        ein: get("ein").replace(/[\s-]/g, "") || null,
        ...Object.fromEntries(stateFields.map(([name, agency]) => [name, stateNumber(agency, get(name))])),
      })}
    >
      {(s) => (
        <>
          <Field name="ein" label="Federal employer number" inputMode="numeric" defaultValue={s?.ein ?? ""} help="The 9-digit EIN from the IRS letter." />
          {stateFields.map(([name, agency, label]) => (
            <StateAccountField key={name} name={name} agency={agency} label={label} saved={s?.[name] ?? ""} />
          ))}
        </>
      )}
    </EmployerForm>
  );
}

const yesNo = { true: "Yes", false: "No" };
const flag = (value: string) => (value === "" ? null : value === "true");

function DenverFields({ settings }: { settings: EmployerSettings | null }) {
  const [on, setOn] = useState(String(settings?.denver_opt_enabled ?? ""));
  return (
    <>
      <Select name="denver_opt_enabled" label="Does anyone work inside Denver?" options={yesNo} value={on} onChange={(e) => setOn(e.target.value)} />
      {on === "true" && (
        <Select name="denver_opt_frequency" label="How often you file with Denver" options={{ MONTHLY: "Monthly", QUARTERLY: "Every quarter" }} defaultValue={settings?.denver_opt_frequency ?? ""} />
      )}
    </>
  );
}

/** Asked only where it matters: a contractor has tax held back, or the deposit dates are waiting for it. */
function Form945Step() {
  const [params] = useSearchParams();
  const contractors = useRead("contractors", readContractors);
  const employer = useRead("employer", readEmployer);
  const wanted = params.has("form945") || employer.data?.needs_setup.some((m) => m.includes("945")) || contractors.data?.some((c) => c.backup_withholding);
  if (!wanted || !employer.data) return null;
  const [year, month] = employer.data.today.split("-").map(Number);
  // Next year's deposit dates are set in the autumn.
  const years = month >= 10 ? [year, year + 1] : [year];
  const saved = employer.data.settings?.form_945_lookback ?? {};
  return (
    <EmployerForm
      title="Form 945 lookback"
      keepDate
      changes={(get) => {
        const next = { ...saved };
        for (const y of years) {
          const typed = get(`f945_${y}`).replace(/[$,\s]/g, "");
          if (!typed) continue;
          if (!/^\d+(\.\d{1,2})?$/.test(typed)) throw new Error("Enter the amount in dollars, or 0.");
          next[String(y)] = Math.round(Number(typed) * 100);
        }
        return { form_945_lookback: next };
      }}
    >
      {() =>
        years.map((y) => (
          <Field key={y} name={`f945_${y}`} label={`Total backup withholding reported on Form 945 for ${y - 2}. Enter 0 if you did not file one.`} inputMode="decimal" defaultValue={saved[String(y)] != null ? (saved[String(y)] / 100).toFixed(2) : ""} help={`Sets when ${y} deposits are due.`} />
        ))
      }
    </EmployerForm>
  );
}

export function TaxChoicesStep() {
  return (
    <>
    <EmployerForm
      title="Tax choices"
      changes={(get) => ({
        pay_periods_per_year: Number(get("pay_periods_per_year")) || null,
        federal_deposit_schedule: get("federal_deposit_schedule") || null,
        co_withholding_frequency: get("co_withholding_frequency") || null,
        famli_employer_share_paid: flag(get("famli")),
        denver_opt_enabled: flag(get("denver_opt_enabled")),
        denver_opt_frequency: get("denver_opt_enabled") === "true" ? get("denver_opt_frequency") || null : null,
      })}
    >
      {(s) => (
        <>
          <Select name="pay_periods_per_year" label="How often staff are paid" options={{ "52": "Every week", "26": "Every two weeks", "24": "Twice a month", "12": "Monthly" }} defaultValue={String(s?.pay_periods_per_year ?? "")} />
          <Select name="federal_deposit_schedule" label="Federal deposit schedule" options={{ MONTHLY: "Monthly", SEMIWEEKLY: "Within days of each payday" }} defaultValue={s?.federal_deposit_schedule ?? ""} help="The IRS sets this. A new employer is usually told in the EIN letters." />
          <Select name="co_withholding_frequency" label="How often you pay Colorado withholding" options={{ QUARTERLY: "Every quarter", MONTHLY: "Monthly", WEEKLY: "Weekly" }} defaultValue={s?.co_withholding_frequency ?? ""} help="Printed on the state's account letter." />
          <Select name="famli" label="Does the clinic pay the employer share of Colorado family leave?" options={yesNo} defaultValue={String(s?.famli_employer_share_paid ?? "")} />
          <DenverFields settings={s} />
        </>
      )}
    </EmployerForm>
      <Form945Step />
    </>
  );
}

const components = { BASE: "Base rate", SUPPORT: "Support surcharge", SOLVENCY: "Extra unemployment rate" };

export function RatesStep() {
  const employer = useRead("employer", readEmployer);
  const save = useSave();
  const state = waiting("Unemployment rates", employer);
  if (state) return state;
  const rates = employer.data!.co_sui_rates;
  return (
    <>
      <Card title="Add the state's rate notice">
        <Form
          key={rates.length}
          save={save}
          onSubmit={(get) =>
            void save.run((id) => {
              const parts = Object.fromEntries(
                (["base", "support", "solvency"] as const).flatMap((k) => {
                  const rate = millionths(get(k));
                  return rate === null ? [] : [[k, rate]];
                }),
              );
              return send("payroll_employer_rate_save", {
                p_id: id,
                p_data: { effective_from: get("effective_from"), ...(get("effective_to") ? { effective_to: get("effective_to") } : {}), source: get("source"), ...parts },
              });
            })
          }
        >
          <Grid>
            <Field name="base" label="Base rate (%)" inputMode="decimal" />
            <Field name="support" label="Support surcharge (%)" inputMode="decimal" />
            <Field name="solvency" label="Extra unemployment rate (on your rate notice) (%)" inputMode="decimal" help="Write 0 if the notice shows none." />
            <Field name="source" label="Where these came from" help="For example: rate notice dated December 1." />
            <Field name="effective_from" label="First payday covered" type="date" />
            <Field name="effective_to" label="Last payday covered (optional)" type="date" help="Blank means December 31 of that year." />
          </Grid>
        </Form>
      </Card>
      {rates.length > 0 && (
        <Card title="Saved rates">
          <ul className="divide-y text-sm">
            {rates.map((r) => (
              <li key={`${r.id}-${r.component}`} className="py-2">
                <span className="font-medium">{components[r.component]}: {percent(r.rate_per_million)}</span>
                <span className="block text-muted-foreground">
                  {longDay(r.effective_from)} to {longDay(r.effective_to)}. {r.source}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
