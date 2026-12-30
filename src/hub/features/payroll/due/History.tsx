import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money } from "../model";
import { ledgerCommand } from "./api";
import { niceDate } from "./dates";
import { agencyName } from "./model";
import type { Deposit, Filing } from "./reads";
import { Card, Field, SaveForm } from "./ui";
import { useSave } from "./use-save";

interface RowProps {
  id: string;
  kind: "reverse_deposit" | "reverse_filing";
  text: string;
  note: string;
  canUndo: boolean;
}
function Row({ id, kind, text, note, canUndo }: RowProps) {
  const [open, setOpen] = useState(false);
  const state = useSave();
  return (
    <li className="space-y-2 border-b py-3 text-sm last:border-0">
      <p className="font-medium">{text}</p>
      <p className="text-muted-foreground">{note}</p>
      {canUndo &&
        (open ? (
          <SaveForm state={state} button="Remove this record" onSave={(v, requestId) => ledgerCommand(kind, { reverses_id: id, reason: String(v.get("reason")) }, requestId)}>
            <Field label="Why was it recorded wrong?">
              <Input name="reason" required maxLength={1000} />
            </Field>
          </SaveForm>
        ) : (
          <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}>Recorded wrong?</Button>
        ))}
    </li>
  );
}

const by = (name: string | null) => (name ? ` by ${name}` : "");

export function History({ deposits, filings }: { deposits: Deposit[]; filings: Filing[] }) {
  const rows = [
    ...deposits.map((d) => ({
      at: d.recorded_at,
      id: d.id,
      kind: "reverse_deposit" as const,
      canUndo: !d.reversed && !d.reverses_id,
      text: `${d.reverses_id ? "Removed: " : "Paid "}${money(Math.abs(d.amount_cents))} to ${agencyName(d.agency)} for ${niceDate(d.period_start)} to ${niceDate(d.period_end)}`,
      note: d.reason ?? `Paid ${niceDate(d.paid_on)}. Confirmation ${d.confirmation}. Recorded${by(d.recorded_by)}.${d.reversed ? " Later removed." : ""}`,
    })),
    ...filings.map((f) => ({
      at: f.recorded_at,
      id: f.id,
      kind: "reverse_filing" as const,
      canUndo: !f.reversed && !f.reverses_id,
      text: `${f.reverses_id ? "Removed: " : "Filed "}${f.form} for ${niceDate(f.period_start)} to ${niceDate(f.period_end)}${f.final_return ? ". Final return" : ""}`,
      note: f.reason ?? `Filed ${niceDate(f.filed_on)}. Confirmation ${f.confirmation}. Recorded${by(f.recorded_by)}.${f.hash_of ? ` Fingerprint kept of the ${f.hash_of === "FILE" ? "uploaded file" : "figures on the return"}.` : ""}${f.reversed ? " Later removed." : ""}`,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <Card>
      <h2 className="font-display text-lg">Paid and filed</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>
      ) : (
        <ul>
          {rows.map(({ at: _at, ...row }) => (
            <Row key={row.id} {...row} />
          ))}
        </ul>
      )}
    </Card>
  );
}
