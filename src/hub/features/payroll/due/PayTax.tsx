import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money } from "../model";
import { ledgerCommand, planDeposit, readDepositPlans, type DuePayment, type PlanAmounts } from "./api";
import { paths } from "./links";
import { depositData, howToPay } from "./model";
import type { PaymentSetup } from "./reads";
import { ErrorText, Field, SaveForm } from "./ui";
import { useSave } from "./use-save";

interface PayTaxProps {
  item: DuePayment;
  setup: PaymentSetup;
  today: string;
}
/** The amount a bank-file payment will carry once credits are taken off. */
function Adjusted({ plan }: { plan: PlanAmounts }) {
  const off = plan.adjustments.reduce((sum, a) => sum - a.cents, 0);
  return (
    <p className="text-sm">
      {plan.cents !== undefined && `In the direct deposit file: ${money(plan.cents)}.`}
      {off > 0 && ` ${money(off)} was taken off for tax a correction gave back.`}
    </p>
  );
}

export function PayTax({ item, setup, today }: PayTaxProps) {
  const task = item;
  const how = howToPay(task, setup, today);
  const [bank, setBank] = useState(false);
  const [copied, setCopied] = useState(false);
  const record = useSave();
  const plan = useSave();
  const [made, setMade] = useState<PlanAmounts | null>(null);
  const runId = item.runIds[item.runIds.length - 1];
  const plans = useQuery({ queryKey: ["workforce", "payroll-due", "plans", runId], queryFn: () => readDepositPlans(runId), enabled: Boolean(runId), retry: false });
  const planned = made ?? plans.data?.find((x) => !x.cancelled_at && x.agency === task.agency && x.tax_period_end >= task.periodEnd && x.tax_period_end.slice(0, 4) === task.periodEnd.slice(0, 4));
  const method = bank ? "ACH" : how.check ? "CHECK" : "AGENCY_SITE";
  const amount = money(task.outstandingCents);
  return (
    <div className="space-y-4 border-t pt-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="font-display text-2xl">{amount}</p>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            void navigator.clipboard.writeText((task.outstandingCents / 100).toFixed(2)).then(() => setCopied(true));
          }}
        >
          <Copy aria-hidden /> {copied ? "Copied" : "Copy amount"}
        </Button>
      </div>
      {!task.amountFinal && <p className="text-sm text-muted-foreground">This period is still open, so the amount can grow with later paydays.</p>}
      {task.notes.map((n) => <p key={n} className="text-sm text-muted-foreground">{n}</p>)}
      {planned && <Adjusted plan={planned} />}
      {how.bankFile && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="How to pay">
          <Button type="button" variant={bank ? "outline" : "default"} aria-pressed={!bank} onClick={() => setBank(false)}>On the agency's site</Button>
          <Button type="button" variant={bank ? "default" : "outline"} aria-pressed={bank} onClick={() => setBank(true)}>By direct deposit file</Button>
        </div>
      )}
      {bank ? (
        <div className="space-y-2 text-sm">
          <p>Add this tax to the pay run's payments, then approve them and make the direct deposit file. Record it below once the money has left the bank.</p>
          {item.runIds.length === 0 ? (
            <p>There is no pay run to add it to. Pay it on the agency's site.</p>
          ) : (
            <Button
              type="button"
              disabled={plan.pending || plan.saved}
              onClick={() =>
                void plan.save(async (id) =>
                  setMade(await planDeposit(id, runId, {
                    agency: task.agency,
                    due_on: task.dueDate,
                    pay_on: [today, task.startBy].sort()[1] > task.dueDate ? today : [today, task.startBy].sort()[1],
                    method: "ACH",
                    run_ids: item.runIds,
                  })),
                )
              }
            >
              {plan.saved ? "Added" : "Add to the direct deposit file"}
            </Button>
          )}
          {plan.error && <ErrorText message={plan.error} />}
          {plan.saved && <Button asChild variant="outline"><Link to={paths.payroll}>Go to payroll payments</Link></Button>}
        </div>
      ) : how.check ? (
        <p className="text-sm">Pay {amount} by check to {task.agencyName}. Write the check number below.</p>
      ) : how.site ? (
        <div className="space-y-2 text-sm">
          <ol className="list-decimal space-y-1 pl-5">
            {how.site.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
          <Button asChild variant="outline"><a href={how.site.siteUrl} target="_blank" rel="noreferrer">Open {how.site.siteName}</a></Button>
        </div>
      ) : (
        <p className="text-sm">
          Needs setup: the steps for paying {task.agencyName}. <Link className="underline" to={paths.setup}>Enter and confirm them</Link>.
        </p>
      )}
      <SaveForm
        state={record}
        button="Record payment"
        onSave={(values, id) => ledgerCommand("deposit", depositData(task, method, String(values.get("confirmation")), String(values.get("paid_on"))), id)}
      >
        <Field label={method === "CHECK" ? "Check number" : "Confirmation number"}>
          <Input name="confirmation" required maxLength={100} />
        </Field>
        <Field label="Date paid">
          <Input name="paid_on" type="date" required max={today} defaultValue={today} />
        </Field>
      </SaveForm>
    </div>
  );
}
