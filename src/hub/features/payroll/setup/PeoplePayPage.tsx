import { Button } from "@/components/ui/button";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Users } from "lucide-react";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { readBanks, readDeductions, readNextPayday, readDenverOther, readEmployer, readNumbers, readSplits, readStaffInfo, readTax, readTaxList, save as send } from "./api";
import { deductionReadiness } from "../../../../../supabase/functions/_shared/payroll/runs/readiness";
import { DeductionSection } from "./Deductions";
import { PaySplit } from "./PaySplit";
import { Field, Form, Grid, ManagerPage, Section, Select, paths, useRead, waiting } from "./fields";
import { BankSection, SsnForm, bankState } from "./NumbersForms";
import { FormsOnFile, TaxFormEntry } from "./TaxForms";
import { longDay, personMissing, todayInDenver, type DenverOther, type StaffInfo } from "./model";
import { useSave } from "./use-save";

export default function PeoplePayPage() {
  const [search] = useSearchParams();
  const person = search.get("person");
  return (
    <ManagerPage title="Payroll details for each person" description={person ? <Button asChild variant="outline"><Link to={paths.people}>Back to everyone</Link></Button> : "Open a name to fill in what is missing."}>
      {(me) => (person ? <Person key={person} staffId={person} me={me} /> : <Everyone />)}
    </ManagerPage>
  );
}

function Everyone() {
  const people = useRead("staff-info", readStaffInfo);
  const taxes = useRead("tax-list", readTaxList);
  const numbers = useRead("numbers", readNumbers(null));
  const banks = useRead("banks", readBanks(null));
  const deductions = useRead("deductions", readDeductions(null));
  const nextPayday = useRead("next-payday", readNextPayday);
  const splits = useRead("splits", readSplits(null));
  const state = waiting("People", people, taxes, numbers, banks, deductions, splits);
  if (state) return state;
  if (!people.data!.length) return <EmptyState compact icon={Users} title="No active staff yet" description="Add staff in Team setup first." />;
  return (
    <ul className="max-w-3xl divide-y rounded-xl border bg-card">
      {people.data!.map((p) => {
        const { code } = deductionReadiness({ staffId: p.staff_id, name: p.name ?? "" }, nextPayday.data ?? null, deductions.data!);
        const missing = personMissing(
          p,
          !!taxes.data!.find((t) => t.staff_id === p.staff_id)?.profile,
          numbers.data!.some((n) => n.staff_id === p.staff_id && n.field === "SSN" && !n.erased),
          code,
        );
        const waits = banks.data!.some((b) => b.staff_id === p.staff_id && b.status === "UNCONFIRMED") || deductions.data!.some((d) => d.staff_id === p.staff_id && d.status === "WAITING")
          || splits.data!.some((s) => s.staff_id === p.staff_id && s.status === "UNCONFIRMED");
        const status = waits || code === "DEDUCTIONS_PENDING" ? "Waiting for a second person" : missing.length ? "Needs setup" : "Done";
        return (
          <li key={p.staff_id}>
            <Link to={`${paths.people}?person=${p.staff_id}`} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 p-4 hover:bg-muted/50">
              <span className="min-w-0 flex-[1_1_14rem]">
                <span className="block break-words font-medium">{p.name}</span>
                {missing.length > 0 && <span className="block text-sm text-muted-foreground">Missing: {missing.join(", ")}.</span>}
              </span>
              <span className={status === "Done" ? "text-sm font-medium text-success" : "text-sm font-medium text-primary"}>{status}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

const suggestedGroups = ["VETERINARIANS", "TECHNICIANS", "FRONT_DESK", "MANAGEMENT"];
const groupName = (code: string) => code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, " ");

function InfoForm({ info, groups }: { info: StaffInfo; groups: string[] }) {
  const save = useSave();
  const a = info.address;
  return (
    <Form
      key={info.version}
      save={save}
      onSubmit={(get) =>
        void save.run(() => {
          const street = [get("street"), get("city"), get("state"), get("zip")];
          if (street.some(Boolean) && !street.every(Boolean)) throw new Error("Fill in the whole address, or leave it all blank.");
          const officer = get("owner_or_officer");
          return send("payroll_staff_info_save", {
            p_staff: info.staff_id,
            p_version: info.version,
            p_data: {
              first_name: get("first_name") || null,
              middle_name: get("middle_name") || null,
              last_name: get("last_name") || null,
              suffix: get("suffix") || null,
              owner_or_officer: officer ? officer === "true" : null,
              address: street.every(Boolean) ? { deliveryAddress: street[0], city: street[1], state: street[2].toUpperCase(), zip: street[3] } : null,
              staff_group: get("staff_group") || null,
              workers_comp_class: get("workers_comp_class") || null,
              retirement_plan_type: get("retirement_plan_type") || null,
            },
          });
        })
      }
    >
      <p className="text-sm text-muted-foreground">Write the name as it is on the Social Security card.</p>
      <Grid>
        <Field name="first_name" label="First name" defaultValue={info.first_name ?? ""} />
        <Field name="middle_name" label="Middle name (optional)" defaultValue={info.middle_name ?? ""} />
        <Field name="last_name" label="Last name" defaultValue={info.last_name ?? ""} />
        <Field name="suffix" label="Suffix (optional)" defaultValue={info.suffix ?? ""} />
        <Field name="street" label="Street address" defaultValue={a?.deliveryAddress ?? ""} />
        <Field name="city" label="City" defaultValue={a?.city ?? ""} />
        <Field name="state" label="State (2 letters)" maxLength={2} defaultValue={a?.state ?? ""} />
        <Field name="zip" label="ZIP code" inputMode="numeric" maxLength={5} defaultValue={a?.zip ?? ""} />
        <Select name="staff_group" label="Staff group" options={Object.fromEntries(groups.map((g) => [g, groupName(g)]))} defaultValue={info.staff_group ?? ""} />
        <Field name="workers_comp_class" label="Workers' compensation class" defaultValue={info.workers_comp_class ?? ""} help="The code on the insurance policy." />
        <Select name="retirement_plan_type" label="Retirement plan" placeholder="No plan" options={{ "401K": "401(k)", "403B": "403(b)", SIMPLE_IRA: "SIMPLE IRA" }} defaultValue={info.retirement_plan_type ?? ""} />
        <Select name="owner_or_officer" label="Owner or officer of the business?" options={{ false: "No", true: "Yes" }} defaultValue={String(info.owner_or_officer ?? "")} />
      </Grid>
    </Form>
  );
}

const denverSays = (a: Pick<DenverOther, "covered" | "effective_from">) =>
  a.covered == null ? "Not answered yet." : `${a.covered ? "Yes, another employer takes it" : "No other employer takes it"}, from ${longDay(a.effective_from!)}.`;

function DenverForm({ staffId }: { staffId: string }) {
  const save = useSave();
  const answers = useRead(`denver:${staffId}`, readDenverOther(staffId));
  const [picked, setPicked] = useState("");
  const state = waiting("Their Denver answer", answers);
  if (state) return state;
  const now = answers.data!.find((a) => a.staff_id === staffId);
  const covered = picked || (now?.covered == null ? "" : String(now.covered));
  return (
    <>
      <div className="text-sm">
        <p><span className="font-medium">On file:</span> {now ? denverSays(now) : "Not answered yet."}</p>
        {now?.upcoming && <p><span className="font-medium">Changing to:</span> {denverSays(now.upcoming)}</p>}
      </div>
      <Form
        save={save}
        onSubmit={(get) =>
          void save.run((id) => {
            if (!covered) throw new Error("Choose yes or no.");
            return send("payroll_denver_other_employer_save", {
              p_id: id,
              p_staff: staffId,
              p_data: { covered: covered === "true", effective_from: get("effective_from"), form_on: covered === "true" ? get("form_on") || null : null },
            });
          })
        }
      >
        <Grid>
          <Select label="Does another employer already take Denver tax from them?" options={{ true: "Yes, they gave form TD269", false: "No" }} value={covered} onChange={(e) => setPicked(e.target.value)} />
          <Field name="effective_from" label="From" type="date" defaultValue={todayInDenver()} />
          {covered === "true" && <Field name="form_on" label="Date on form TD269" type="date" defaultValue={now?.form_on ?? ""} />}
        </Grid>
      </Form>
    </>
  );
}

function Person({ staffId, me }: { staffId: string; me: string }) {
  const info = useRead("staff-info", readStaffInfo);
  const tax = useRead(`tax:${staffId}`, readTax(staffId));
  const numbers = useRead("numbers", readNumbers(null));
  const banks = useRead("banks", readBanks(null));
  const deductions = useRead("deductions", readDeductions(null));
  const nextPayday = useRead("next-payday", readNextPayday);
  const employer = useRead("employer", readEmployer);
  const splits = useRead("splits", readSplits(null));
  const state = waiting("This person's details", info, tax, numbers, banks, deductions, employer, splits);
  if (state) return state;
  const person = info.data!.find((p) => p.staff_id === staffId);
  if (!person) return <p>That person was not found. <Link className="underline" to={paths.people}>Back to everyone</Link>.</p>;
  const groups = [...new Set([...suggestedGroups, ...info.data!.flatMap((p) => (p.staff_group ? [p.staff_group] : []))])];
  const hasW4 = tax.data!.forms.some((f) => f.kind === "W4");
  const hasSsn = numbers.data!.some((n) => n.staff_id === staffId && n.field === "SSN" && !n.erased);
  const newest = banks.data!.find((b) => b.staff_id === staffId);
  const infoDone = !!(person.first_name && person.last_name && person.address && person.staff_group);
  const waits = deductions.data!.some((d) => d.staff_id === staffId && d.status === "WAITING");
  const readiness = deductionReadiness({ staffId, name: person.name ?? "This person" }, nextPayday.data ?? null, deductions.data!);
  return (
    <div className="max-w-3xl space-y-3">
      <p className="break-words font-display text-xl">{person.name}</p>
      <Section title="Name, address and job" status={infoDone ? "Done" : "Needs setup"} done={infoDone}>
        <InfoForm info={person} groups={groups} />
      </Section>
      <Section title="Tax forms" status={hasW4 ? "Done" : "Needs setup"} done={hasW4}>
        <FormsOnFile forms={tax.data!.forms} />
        <TaxFormEntry staffId={staffId} />
      </Section>
      <Section title="Social Security number" status={hasSsn ? "Done" : "Needs setup"} done={hasSsn}>
        <SsnForm staffId={staffId} numbers={numbers.data!} />
      </Section>
      <Section title="Bank account" status={newest ? (newest.status === "UNCONFIRMED" ? "Waiting for a second person" : bankState(newest)) : "Paid by check"} done={newest?.status === "IN_USE"}>
        <BankSection staffId={staffId} banks={banks.data!} own={staffId === me} setupLink />
        <PaySplit staffId={staffId} banks={banks.data!} splits={splits.data!} own={staffId === me} manager />
      </Section>
      <Section title="Regular deductions" status={waits ? "Waiting for a second person" : readiness.ready ? "Done" : "Needs setup"} done={readiness.ready}>
        <DeductionSection staffId={staffId} sets={deductions.data!} own={staffId === me} today={tax.data!.today} missing={readiness.code === "DEDUCTIONS_MISSING"} />
      </Section>
      {employer.data!.settings?.denver_opt_enabled && (
        <Section title="Denver tax">
          <DenverForm staffId={staffId} />
        </Section>
      )}
    </div>
  );
}
