import { errorText } from "../errors";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Receipt } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { PageShell } from "@/hub/components/shared/PageShell";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { useAuth } from "@/hub/contexts/auth-context";
import { money, shortDay } from "../model";
import { readStaffNames, readStubs } from "./api";
import { StubView } from "./StubView";
import { stubNotice } from "./model";

const thisYear = () => Number(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver", year: "numeric" }).format(new Date()));

/** From December a January payday can already have a paystub. */
const latestYear = () => thisYear() + (new Date().toLocaleString("en-US", { timeZone: "America/Denver", month: "numeric" }) === "12" ? 1 : 0);

/** Every staff member's own paystubs. */
export default function MyPaystubsPage() {
  const { session } = useAuth();
  const me = session?.user.id ?? "";
  const [year, setYear] = useState(thisYear);
  const [chosen, setChosen] = useState<string | null>(null);
  const stubs = useQuery({ queryKey: ["workforce", "stubs", me, year], queryFn: () => readStubs(year, me), enabled: !!me });
  const names = useQuery({ queryKey: ["workforce", "staff-names", me], queryFn: () => readStaffNames(me), enabled: !!me });
  const failed = stubs.error ?? names.error;
  const open = stubs.data?.find((s) => s.id === chosen) ?? stubs.data?.[0];
  return (
    <PageShell>
      <PageHeader
        title="My paystubs"
        description={
          <>
            Your pay, newest first. Sick and time-off balances are on <Link className="underline" to="/hub/team/time-off">Time off</Link>.
          </>
        }
      />
      <label className="block max-w-40 space-y-1 text-sm">
        <span>Year</span>
        <NativeSelect value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {Array.from({ length: Math.max(1, latestYear() - 2026) }, (_, i) => latestYear() - i).map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </NativeSelect>
      </label>
      {failed ? (
        <LoadErrorState label="Your paystubs" detail={errorText(failed)} onRetry={() => void (stubs.refetch(), names.refetch())} />
      ) : !stubs.data || !names.data ? (
        <LoadingState label="Loading your paystubs…" />
      ) : stubs.data.length === 0 ? (
        <EmptyState icon={Receipt} title="No paystubs yet" description="They appear here after your first payday in this system." />
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[16rem_1fr]">
          <ul className="space-y-2">
            {stubs.data.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  aria-current={s.id === open?.id}
                  onClick={() => setChosen(s.id)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border bg-card p-3 text-left text-sm aria-[current=true]:border-primary"
                >
                  <span>
                    <span className="block font-medium">{shortDay(s.payday)}</span>
                    {stubNotice(s) && <span className="block text-muted-foreground">Correction</span>}
                  </span>
                  <span className="tabular-nums">{money(s.content.netCents)}</span>
                </button>
              </li>
            ))}
          </ul>
          {open && <StubView stub={open} all={stubs.data} employee={names.data[me] ?? "Staff"} onOpen={setChosen} />}
        </div>
      )}
    </PageShell>
  );
}
