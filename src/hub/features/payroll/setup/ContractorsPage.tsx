import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Briefcase } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { readBanks, readContractors, readNumbers, save as send } from "./api";
import { Card, Check, Field, Form, Grid, ManagerPage, Select, paths, useRead, waiting } from "./fields";
import { BankSection, TaxNumberForm } from "./NumbersForms";
import { contractorData, dollars, entityTypes, tinStatuses, type Contractor } from "./model";
import { useSave } from "./use-save";

export default function ContractorsPage() {
  const [search] = useSearchParams();
  const chosen = search.get("contractor");
  return (
    <ManagerPage title="Contractors" description={chosen ? <Button asChild variant="outline"><Link to={paths.contractors}>Back to all contractors</Link></Button> : "People and businesses you pay who are not staff."}>
      {(me) => <Contractors chosen={chosen} me={me} />}
    </ManagerPage>
  );
}

const ready = (c: Contractor) => !!c.tax_form && (c.outside_us ? !!c.services_outside_us_confirmed_on : c.tin_status === "OK");

function Contractors({ chosen, me }: { chosen: string | null; me: string }) {
  const list = useRead("contractors", readContractors);
  const state = waiting("Contractors", list);
  if (state) return state;
  if (chosen) {
    const found = list.data!.find((c) => c.contractor_id === chosen);
    return <One key={chosen} contractorId={chosen} saved={found} me={me} />;
  }
  return (
    <div className="max-w-3xl space-y-3">
      <Button asChild>
        <Link to={`${paths.contractors}?contractor=${crypto.randomUUID()}`}>Add a contractor</Link>
      </Button>
      {!list.data!.length ? (
        <EmptyState compact icon={Briefcase} title="No contractors yet" />
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {list.data!.map((c) => (
            <li key={c.contractor_id}>
              <Link to={`${paths.contractors}?contractor=${c.contractor_id}`} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 p-4 hover:bg-muted/50">
                <span className="min-w-0 flex-[1_1_14rem]">
                  <span className="block break-words font-medium">{c.name}</span>
                  <span className="block text-sm text-muted-foreground">
                    {c.outside_us ? "Outside the US" : "US"}
                    {c.backup_withholding && " · Tax is held back from payments"}
                    {!c.active && " · No longer working with the clinic"}
                  </span>
                </span>
                <span className={ready(c) ? "text-sm font-medium text-success" : "text-sm font-medium text-primary"}>{ready(c) ? "Done" : "Needs setup"}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function One({ contractorId, saved, me }: { contractorId: string; saved?: Contractor; me: string }) {
  const save = useSave();
  const numbers = useRead("numbers", readNumbers(null));
  const banks = useRead("banks", readBanks(null));
  const [where, setWhere] = useState(saved ? (saved.outside_us ? "YES" : "NO") : "");
  const state = waiting("Contractor", numbers, banks);
  if (state) return state;
  const hasNumber = !!saved?.tax_id || numbers.data!.some((n) => n.staff_id === contractorId && (n.field === "SSN" || n.field === "EIN") && !n.erased);
  const outside = where === "YES";
  const a = saved?.address;
  return (
    <div className="max-w-3xl space-y-3">
      <Card title={saved ? saved.name : "New contractor"}>
        {saved && <p className="text-sm text-muted-foreground">Paid this year toward Form 1099-NEC: ${dollars(saved.paid_this_year_cents ?? 0)}. Approved, not sent yet: ${dollars(saved.pending_this_year_cents ?? 0)}.</p>}
        <Form
          key={saved?.version ?? 0}
          save={save}
          onSubmit={(get) =>
            void save.run(() => send("payroll_contractor_save", { p_contractor: contractorId, p_version: saved?.version ?? 0, p_data: contractorData(get, saved?.gave_ssn || hasNumber) }))
          }
        >
          <Grid>
            <Field name="name" label="Name of the person or business" defaultValue={saved?.name} />
            <Select name="outside_us" label="Where are they?" options={{ NO: "In the United States", YES: "Outside the United States" }} value={where} onChange={(e) => setWhere(e.target.value)} />
            <Select name="entity_type" label="Kind of business" options={entityTypes} defaultValue={saved?.entity_type ?? ""} />
            {where && (
              <Select key={where} name="tax_form" label="Form on file" placeholder="None yet" options={outside ? { "W-8BEN": "W-8BEN (a person)", "W-8BEN-E": "W-8BEN-E (a business)" } : { "W-9": "W-9" }} defaultValue={saved?.tax_form ?? ""} />
            )}
            <Field name="tax_form_on" label="Date on that form" type="date" defaultValue={saved?.tax_form_on ?? ""} />
            {where === "NO" && (
              <Select name="tin_status" label="Their taxpayer number" options={tinStatuses} defaultValue={saved && saved.tin_status !== "NOT_NEEDED" ? saved.tin_status : ""} help="Without a W-9 and a good number, the law has tax held back from their pay." />
            )}
            <Field name="first_work_date" label="First day of work (optional)" type="date" defaultValue={saved?.first_work_date ?? ""} />
            {outside && <Field name="confirmed_outside" label="Date you confirmed all their work is done outside the US" type="date" defaultValue={saved?.services_outside_us_confirmed_on ?? ""} />}
            <Field name="street" label="Street address (optional)" defaultValue={a?.deliveryAddress ?? ""} />
            <Field name="city" label="City" defaultValue={a?.city ?? ""} />
            <Field name="state" label="State (2 letters)" maxLength={2} defaultValue={a?.state ?? ""} />
            <Field name="zip" label="ZIP code" inputMode="numeric" maxLength={5} defaultValue={a?.zip ?? ""} />
          </Grid>
          <Check name="new_hire_reported" label="Reported to the Colorado new hire office" defaultChecked={saved?.new_hire_reported ?? false} />
          <Check name="active" label="Still working with the clinic" defaultChecked={saved?.active ?? true} />
        </Form>
      </Card>
      {saved ? (
        <>
          {!saved.outside_us && (
            <Card title="Their tax number">
              <TaxNumberForm key={saved.tax_id?.last_four ?? "none"} contractorId={contractorId} saved={saved.tax_id} business={saved.entity_type !== "INDIVIDUAL"} />
            </Card>
          )}
          {!saved.outside_us && (
            <Card title="Their bank account">
              <BankSection staffId={contractorId} banks={banks.data!} own={contractorId === me} holder={saved.entity_type === "INDIVIDUAL" ? "CONSUMER" : "BUSINESS"} setupLink />
            </Card>
          )}
          {saved.outside_us && <p className="text-sm text-muted-foreground">Payments abroad go through your transfer service, so no bank account is kept here.</p>}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Save them first, then add their numbers.</p>
      )}
    </div>
  );
}
