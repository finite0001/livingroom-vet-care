import { useState } from "react";
import { Button } from "@/components/ui/button";
import { usePracticeFacts } from "@/shared/use-practice-facts";
import { money, shortDay } from "../model";
import { linkedStub, statementOf, stubNotice, type StatementLine, type StubNames, type StubRow } from "./model";

export function saveFile(name: string, type: string, data: BlobPart) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Lines({ title, lines, strong }: { title: string; lines: StatementLine[]; strong?: StatementLine }) {
  if (lines.length === 0 && !strong) return null;
  return (
    <table className="w-full table-fixed text-sm">
      <thead>
        <tr className="border-b text-muted-foreground">
          <th className="py-1 text-left font-medium">{title}</th>
          <th className="w-24 py-1 text-right font-medium">This pay</th>
          <th className="w-24 py-1 text-right font-medium">This year</th>
        </tr>
      </thead>
      <tbody>
        {[...lines, ...(strong ? [strong] : [])].map((l) => (
          <tr key={l.label} className={l === strong ? "border-t font-semibold" : undefined}>
            <td className="break-words py-1 pr-2">
              {l.label}
              {l.hours !== null && (
                <span className="text-muted-foreground"> · {l.rates ? l.rates.map((r) => `${r.hours} h at ${money(r.rateCents)}`).join(", ") : `${l.hours} h`}</span>
              )}
            </td>
            <td className="py-1 text-right tabular-nums">{money(l.cents)}</td>
            <td className="py-1 text-right tabular-nums">{money(l.ytdCents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function StubView({ stub, all, employee, onOpen }: { stub: StubRow; all: StubRow[]; employee: string; onOpen: (id: string) => void }) {
  const { practice } = usePracticeFacts();
  const [error, setError] = useState("");
  const names: StubNames = {
    employee,
    employer: practice.legalName,
    employerAddress: `${practice.address.street}, ${practice.address.city}, ${practice.address.state} ${practice.address.postalCode}`,
  };
  const statement = statementOf(stub, all);
  const notice = stubNotice(stub);
  const other = linkedStub(stub, all);
  async function download() {
    setError("");
    try {
      const { renderStubPdf } = await import("./pdf");
      const bytes = await renderStubPdf(stub, statement, names);
      saveFile(`paystub-${stub.payday}.pdf`, "application/pdf", bytes as BlobPart);
    } catch {
      setError("The PDF could not be made. Try again.");
    }
  }
  return (
    <article aria-label={`Paystub for ${shortDay(stub.payday)}`} className="max-w-3xl space-y-4 rounded-xl border bg-card p-4">
      <header className="space-y-1">
        <h2 className="font-display text-lg">
          {names.employee} · paid {shortDay(stub.payday)}, {stub.payday.slice(0, 4)}
        </h2>
        <p className="text-sm text-muted-foreground">
          {names.employer}, {names.employerAddress}
        </p>
        <p className="text-sm">
          Pay period {shortDay(stub.content.periodStart)} to {shortDay(stub.content.periodEnd)}
        </p>
        <p className="text-sm">
          Total hours worked: {statement.hoursWorked ?? "not recorded (salary)"}
          {statement.regularRateCents !== null && ` · Regular rate ${money(statement.regularRateCents)} an hour`}
        </p>
      </header>
      {notice && (
        <p className="rounded-lg border border-warning/50 p-3 text-sm">
          {notice}{" "}
          {other && (
            <button type="button" className="font-medium underline" onClick={() => onOpen(other.id)}>
              {stub.corrects_stub_id ? "See the earlier paystub" : "See the correction"}
            </button>
          )}
        </p>
      )}
      <Lines title="Earnings" lines={statement.earnings} strong={statement.gross} />
      <Lines title="Taxes" lines={statement.taxes} />
      <Lines title="Deductions" lines={statement.deductions} />
      <Lines
        title="Take-home"
        lines={statement.reimbursements.cents || statement.reimbursements.ytdCents ? [statement.reimbursements] : []}
        strong={statement.net}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button onClick={() => void download()}>Download PDF to print</Button>
    </article>
  );
}
