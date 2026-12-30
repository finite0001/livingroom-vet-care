import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { save as send, sendSensitive } from "./api";
import { Field, Form, Grid, Result, Select, paths } from "./fields";
import { longDay, type BankAccount, type Contractor, type Numbers } from "./model";
import { Approvers } from "./SecondPeople";
import { useSave } from "./use-save";

/** Numbers are typed into masked boxes, sent once, and the boxes are emptied. Only the last four digits come back. */
const secret = { type: "password", inputMode: "numeric", autoComplete: "off" } as const;

export function SsnForm({ staffId, numbers }: { staffId: string; numbers: Numbers }) {
  const save = useSave();
  const saved = numbers.find((n) => n.staff_id === staffId && n.field === "SSN" && !n.erased);
  return (
    <>
      <p className="text-sm">{saved ? `On file, ending ${saved.last_four}.` : "Not on file."}</p>
      <Form
        save={save}
        button={saved ? "Replace number" : "Save number"}
        onSubmit={(get, form) => {
          const ssn = get("ssn");
          form.reset();
          void save.run((id) => sendSensitive(id, staffId, { kind: "SSN", ssn }), "Saved. Only the last four digits are shown from now on.");
        }}
      >
        <Field name="ssn" label="Social Security number" {...secret} maxLength={11} />
      </Form>
    </>
  );
}

const taxNumbers = { SSN: "Social Security number", EIN: "Employer number (EIN)" };

/** A contractor's Social Security number or EIN, whichever is on their W-9. */
export function TaxNumberForm({ contractorId, saved, business }: { contractorId: string; saved: Contractor["tax_id"]; business: boolean }) {
  const save = useSave();
  const [kind, setKind] = useState<"SSN" | "EIN">(saved?.kind ?? (business ? "EIN" : "SSN"));
  return (
    <>
      <p className="text-sm">{saved ? `On file: ${saved.kind} ending ${saved.last_four}.` : "Not on file."}</p>
      <Form
        save={save}
        button={saved ? "Replace number" : "Save number"}
        onSubmit={(get, form) => {
          const number = get("number");
          form.reset();
          void save.run((id) => sendSensitive(id, contractorId, kind === "SSN" ? { kind, ssn: number } : { kind, ein: number }), "Saved. Only the last four digits are shown from now on.");
        }}
      >
        <Grid>
          <Select label="Which number is on their W-9?" placeholder={null} options={taxNumbers} value={kind} onChange={(e) => setKind(e.target.value as "SSN" | "EIN")} />
          <Field name="number" label={taxNumbers[kind]} {...secret} maxLength={11} />
        </Grid>
      </Form>
    </>
  );
}

export const bankState = (account: BankAccount) =>
  ({
    UNCONFIRMED: "Not confirmed yet",
    ON_HOLD: `On hold until ${longDay(account.hold_until)}`,
    IN_USE: "Ready",
    REPLACED: "Replaced by a newer account",
    REJECTED: "Rejected",
    ERASED: "Erased",
  })[account.status];

function BankRow({ account, own, manager }: { account: BankAccount; own: boolean; manager: boolean }) {
  const save = useSave();
  const decide = (decision: "CONFIRMED" | "REJECTED", done: string) =>
    void save.run(() => send("payroll_bank_account_decide", { p_account: account.account_id, p_decision: decision, p_note: "" }), done);
  return (
    <li className="space-y-2 py-3 text-sm">
      <p>
        <span className="font-medium">{account.account_type === "CHECKING" ? "Checking" : "Savings"} ending {account.last_four}</span>
        {" · "}
        {bankState(account)}
      </p>
      {account.status === "UNCONFIRMED" && !own && (
        <p className="text-muted-foreground">{account.can_confirm ? "Check with them by phone or in person, then confirm." : "Waiting for a second person."}</p>
      )}
      {account.status === "UNCONFIRMED" && manager && !account.can_confirm && <Approvers about={account.staff_id} savedBy={account.written_by} />}
      <div className="flex flex-wrap gap-2">
        {account.can_confirm && (
          <Button type="button" disabled={save.pending} onClick={() => decide("CONFIRMED", "Confirmed.")}>I checked this with them</Button>
        )}
        {account.status === "UNCONFIRMED" && (own || account.can_confirm) && (
          <Button type="button" variant="outline" disabled={save.pending} onClick={() => decide("REJECTED", "Rejected. It will not be paid.")}>
            {own ? "This is not mine" : "This is wrong"}
          </Button>
        )}
      </div>
      <Result save={save} />
    </li>
  );
}

export function BankSection({ staffId, banks, own = false, holder = "CONSUMER", setupLink }: {
  staffId: string;
  banks: BankAccount[];
  own?: boolean;
  holder?: "CONSUMER" | "BUSINESS";
  /** Pay managers can go and fix missing safety settings. */
  setupLink?: boolean;
}) {
  const save = useSave();
  const mine = banks.filter((b) => b.staff_id === staffId);
  return (
    <>
      {mine.length ? (
        <ul className="divide-y">{mine.map((b) => <BankRow key={b.account_id} account={b} own={own} manager={!!setupLink} />)}</ul>
      ) : (
        <p className="text-sm">No bank account on file. Pay is by check until one is ready.</p>
      )}
      <Form
        save={save}
        button="Save bank account"
        onSubmit={(get, form) => {
          const entry = {
            kind: "BANK" as const,
            routingNumber: get("routingNumber"),
            accountNumber: get("accountNumber"),
            accountNumberAgain: get("accountNumberAgain"),
            accountType: get("accountType"),
            holder: (get("holder") || holder) as "CONSUMER" | "BUSINESS",
          };
          form.reset();
          void save.run((id) => sendSensitive(id, staffId, entry), "Saved. A pay manager must confirm it before it can be paid.");
        }}
      >
        <Grid>
          <Field name="routingNumber" label="Routing number" {...secret} maxLength={9} />
          <Select name="accountType" label="Account type" options={{ CHECKING: "Checking", SAVINGS: "Savings" }} defaultValue="CHECKING" />
          <Field name="accountNumber" label="Account number" {...secret} maxLength={17} />
          <Field name="accountNumberAgain" label="Account number again" {...secret} maxLength={17} />
          {holder === "BUSINESS" && <Select name="holder" label="Whose account" options={{ BUSINESS: "A business", CONSUMER: "A person" }} defaultValue="BUSINESS" />}
        </Grid>
      </Form>
      {setupLink && /needs setup/i.test(save.error) && <Button asChild variant="outline"><Link to={`${paths.setup}?step=safety`}>Set the bank account wait</Link></Button>}
    </>
  );
}
