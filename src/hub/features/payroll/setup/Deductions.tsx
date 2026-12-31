import { useState } from "react";
import { Button } from "@/components/ui/button";
import { save as send } from "./api";
import { Check, Field, Form, Grid, Result, Select } from "./fields";
import { Approvers } from "./SecondPeople";
import { deductionKinds, deductionLines, dollars, isPretax, longDay, lowerGroups, type DeductionDraft, type DeductionLine, type DeductionSet } from "./model";
import { useSave } from "./use-save";

export function DeductionLines({ lines }: { lines: DeductionLine[] }) {
  if (!lines.length) return <p className="text-muted-foreground">No deductions.</p>;
  return <ul>{lines.map((l, i) => <li key={i} className="break-words">{l.label}: ${dollars(l.cents)} each paycheck ({deductionKinds[l.kind].toLowerCase()}){l.maxDisposableBasisPoints != null ? `, at most ${l.maxDisposableBasisPoints / 100}%` : l.noPercentageLimit ? ", the order states no percentage limit" : ""}</li>)}</ul>;
}

function Waiting({ set }: { set: DeductionSet }) {
  const save = useSave();
  const decide = (decision: "APPROVED" | "REJECTED") => void save.run(() => send("payroll_deductions_decide", { p_id: set.id, p_decision: decision, p_note: "" }), decision === "APPROVED" ? "Approved." : "Rejected.");
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p className="font-medium">Waiting for a second person, from {longDay(set.effective_from)}</p>
      <DeductionLines lines={set.lines} />
      <p className="text-muted-foreground">Entered by {set.saved_by ?? "a pay manager"}: {set.reason}</p>
      {set.can_decide ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={save.pending} onClick={() => decide("APPROVED")}>Approve</Button>
          <Button type="button" variant="outline" disabled={save.pending} onClick={() => decide("REJECTED")}>Reject</Button>
        </div>
      ) : (
        <Approvers about={set.staff_id} savedBy={set.saved_by} />
      )}
      <Result save={save} />
    </div>
  );
}

const toDraft = (l: DeductionLine): DeductionDraft => ({
  kind: l.kind,
  label: l.label,
  amount: dollars(l.cents),
  lowers: lowerGroups.filter((g) => g.codes.some((c) => l.lowers.includes(c))).map((g) => g.key),
  payeeRef: l.payeeRef ?? "",
  limit: l.maxDisposableBasisPoints != null ? "PERCENT" : l.noPercentageLimit ? "NONE" : "",
  percent: l.maxDisposableBasisPoints != null ? String(l.maxDisposableBasisPoints / 100) : "",
});
const blank: DeductionDraft = { kind: "OTHER_POSTTAX", label: "", amount: "", lowers: [], payeeRef: "" };

function Editor({ staffId, current, today }: { staffId: string; current: DeductionLine[]; today: string }) {
  const save = useSave();
  const [drafts, setDrafts] = useState<DeductionDraft[]>(() => current.map(toDraft));
  const change = (index: number, patch: Partial<DeductionDraft>) => setDrafts((all) => all.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  return (
    <Form
      save={save}
      button="Save deductions"
      onSubmit={(get) =>
        void save.run((id) => {
          const lines = deductionLines(drafts);
          return send("payroll_deductions_save", { p_id: id, p_staff: staffId, p_data: { effective_from: get("effective_from"), lines, reason: get("reason") } });
        }, "Saved. A garnishment change waits for a second person.")
      }
    >
      {drafts.map((d, i) => (
        <fieldset key={i} className="space-y-3 rounded-lg border p-3">
          <legend className="px-1 text-sm font-medium">Deduction {i + 1}</legend>
          <Grid>
            <Select label="Kind" placeholder={null} options={deductionKinds} value={d.kind} onChange={(e) => change(i, { kind: e.target.value as DeductionLine["kind"] })} />
            <Field label="Name on the pay stub" value={d.label} onChange={(e) => change(i, { label: e.target.value })} />
            <Field label="Dollars each paycheck" inputMode="decimal" value={d.amount} onChange={(e) => change(i, { amount: e.target.value })} />
            {d.kind === "GARNISHMENT" && <Field label="Short code for who receives it" value={d.payeeRef} onChange={(e) => change(i, { payeeRef: e.target.value })} help="For example STATE-SUPPORT." />}
            {d.kind === "GARNISHMENT" && <Select label="Does the order limit how much of each paycheck can be taken?" options={{ PERCENT: "Yes", NONE: "No" }} value={d.limit ?? ""} onChange={(e) => change(i, { limit: e.target.value })} />}
            {d.kind === "GARNISHMENT" && d.limit === "PERCENT" && <Field label="Percent of take-home pay the order allows" inputMode="decimal" value={d.percent ?? ""} onChange={(e) => change(i, { percent: e.target.value })} />}
          </Grid>
          {isPretax(d.kind) && (
            <div className="text-sm">
              <p className="font-medium">Which taxes does it lower? The plan papers say.</p>
              <div className="grid md:grid-cols-2">
                {lowerGroups.map((g) => (
                  <Check key={g.key} label={g.label} checked={d.lowers.includes(g.key)}
                    onChange={(e) => change(i, { lowers: e.target.checked ? [...d.lowers, g.key] : d.lowers.filter((k) => k !== g.key) })} />
                ))}
              </div>
            </div>
          )}
          <Button type="button" variant="ghost" onClick={() => setDrafts((all) => all.filter((_, n) => n !== i))}>Remove</Button>
        </fieldset>
      ))}
      <Button type="button" variant="outline" onClick={() => setDrafts((all) => [...all, blank])}>Add a deduction</Button>
      <Grid>
        <Field name="effective_from" label="First payday" type="date" defaultValue={today} />
        <Field name="reason" label="Why it is changing" />
      </Grid>
    </Form>
  );
}

/** Payroll will not calculate until this is answered, and "none" is an answer. */
function NoDeductions({ staffId, today }: { staffId: string; today: string }) {
  const save = useSave();
  return (
    <div className="space-y-2">
      <p className="text-sm">Payroll needs an answer before it can pay them. If nothing comes out of every paycheck, say so here.</p>
      <Button type="button" disabled={save.pending} onClick={() => void save.run((id) => send("payroll_deductions_save", { p_id: id, p_staff: staffId, p_data: { effective_from: today, lines: [], reason: "No regular deductions" } }), "Saved.")}>
        No regular deductions
      </Button>
      <Result save={save} />
    </div>
  );
}

export function DeductionSection({ staffId, sets, own, today, missing }: { staffId: string; sets: DeductionSet[]; own: boolean; today: string; missing?: boolean }) {
  const mine = sets.filter((s) => s.staff_id === staffId);
  const current = mine.find((s) => s.status === "UPCOMING") ?? mine.find((s) => s.status === "IN_FORCE");
  return (
    <>
      {mine.filter((s) => s.status === "WAITING").map((s) => <Waiting key={s.id} set={s} />)}
      <div className="text-sm">
        <p className="font-medium">{current?.status === "UPCOMING" ? `From ${longDay(current.effective_from)}` : "Now"}</p>
        {current ? <DeductionLines lines={current.lines} /> : <p className="text-muted-foreground">Nothing entered yet.</p>}
      </div>
      {!own && missing && <NoDeductions staffId={staffId} today={today} />}
      {own ? (
        <p className="text-sm">Another pay manager changes your own deductions.</p>
      ) : (
        <Editor key={current?.id ?? "none"} staffId={staffId} current={current?.lines ?? []} today={today} />
      )}
    </>
  );
}
