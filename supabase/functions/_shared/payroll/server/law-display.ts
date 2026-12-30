// The value the system uses for each entry of lawwatch/register.ts, in a few
// plain words, for a person comparing it with the official page. Read from the
// same tables payroll uses, never typed here. An entry not listed is a form, a
// rule or a whole table with no single value: the person reads the source.

import { famliRulesFor, form940RulesFor, form941RulesFor, form945RulesFor, necRulesFor, w2RulesFor } from "../filings/tables.ts";
import { yearsWithAllTables } from "../lawwatch/tables.ts";
import { runRulesFor } from "../runs/rules.ts";
import { depositRulesFor } from "../schedule/rules.ts";
import { exemptW4RenewBy } from "../tax/exempt-w4.ts";
import { coloradoTablesFor, denverTablesFor, federalTablesFor } from "../tax/tables/index.ts";

export const SEE_SOURCE = "See source";

const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 === 0 ? 0 : 2 })}`;
const percent = (basisPoints: number) => `${basisPoints / 100}%`;

/** `day` is the last day of the year, like the tables version people sign. */
export const VALUES: Record<string, (year: number, day: string) => string> = {
  "fed.ss-wage-base": (_, d) => `${dollars(federalTablesFor(d).socialSecurity.wageBaseCents)} a year`,
  "fed.fica-rates": (_, d) => {
    const { socialSecurity: ss, medicare: m } = federalTablesFor(d);
    return `Social Security ${percent(ss.rateBasisPoints)}, Medicare ${percent(m.rateBasisPoints)}, and ${percent(m.additionalRateBasisPoints)} more over ${dollars(m.additionalThresholdCents)}`;
  },
  "fed.deposit-lookback": (y) => `Semiweekly over ${dollars(depositRulesFor(y).federal.lookbackSemiweeklyOverCents)}`,
  "fed.exempt-w4": (_, d) => `Renew by ${exemptW4RenewBy(Number(d.slice(0, 4)))}`,
  "fed.supplemental-rates": (_, d) => {
    const s = federalTablesFor(d).supplemental;
    return `${percent(s.flatRateBasisPoints)}, or ${percent(s.overThresholdRateBasisPoints)} over ${dollars(s.yearlyThresholdCents)} a year`;
  },
  "fed.futa": (_, d) => {
    const f = federalTablesFor(d).futa;
    return `${percent(f.grossRateBasisPoints)} less a ${percent(f.stateCreditBasisPoints)} credit, on the first ${dollars(f.wageBaseCents)}`;
  },
  "fed.futa-credit-reduction": (y) => {
    const rate = form940RulesFor(y).creditReductionBasisPoints;
    return rate === null ? "Colorado: not published yet" : `Colorado: ${percent(rate)}`;
  },
  "fed.form-941": (y) => form941RulesFor(y).layoutRevision,
  "fed.form-940": (y) => form940RulesFor(y).layoutRevision,
  "fed.form-945": (y) => form945RulesFor(y).layoutRevision,
  "fed.form-945-lookback": (y) => {
    const f = depositRulesFor(y).form945;
    return `Semiweekly over ${dollars(f.lookbackSemiweeklyOverCents)} on the ${f.lookbackYear} Form 945`;
  },
  "fed.w2-instructions": (y) => `Overtime is box 12 code ${w2RulesFor(y).qualifiedOvertimeCode}`,
  "fed.qualified-overtime": (y) => `Reported in box 12, code ${w2RulesFor(y).qualifiedOvertimeCode}`,
  "fed.1099-nec-threshold": (y) => `${dollars(necRulesFor(y).reportAtLeastCents)} or more in the year`,
  "fed.backup-withholding": (_, d) => percent(runRulesFor(d).contractors.backupWithholdingRateBasisPoints),
  "fed.nra-withholding": (_, d) => percent(runRulesFor(d).foreignContractors.usSourceWithholdingBasisPoints),
  "co.withholding-worksheet": (_, d) => {
    const { rows, allowanceByStatusCents: a } = coloradoTablesFor(d).withholding;
    return `${rows.length} brackets, ${percent(rows[0].rateBasisPoints)} to ${percent(rows[rows.length - 1].rateBasisPoints)}; allowances ${dollars(a.SINGLE_OR_MFS)} single, ${dollars(a.MARRIED_JOINT)} married, ${dollars(a.HEAD_OF_HOUSEHOLD)} head of household`;
  },
  "co.withholding-frequency": (y) => {
    const c = depositRulesFor(y).colorado;
    return `Quarterly under ${dollars(c.quarterlyUnderCents)} a year, weekly from ${dollars(c.weeklyFromCents)}, otherwise monthly`;
  },
  "co.ui-wage-base": (_, d) => `${dollars(coloradoTablesFor(d).unemployment.wageBaseCents)} a year`,
  "co.ui-surcharge": (_, d) => (coloradoTablesFor(d).unemployment.solvencySurchargeInEffect ? "Surcharge applies" : "No surcharge"),
  "co.famli-premium": (_, d) => {
    const f = coloradoTablesFor(d).famli;
    return `Employee ${percent(f.employeeRateBasisPoints)}, employer ${percent(f.employerRateBasisPoints)}`;
  },
  "co.famli-wage-cap": (_, d) => `${dollars(coloradoTablesFor(d).famli.wageCapCents)} a year`,
  "co.famli-employer-share": (y) => `From ${famliRulesFor(y).employerShareFromEmployees} employees`,
  "co.new-hire": (_, d) => `${runRulesFor(d).colorado.newHire.daysToReport} days`,
  "den.head-tax": (_, d) => {
    const t = denverTablesFor(d);
    return `Employee ${dollars(t.employeeMonthlyCents)} and employer ${dollars(t.employerMonthlyCents)} a month`;
  },
  "den.head-tax-threshold": (_, d) => `${dollars(denverTablesFor(d).monthlyEarningsThresholdCents)} a month`,
};

export function valueInUse(key: string, year: number): string {
  if (!yearsWithAllTables().includes(year)) return `Nothing for ${year} yet`;
  return VALUES[key]?.(year, `${year}-12-31`) ?? SEE_SOURCE;
}
