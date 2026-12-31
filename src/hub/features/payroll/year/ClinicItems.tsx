import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { paths, Result } from "../setup/fields";
import { useSave } from "../setup/use-save";
import { confirmClinic } from "./api";
import type { YearView } from "./model";

function Row({ title, state, done, children }: { title: string; state: string; done: boolean; children?: ReactNode }) {
  return (
    <li className="min-w-0 space-y-2 p-4" aria-label={title}>
      <p className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="font-medium">{title}</span>
        <span className={done ? "text-sm font-medium text-success" : "text-sm font-medium text-primary"}>{state}</span>
      </p>
      {children}
    </li>
  );
}
const Go = ({ to, children }: { to: string; children: ReactNode }) => (
  <Button asChild variant="outline"><Link to={to}>{children}</Link></Button>
);

interface ClinicItemsProps {
  view: YearView;
  /** Staff names by id, for the items that are about one person. */
  names?: Map<string, string | null>;
}
export function ClinicItems({ view, names }: ClinicItemsProps) {
  const { year, clinic } = view;
  const schedule = useSave();
  const count = useSave();
  const countId = useId();
  const [employees, setEmployees] = useState("");
  const often = clinic.schedule === "SEMIWEEKLY" ? "twice a week" : "monthly";
  return (
    <ul className="divide-y rounded-xl border bg-card">
      <Row title="Colorado unemployment rate notice" done={!clinic.rates} state={clinic.rates ? "Needed" : "Entered"}>
        {clinic.rates && <Go to={`${paths.setup}?step=rates`}>Enter the {year} rates</Go>}
      </Row>
      <Row title="Exempt W-4s to renew" done={clinic.exempt.length === 0} state={clinic.exempt.length === 0 ? "None" : `${clinic.exempt.length} to renew`}>
        {clinic.exempt.map((x) => (
          <div key={x.key}>
            <p className="text-sm">{names?.get(x.key ?? "") ? x.sentence.replace(/^An employee's/, `${names.get(x.key ?? "")}'s`) : x.sentence}</p>
            <Go to={`${paths.people}?person=${x.key}`}>Collect a new W-4</Go>
          </div>
        ))}
      </Row>
      {view.tables && (
        <Row title="Federal tax deposit schedule" done={!clinic.deposit} state={clinic.deposit ? "Needed" : "Confirmed"}>
          {clinic.deposit ? (
            <>
              <p className="text-sm">{clinic.deposit.sentence}</p>
              {!clinic.confirmed && clinic.schedule && (
                <>
                  <p className="text-sm">The clinic deposits {often}. Is that still right for {year}?</p>
                  <Button type="button" disabled={schedule.pending} onClick={() => void schedule.run((id) => confirmClinic(id, { year, kind: "FEDERAL_DEPOSIT_SCHEDULE", schedule: clinic.schedule! }))}>
                    Yes, confirm
                  </Button>
                </>
              )}
              <p><Go to={`${paths.setup}?step=choices`}>Change it in payroll setup</Go></p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Deposits are {often}. Confirmed by {clinic.confirmedBy ?? "a manager"}.</p>
          )}
          <Result save={schedule} />
        </Row>
      )}
      <Row title="Family leave employee count" done={clinic.headcount !== null} state={clinic.headcount !== null ? `${clinic.headcount} employees` : clinic.headcountItem?.blocking ? "Needed" : "Due in January"}>
        {clinic.headcount === null && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              if (/^\d{1,5}$/.test(employees)) void count.run((id) => confirmClinic(id, { year, kind: "FAMLI_EMPLOYEE_COUNT", count: Number(employees) }));
            }}
          >
            <div className="min-w-0 space-y-1 text-sm">
              <label htmlFor={countId} className="block">Employees reported to Colorado family leave for {year}</label>
              <Input id={countId} className="w-32" inputMode="numeric" autoComplete="off" value={employees} onChange={(e) => setEmployees(e.target.value)} />
            </div>
            <Button type="submit" disabled={count.pending || !/^\d{1,5}$/.test(employees)}>Save count</Button>
          </form>
        )}
        {clinic.share && (
          <>
            <p className="text-sm">{clinic.share.sentence}</p>
            <Go to={`${paths.setup}?step=choices`}>Turn it on in payroll setup</Go>
          </>
        )}
        <Result save={count} />
      </Row>
    </ul>
  );
}
