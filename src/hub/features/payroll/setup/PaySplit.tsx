import { useState } from "react";
import { Button } from "@/components/ui/button";
import { save as send } from "./api";
import { Field, Form, Grid, Result, Select } from "./fields";
import { dollars, longDay, splitParts, type BankAccount, type Split, type SplitDraft } from "./model";
import { Approvers } from "./SecondPeople";
import { useSave } from "./use-save";

const accountName = (a: { account_type: string; last_four: string }) => `${a.account_type === "CHECKING" ? "Checking" : "Savings"} ending ${a.last_four}`;
const ruleText = (rule: Split["parts"][number]["rule"]) =>
  rule.kind === "REMAINDER" ? "the rest" : rule.kind === "FIXED" ? `$${dollars(rule.cents)}` : `${(rule.basisPoints ?? 0) / 100}%`;
const splitState = (s: Split) =>
  ({
    UNCONFIRMED: "Not confirmed yet",
    ON_HOLD: `On hold until ${longDay(s.hold_until)}`,
    IN_USE: "In use",
    WAITING_FOR_ACCOUNT: "Waiting for one of its accounts to be ready",
    REPLACED: "Replaced",
    REJECTED: "Rejected",
  })[s.status];

function SplitRow({ split, own, manager }: { split: Split; own: boolean; manager: boolean }) {
  const save = useSave();
  const decide = (decision: "CONFIRMED" | "REJECTED", done: string) =>
    void save.run(() => send("payroll_pay_split_decide", { p_id: split.id, p_decision: decision, p_note: "" }), done);
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p className="font-medium">{splitState(split)}</p>
      <p>{split.parts.length ? split.parts.map((p) => `${accountName(p)} gets ${ruleText(p.rule)}`).join("; ") : "No split: all pay to one account."}</p>
      {split.status === "UNCONFIRMED" && !own && !split.can_confirm && (
        <>
          <p>Waiting for a second person.</p>
          {manager && <Approvers about={split.staff_id} />}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {split.can_confirm && <Button type="button" disabled={save.pending} onClick={() => decide("CONFIRMED", "Confirmed.")}>I checked this split with them</Button>}
        {split.status === "UNCONFIRMED" && (own || split.can_confirm) && (
          <Button type="button" variant="outline" disabled={save.pending} onClick={() => decide("REJECTED", "Rejected.")}>{own ? "I did not ask for this" : "This is wrong"}</Button>
        )}
      </div>
      <Result save={save} />
    </div>
  );
}

/** Shown once a person has a second account. Saving no parts sends everything to one account again. */
export function PaySplit({ staffId, banks, splits, own, manager = false }: { staffId: string; banks: BankAccount[]; splits: Split[]; own: boolean; manager?: boolean }) {
  const save = useSave();
  const accounts = banks.filter((b) => b.staff_id === staffId && b.status !== "REJECTED" && b.status !== "ERASED");
  const mine = splits.filter((s) => s.staff_id === staffId);
  const newest = mine[0];
  const inUse = mine.find((s) => s.status === "IN_USE");
  const shown = [...new Set([newest, inUse].filter(Boolean))];
  const [drafts, setDrafts] = useState<Record<string, Omit<SplitDraft, "account_id">>>({});
  if (accounts.length < 2 && !shown.length) return null;
  const draft = (id: string) => drafts[id] ?? { use: "", amount: "" };
  const set = (id: string, patch: Partial<SplitDraft>) => setDrafts((all) => ({ ...all, [id]: { ...draft(id), ...patch } }));
  return (
    <details className="rounded-lg border p-3">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">Split pay between accounts</summary>
      <div className="space-y-3">
        {shown.map((s) => <SplitRow key={s!.id} split={s!} own={own} manager={manager} />)}
        {accounts.length > 1 && (
          <Form
            save={save}
            button="Save split"
            onSubmit={() =>
              void save.run((id) => send("payroll_pay_split_save", { p_id: id, p_staff: staffId, p_parts: splitParts(accounts.map((a) => ({ account_id: a.account_id, ...draft(a.account_id) }))) }), "Saved. A pay manager must confirm it before it is used.")
            }
          >
            {accounts.map((a) => (
              <Grid key={a.account_id}>
                <Select label={accountName(a)} placeholder="Not used" options={{ REMAINDER: "Gets the rest", FIXED: "Gets a dollar amount", PERCENT: "Gets a percent" }}
                  value={draft(a.account_id).use} onChange={(e) => set(a.account_id, { use: e.target.value as SplitDraft["use"] })} />
                {(draft(a.account_id).use === "FIXED" || draft(a.account_id).use === "PERCENT") && (
                  <Field label={draft(a.account_id).use === "FIXED" ? "Dollars each paycheck" : "Percent of each paycheck"} inputMode="decimal"
                    value={draft(a.account_id).amount} onChange={(e) => set(a.account_id, { amount: e.target.value })} />
                )}
              </Grid>
            ))}
          </Form>
        )}
        {inUse?.parts.length > 0 && (
          <Button type="button" variant="ghost" disabled={save.pending}
            onClick={() => void save.run((id) => send("payroll_pay_split_save", { p_id: id, p_staff: staffId, p_parts: [] }), "Saved. A pay manager must confirm it.")}>
            Stop splitting
          </Button>
        )}
      </div>
    </details>
  );
}
