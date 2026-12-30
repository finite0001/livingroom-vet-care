import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useClinicDetails } from "@/shared/clinic-details-store";
import { YearCheckRow } from "../year/Entry";
import { readBanks, readDeductions, readNextPayday, readEmployer, readFiling, readMapping, readNumbers, readPaymentSetup, readStaffInfo, readSafety, readSplits, readTaxList } from "./api";
import { AccountNumbersStep, EmployerStep, RatesStep, TaxChoicesStep, clinicFacts } from "./EmployerSteps";
import { ManagerPage, SetupNext, paths, useRead, waiting } from "./fields";
import { AccountsStep, AdminDecisions, AgencyStep, RegistrationsStep, SafetyStep } from "./PaymentSteps";
import { checklist, peopleNotReady, stateLabel, type ChecklistRow } from "./model";

const steps: Record<string, { title: string; Step: () => JSX.Element }> = {
  employer: { title: "Employer name and filing contact", Step: EmployerStep },
  accounts: { title: "Federal and state account numbers", Step: AccountNumbersStep },
  choices: { title: "Tax choices", Step: TaxChoicesStep },
  rates: { title: "Unemployment rates", Step: RatesStep },
  agencies: { title: "Paying the tax offices", Step: AgencyStep },
  safety: { title: "Payment safety", Step: SafetyStep },
  books: { title: "Accounting accounts", Step: AccountsStep },
  registrations: { title: "Registrations", Step: RegistrationsStep },
};

/** Steps with one form: saving it is the way on. The others have several things to do and a Next button. */
const oneForm = ["employer", "accounts", "choices", "rates", "books"];

export default function SetupPage() {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const key = search.get("step") ?? "";
  const step = steps[key];
  const order = Object.keys(steps);
  const after = order[order.indexOf(key) + 1];
  const nextPath = after ? `${paths.setup}?step=${after}` : paths.people;
  return (
    <ManagerPage admin={<AdminDecisions />} title={step?.title ?? "Payroll setup"} description={step ? undefined : "Finish these before the first pay run."}>
      {() =>
        step ? (
          <div className="space-y-4">
            <SetupNext.Provider value={oneForm.includes(key) ? () => navigate(nextPath) : null}>
              <step.Step key={key} />
            </SetupNext.Provider>
            <div className="flex flex-wrap gap-2 border-t pt-4">
              <Button asChild variant="outline">
                <Link to={paths.setup}>Back</Link>
              </Button>
              {!oneForm.includes(key) && (
                <Button asChild>
                  <Link to={nextPath}>Next</Link>
                </Button>
              )}
            </div>
          </div>
        ) : (
          <Checklist />
        )
      }
    </ManagerPage>
  );
}

function Checklist() {
  const clinic = useClinicDetails();
  const filing = useRead("filing", readFiling);
  const employer = useRead("employer", readEmployer);
  const payment = useRead("payment", readPaymentSetup);
  const safety = useRead("safety", readSafety);
  const mapping = useRead("mapping", readMapping);
  const people = useRead("tax-list", readTaxList);
  const info = useRead("staff-info", readStaffInfo);
  const numbers = useRead("numbers", readNumbers(null));
  const banks = useRead("banks", readBanks(null));
  const deductions = useRead("deductions", readDeductions(null));
  const nextPayday = useRead("next-payday", readNextPayday);
  const splits = useRead("splits", readSplits(null));
  const state = waiting("Payroll setup", filing, employer, payment, safety, mapping, people, info, numbers, banks, deductions, splits);
  if (state) return state;
  const rows = checklist({
    clinic: clinicFacts(clinic),
    filing: filing.data!, employer: employer.data!, payment: payment.data!, safety: safety.data!,
    mappingVersion: mapping.data!.version,
    peopleNotReady: peopleNotReady(info.data!, people.data!, numbers.data!, deductions.data!, nextPayday.data ?? null),
    waiting: banks.data!.filter((b) => b.status === "UNCONFIRMED").length + deductions.data!.filter((d) => d.status === "WAITING").length + splits.data!.filter((s) => s.status === "UNCONFIRMED").length,
  });
  const link = (row: ChecklistRow) => (row.step === "people" ? paths.people : `${paths.setup}?step=${row.step}`);
  return (
    <ul className="max-w-3xl divide-y rounded-xl border bg-card">
      {rows.map((row) => (
        <li key={row.step}>
          <Link to={link(row)} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 p-4 hover:bg-muted/50">
            <span className="min-w-0 flex-[1_1_14rem]">
              <span className="block font-medium">{row.title}</span>
              <span className="block text-sm text-muted-foreground">
                {row.detail}
                {row.state === "WAITING" && " Another pay manager approves it, not the one who entered it and not the person paid."}
              </span>
            </span>
            <span className={row.state === "DONE" ? "text-sm font-medium text-success" : "text-sm font-medium text-primary"}>{stateLabel[row.state]}</span>
          </Link>
        </li>
      ))}
      <YearCheckRow />
    </ul>
  );
}
