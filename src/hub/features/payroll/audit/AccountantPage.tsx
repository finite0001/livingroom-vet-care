import { errorText } from "../errors";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { twoStepHelp } from "@/hub/features/account/two-step";
import { TwoStepRequired } from "@/hub/features/account/TwoStepRequired";
import { Failed } from "./Failed";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { useAuth } from "@/hub/contexts/auth-context";
import { denverToday } from "../due/dates";
import { paths } from "../due/links";
import { Card, ErrorText, Field } from "../due/ui";
import { openSource, type Source } from "./api";
import { TaxYearChecks } from "../year/Entry";
import { Approvals, ChangeLog, EmployerAccounts, Evidence, PaymentFiles, Postings, Records } from "./sections";

const SECTIONS = [
  ["runs", "Pay runs"], ["stubs", "Paystubs"], ["owed", "Tax owed"], ["paid", "Tax payments"], ["filed", "Filings"],
  ["approvals", "Approvals"], ["files", "Payment files"], ["posted", "Accounting posts"], ["evidence", "Evidence"], ["log", "Change log"],
] as const;
type Section = (typeof SECTIONS)[number][0];

function Year({ source, year, section }: { source: Source; year: number; section: Section }) {
  const user = useAuth().session?.user.id;
  const books = useQuery({ queryKey: ["workforce", "payroll-accountant", user, "year", year], queryFn: () => source.year(year) });
  const needsApprovals = section === "approvals" || section === "evidence";
  const approvals = useQuery({
    queryKey: ["workforce", "payroll-accountant", user, "approvals", year],
    queryFn: () => source.approvals(year, books.data!),
    enabled: needsApprovals && books.data !== undefined,
  });
  if (books.isPending || (needsApprovals && approvals.isPending && !books.isError)) return <LoadingState label="Loading records…" />;
  const failed = books.error ?? (needsApprovals ? approvals.error : null);
  if (failed || !books.data) return <Failed label="The records" error={failed} onRetry={() => void books.refetch()} />;
  if (section === "approvals") return <Approvals approvals={approvals.data ?? []} />;
  if (section === "evidence") return <Evidence books={books.data} approvals={approvals.data ?? []} year={year} source={source} />;
  if (section === "log") return null;
  if (section === "files") return <PaymentFiles year={year} books={books.data} source={source} />;
  if (section === "posted") return <Postings year={year} source={source} />;
  return <Records books={books.data} section={section} />;
}

/**
 * Read only. For an outside accountant with access, and pay managers. Route it
 * outside the staff guard: an accountant is not staff.
 */
export default function AccountantPage() {
  const { session, loading } = useAuth();
  const location = useLocation();
  const thisYear = Number(denverToday().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [section, setSection] = useState<Section>("runs");
  const user = session?.user.id;
  const source = useQuery({ queryKey: ["workforce", "payroll-accountant", user, "source"], queryFn: openSource, enabled: Boolean(user), retry: false });
  return (
    <PageShell>
      <PageHeader title="Accountant's view" description="Payroll records to read. Nothing here can be changed." />
      {loading ? (
        <LoadingState label="Checking your sign-in…" />
      ) : !session ? (
        <p className="text-sm"><Link className="underline" to="/hub/login" state={{ from: location }}>Sign in</Link> to see the records.</p>
      ) : source.isPending ? (
        <LoadingState label="Checking your access…" />
      ) : source.isError && twoStepHelp.needed(errorText(source.error)) ? (
        <TwoStepRequired />
      ) : source.isError ? (
        <Card>
          <ErrorText message={errorText(source.error)} />
          <p className="text-sm">To get access, ask the clinic's administrator to give it to this email:</p>
          <p className="break-all font-mono text-sm">{session.user.email}</p>
        </Card>
      ) : (
        <>
          {/* First, so a signature that is waited for is not found below every record. */}
          <TaxYearChecks manager={source.data.manager} />
          <div className="grid gap-3 sm:grid-cols-[14rem_10rem]">
            <Field label="Show">
              <NativeSelect value={section} onChange={(e) => setSection(e.target.value as Section)}>
                {SECTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </NativeSelect>
            </Field>
            {section !== "log" && (
              <Field label="Year">
                <NativeSelect value={year} onChange={(e) => setYear(Number(e.target.value))}>
                  {[thisYear + 1, thisYear, thisYear - 1, thisYear - 2].map((y) => <option key={y} value={y}>{y}</option>)}
                </NativeSelect>
              </Field>
            )}
          </div>
          {section === "log" ? <ChangeLog source={source.data} /> : <Year source={source.data} year={year} section={section} />}
          {!source.data.manager && <EmployerAccounts />}
          {source.data.manager && <Button asChild variant="outline"><Link to={paths.access}>Accountant access</Link></Button>}
        </>
      )}
    </PageShell>
  );
}
