import { errorText } from "../errors";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams, useSearchParams } from "react-router-dom";
import { Receipt } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { PageShell } from "@/hub/components/shared/PageShell";
import { TwoStepNotice } from "@/hub/features/account/TwoStepPrompt";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { money } from "../model";
import { readStaffNames, readStubs } from "./api";
import { StubView } from "./StubView";

/** Every paystub of one pay run, for pay managers. Route: .../run/:runId/paystubs?year=2027 */
export default function RunPaystubsPage() {
  const { runId = "" } = useParams();
  const [search] = useSearchParams();
  const year = Number(search.get("year")) || new Date().getFullYear();
  const [chosen, setChosen] = useState<string | null>(null);
  const stubs = useQuery({ queryKey: ["workforce", "stubs", "all", year], queryFn: () => readStubs(year, null) });
  const names = useQuery({ queryKey: ["workforce", "staff-names", "all"], queryFn: () => readStaffNames(null) });
  const failed = stubs.error ?? names.error;
  const mine = stubs.data?.filter((s) => s.run_id === runId) ?? [];
  const open = stubs.data?.find((s) => s.id === chosen) ?? mine[0];
  return (
    <PageShell>
      <PageHeader title="Paystubs for this pay run" />
      <TwoStepNotice />
      {failed ? (
        <LoadErrorState label="Paystubs" detail={errorText(failed)} onRetry={() => void (stubs.refetch(), names.refetch())} />
      ) : !stubs.data || !names.data ? (
        <LoadingState label="Loading paystubs…" />
      ) : !open ? (
        <EmptyState icon={Receipt} title="No paystubs for this run" description="Make the paystubs on the pay run first." />
      ) : (
        <>
          <label className="block max-w-md space-y-1 text-sm">
            <span>Paystub</span>
            <NativeSelect value={open.id} onChange={(e) => setChosen(e.target.value)}>
              {(mine.some((s) => s.id === open.id) ? mine : [open, ...mine]).map((s) => (
                <option key={s.id} value={s.id}>
                  {names.data[s.staff_id] ?? "Staff"} · {money(s.content.netCents)}
                </option>
              ))}
            </NativeSelect>
          </label>
          <StubView stub={open} all={stubs.data} employee={names.data[open.staff_id] ?? "Staff"} onOpen={setChosen} />
        </>
      )}
    </PageShell>
  );
}
