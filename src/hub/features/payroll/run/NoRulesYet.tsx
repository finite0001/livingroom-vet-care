import { Link } from "react-router-dom";

/** Said wherever someone is sent to pay in a year the app has no rules for yet. */
export function NoRulesYet({ year }: { year: string }) {
  return (
    <div className="space-y-1 text-sm">
      <p>The {year} tax tables and pay rules are not in the app yet, so nobody can be paid with a {year} payday. They must be added and checked first.</p>
      <Link className="inline-flex min-h-11 items-center underline" to={`/hub/team/payroll/year/${year}`}>
        Open the {year} tax year check
      </Link>
    </div>
  );
}
