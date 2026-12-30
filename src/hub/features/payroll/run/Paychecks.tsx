import { money } from "../model";
import { taxLabel, type StubContent } from "../stubs/model";
import { clinicCost, type Approval, type Calculation } from "./model";
import { Amounts } from "./shared";

interface PaychecksProps {
  run: NonNullable<Approval["run"]>;
  calc: Calculation;
  /** Stored paystubs, once locked: they itemise every tax. */
  stubs: StubContent[];
}

export function Paychecks({ run, calc, stubs }: PaychecksProps) {
  const names = new Map(run.content.rows.map((r) => [r.staff_id, r.name]));
  const contractors = run.content.request?.contractors ?? [];
  const abroad = run.content.request?.internationalTransfers ?? [];
  const taxes = (lines: { code: string; cents: number }[] | undefined, suffix: string): [string, string][] =>
    (lines ?? []).filter((l) => l.cents !== 0).map((l) => [`${taxLabel(l.code)}${suffix}`, money(l.cents)]);
  const deductions = (lines: { label: string; cents: number }[] | undefined, total: number): [string, string][] =>
    lines?.length ? lines.map((d) => [d.label, money(d.cents)]) : total ? [["Deductions", money(total)]] : [];
  return (
    <div className="space-y-3">
      {calc.warnings.length > 0 && (
        <ul aria-label="Warnings" className="space-y-1">
          {calc.warnings.map((w, i) => (
            <li key={`${w.code}-${i}`} className="rounded-lg border border-warning/50 p-3 text-sm">
              {w.message}
            </li>
          ))}
        </ul>
      )}
      <ul className="grid gap-3 md:grid-cols-2">
        {calc.people.map((p, i) => {
          const stored = stubs.filter((s) => s.staffId === p.staffId)[calc.people.slice(0, i).filter((q) => q.staffId === p.staffId).length];
          const employee = stored?.employeeTaxes ?? p.employeeTaxes;
          const employer = stored?.employerTaxes ?? p.employerTaxes;
          return (
            <li key={`${p.staffId}-${i}`} className="space-y-2 rounded-xl border p-3">
              <p className="font-medium">{names.get(p.staffId) ?? "Staff"}</p>
              <Amounts
                rows={[
                  ["Gross pay", money(p.grossCents)],
                  ...(employee ? taxes(employee, "") : [["Taxes taken out", money(p.employeeTaxCents)] as [string, string]]),
                  ...deductions(stored?.deductions ?? p.deductions, p.deductionCents),
                  ...(p.reimbursementCents ? [["Reimbursements", money(p.reimbursementCents)] as [string, string]] : []),
                  ["Take-home", money(p.netCents)],
                  ...taxes(employer, " (clinic pays)"),
                ]}
              />
              {p.warnings.map((w) => (
                <p key={w} className="text-sm text-muted-foreground">
                  {w}
                </p>
              ))}
            </li>
          );
        })}
        {contractors.map((c) => (
          <li key={c.contractorId} className="rounded-xl border p-3">
            <Amounts rows={[[c.displayName, money(c.netCents)]]} />
          </li>
        ))}
        {abroad.map((c) => (
          <li key={c.payeeName} className="rounded-xl border p-3">
            <Amounts rows={[[c.payeeName, `${(c.amountMinorUnits / 100).toFixed(2)} ${c.currency}`]]} />
          </li>
        ))}
      </ul>
      {calc.people.length > 0 && (
        <div className="rounded-xl border bg-muted/40 p-3">
          <Amounts
            rows={[
              ["Take-home", money(calc.totals.netCents)],
              ["Employee taxes", money(calc.totals.employeeTaxCents)],
              ...(calc.totals.deductionCents ? [["Deductions held", money(calc.totals.deductionCents)] as [string, string]] : []),
              ["Clinic's own taxes", money(calc.totals.employerTaxCents)],
              ["Total cost to the clinic", money(clinicCost(calc.totals))],
            ]}
          />
        </div>
      )}
    </div>
  );
}
