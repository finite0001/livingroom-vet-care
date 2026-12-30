import { Bell } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { TwoStepPrompt } from "@/hub/features/account/TwoStepPrompt";
import { useTwoStep } from "@/hub/features/account/use-two-step";
import { readBanks, readDeductions, readMe, readNotices, readNumbers, readSplits, readStaffInfo, readTax, save as send } from "./api";
import { DeductionLines } from "./Deductions";
import { Field, Form, Grid, Result, Section, paths, useRead, waiting } from "./fields";
import { PaySplit } from "./PaySplit";
import { BankSection, SsnForm, bankState } from "./NumbersForms";
import { longDay, type Notice, type TaxForm } from "./model";
import { FormsOnFile, OwnTaxFormEntry } from "./TaxForms";
import { useSave } from "./use-save";

export default function MyPayDetailsPage() {
  const me = useRead("me", readMe);
  return (
    <PageShell>
      <PageHeader title="My pay details" description="New here? Work down the list. Only the last four digits of a number are ever shown." />
      {waiting("Your pay details", me) ?? <Details me={me.data!.me} manager={me.data!.can_pay} />}
    </PageShell>
  );
}

const noticeText = (n: Notice) => {
  const account = `your bank account ending ${n.details.last_four ?? "????"}`;
  const who = n.details.by_you ? "You" : (n.details.by ?? "A pay manager");
  if (n.kind.startsWith("PAY_SPLIT")) return `${who} ${n.kind.endsWith("CHANGED") ? "changed" : n.kind.endsWith("CONFIRMED") ? "confirmed" : "rejected"} how your pay is split between accounts.`;
  if (n.kind === "BANK_ACCOUNT_CHANGED") return `${who} changed ${account}.`;
  if (n.kind === "BANK_ACCOUNT_CONFIRMED") return `${who} confirmed ${account}.`;
  return `${who} rejected ${account}.`;
};

function NoticeRow({ notice }: { notice: Notice }) {
  const save = useSave();
  return (
    <li role="status" className="space-y-2 rounded-xl border border-primary/40 bg-card p-4 text-sm">
      <p className="flex gap-2 font-medium">
        <Bell className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        {noticeText(notice)}
      </p>
      {notice.kind.endsWith("_CHANGED") && !notice.details.by_you && <p>If you did not ask for this, tell a pay manager right away.</p>}
      <Button type="button" variant="outline" disabled={save.pending} onClick={() => void save.run(() => send("payroll_notice_seen", { p_id: notice.id }))}>
        OK, I have seen it
      </Button>
      <Result save={save} />
    </li>
  );
}

/** The exemptions on file today or already waiting to start: the newest one saved wins. */
const exemptNow = (tax: { forms: TaxForm[] }) => {
  const newest = tax.forms.filter((f) => f.kind === "EXEMPT_FROM" && !f.ended_on).sort((a, b) => b.effective_on.localeCompare(a.effective_on))[0];
  return Array.isArray(newest?.content) ? (newest.content as string[]) : [];
};

function AddressForm({ version, address }: { version: number; address?: { deliveryAddress: string; city: string; state: string; zip: string } | null }) {
  const save = useSave();
  return (
    <Form
      save={save}
      button="Save address"
      onSubmit={(get) =>
        void save.run(() => {
          const [deliveryAddress, city, state, zip] = ["street", "city", "state", "zip"].map((name) => get(name).trim());
          if (!deliveryAddress || !city || state.length !== 2 || !/^\d{5}$/.test(zip)) throw new Error("Enter the street, city, 2-letter state and 5-digit ZIP code.");
          return send("payroll_my_address_save", { p_address: { deliveryAddress, city, state: state.toUpperCase(), zip }, p_version: version });
        }, "Saved.")
      }
    >
      <Grid>
        <Field name="street" label="Street address" defaultValue={address?.deliveryAddress ?? ""} />
        <Field name="city" label="City" defaultValue={address?.city ?? ""} />
        <Field name="state" label="State (2 letters)" maxLength={2} defaultValue={address?.state ?? ""} />
        <Field name="zip" label="ZIP code" inputMode="numeric" maxLength={5} defaultValue={address?.zip ?? ""} />
      </Grid>
    </Form>
  );
}

function Details({ me, manager }: { me: string; manager: boolean }) {
  const twoStep = useTwoStep();
  const notices = useRead("notices", readNotices);
  const info = useRead("my-info", readStaffInfo);
  const tax = useRead(`tax:${me}`, readTax(me));
  const numbers = useRead("my-numbers", readNumbers(me));
  const banks = useRead("my-banks", readBanks(me));
  const deductions = useRead("my-deductions", readDeductions(me));
  const splits = useRead("my-splits", readSplits(me));
  const state = waiting("Your pay details", notices, info, tax, numbers, banks, deductions, splits);
  if (state) return state;
  const mine = info.data!.find((p) => p.staff_id === me);
  const ssn = numbers.data!.some((n) => n.staff_id === me && n.field === "SSN" && !n.erased);
  const newest = banks.data!.find((b) => b.staff_id === me);
  const inForce = deductions.data!.find((d) => d.staff_id === me && d.status === "IN_FORCE");
  const hasW4 = tax.data!.forms.some((f) => f.kind === "W4");
  const addressed = !!(mine?.first_name && mine?.address);
  const secure = !!twoStep.data?.passed;
  // The first thing still to do is the one left open.
  const first = !secure ? "" : !hasW4 ? "tax" : !ssn ? "ssn" : !newest ? "bank" : !addressed ? "address" : "";
  const unseen = notices.data!.filter((n) => !n.seen_at);
  return (
    <div className="max-w-3xl space-y-3">
      {unseen.length > 0 && <ul className="space-y-2">{unseen.map((n) => <NoticeRow key={n.id} notice={n} />)}</ul>}
      <Section title="1. Two-step sign-in" status={secure ? "Done" : "Needs setup"} done={secure} open={!secure}>
        {/* Once the sign-in is known to need its code, the strip above the page holds the one button. */}
        {secure ? <p className="text-sm">This sign-in has passed your code.</p> : twoStep.data ? <p className="text-sm">Use the button at the top of this page.</p> : <TwoStepPrompt />}
      </Section>
      <Section title="2. Tax forms (federal and Colorado)" status={hasW4 ? "Done" : "Needs setup"} done={hasW4} open={first === "tax"}>
        <p className="text-sm">The federal form is the W-4. Colorado's is the DR 0004; if you filled both, choose both.</p>
        <FormsOnFile forms={tax.data!.forms} />
        {/* Keyed on the saved forms, so the boxes start from what is now on file. */}
        <OwnTaxFormEntry key={tax.data!.forms.map((f) => f.id).join()} staffId={me} exemptFrom={exemptNow(tax.data!)} forms={tax.data!.forms} />
      </Section>
      <Section title="3. Social Security number" status={ssn ? "Done" : "Needs setup"} done={ssn} open={first === "ssn"}>
        <SsnForm staffId={me} numbers={numbers.data!} />
      </Section>
      <Section title="4. Bank account" status={newest ? bankState(newest) : "Paid by check"} done={newest?.status === "IN_USE"} open={first === "bank"}>
        <BankSection staffId={me} banks={banks.data!} own />
        <PaySplit staffId={me} banks={banks.data!} splits={splits.data!} own />
      </Section>
      <Section title="5. Name and mailing address" status={addressed ? "Done" : "Needs setup"} done={addressed} open={first === "address"}>
        <p className="break-words text-sm">
          {mine?.first_name ? [mine.first_name, mine.middle_name, mine.last_name, mine.suffix].filter(Boolean).join(" ") : "Name not entered yet."}
                  </p>
        <p className="text-sm text-muted-foreground">A pay manager enters your name. You can save your own mailing address.</p>
        {secure && <AddressForm key={mine?.version ?? 0} version={mine?.version ?? 0} address={mine?.address} />}
      </Section>
      <Section title="Regular deductions">
        <div className="text-sm">
          {inForce ? <DeductionLines lines={inForce.lines} /> : <p>None on file.</p>}
          {deductions.data!.filter((d) => d.staff_id === me && d.status === "UPCOMING").map((d) => (
            <div key={d.id} className="pt-2"><p className="font-medium">From {longDay(d.effective_from)}</p><DeductionLines lines={d.lines} /></div>
          ))}
        </div>
      </Section>
      {manager && (
        <Button asChild variant="outline">
          <Link to={paths.setup}>Payroll setup</Link>
        </Button>
      )}
    </div>
  );
}
