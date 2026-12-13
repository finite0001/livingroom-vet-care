import { useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowRight, Clock3, LockKeyhole, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { practice } from "@/config/practice";
import type { Verification } from "../../supabase/functions/prescription-verification/contract.ts";
import type { PrescriptionVerificationAccess } from "./PrescriptionVerificationAccess";

interface PageProps {
  access: PrescriptionVerificationAccess;
}

const denver = new Intl.DateTimeFormat("en-US", {
  timeZone: practice.timezone, month: "short", day: "numeric", year: "numeric",
  hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
});

function timestamp(value: string) {
  return <time dateTime={value}>{denver.format(Date.parse(value))}</time>;
}

export default function PrescriptionVerificationPage({ access }: PageProps) {
  const state = useSyncExternalStore(access.subscribe, access.getSnapshot);
  const record = typeof state === "object" ? state : null;
  return (
    <main className="min-h-screen bg-background px-4 py-6 text-foreground md:py-12 print:hidden">
      <div className={record ? "mx-auto max-w-4xl" : "mx-auto max-w-lg md:pt-8"}>
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img src="/brand/living-room-vet-mark.svg" alt="" width="60" height="42" referrerPolicy="no-referrer" />
            <div>
              <p className="font-display text-lg font-bold">{practice.name}</p>
              <p className="text-sm text-muted-foreground">Pharmacist verification</p>
            </div>
          </div>
          {record && <Button variant="outline" onClick={access.retire} className="px-3">
            <X aria-hidden="true" /> Close record
          </Button>}
        </header>
        {record ? <Comparison record={record} /> : (
          <section className="rounded-2xl border bg-card p-5 shadow-card md:p-8">
            {state === "entry" ? <CodeEntry access={access} /> :
              state === "checking" ? <p role="status">Checking the practice record…</p> :
                <div role={state === "closed" ? "status" : "alert"} className="space-y-3">
                  <h1 className="font-display text-2xl">
                    {state === "closed" ? "Private session closed" : "Verification unavailable"}
                  </h1>
                  <p>Scan the QR code on the original prescription again to start a new check.</p>
                  <p>If you can’t verify the prescription, contact the practice using an independently confirmed number.</p>
                </div>}
          </section>
        )}
        <footer className="mt-5 flex items-start gap-2 text-sm text-muted-foreground">
          <LockKeyhole aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
          {record ? "This record closes after two minutes or when you leave this tab." :
            "For pharmacy use only. Keep the QR code and printed number private."}
        </footer>
      </div>
    </main>
  );
}

function CodeEntry({ access }: PageProps) {
  const [value, setValue] = useState("");
  const valid = /^\d{5}[ -]?\d{5}$/.test(value);
  return (
    <form autoComplete="off" onSubmit={event => {
      event.preventDefault();
      if (valid) void access.verify(value.replace(/[ -]/, ""));
    }}>
      <h1 className="font-display text-2xl md:text-3xl">Verify a prescription</h1>
      <p id="code-hint" className="mt-3 text-muted-foreground">
        Enter the 10 digits printed beside the QR code on the original prescription. Include any leading zeros.
      </p>
      <label htmlFor="verification-code" className="mb-2 mt-6 block text-sm font-semibold">Verification code</label>
      <Input id="verification-code" type="text" inputMode="numeric" autoComplete="off" spellCheck={false}
        aria-describedby="code-hint" required value={value} placeholder="00000 00000"
        className="h-14 bg-background text-center font-mono text-xl tracking-widest md:text-2xl"
        onChange={event => setValue(event.target.value.replace(/^(\d{5})(?:\s+|-)?(\d{1,5})$/, "$1 $2"))} />
      <Button type="submit" disabled={!valid} className="mt-5 min-h-12 w-full text-base">
        Check prescription <ArrowRight aria-hidden="true" />
      </Button>
      <p className="mt-5 border-t pt-4 text-sm text-muted-foreground">
        The practice records each successful check. A match does not authorize dispensing.
      </p>
    </form>
  );
}

interface FieldProps {
  label: string;
  children: ReactNode;
}
function Field({ label, children }: FieldProps) {
  return <div className="min-w-0">
    <dt className="text-sm text-muted-foreground">{label}</dt>
    <dd className="mt-0.5 whitespace-pre-wrap font-semibold [overflow-wrap:anywhere]">{children}</dd>
  </div>;
}

interface ComparisonProps { record: Verification }

function Comparison({ record }: ComparisonProps) {
  const prior = record.prior_checks;
  return <article aria-labelledby="comparison-heading" className="space-y-4">
    <div>
      <h1 id="comparison-heading" className="font-display text-2xl md:text-3xl">Compare with the original</h1>
      <p role="status" className="mt-2 flex items-start gap-2 font-semibold">
        <Clock3 aria-hidden="true" size={18} className="mt-0.5 shrink-0 text-sage-dark" />
        <span>Active when checked on {timestamp(record.checked_at)}</span>
      </p>
    </div>
    {prior > 0 && <div role="alert" className="flex gap-3 rounded-lg border border-warning/50 bg-warning/10 p-4">
      <TriangleAlert aria-hidden="true" className="shrink-0 text-warning" />
      <div>
        <p className="font-bold">{prior} previous {prior === 1 ? "check" : "checks"} of this QR code</p>
        <p className="mt-1 text-sm">Check for a duplicate. Contact the practice independently if a previous check is unexpected.</p>
      </div>
    </div>}
    <p className="text-sm leading-relaxed">
      Compare each detail below and check the original handwritten signature. Look for alterations or copies.
      This check confirms the practice record only at the time shown. It cannot confirm a fill or authorize dispensing.
    </p>
    <div className="divide-y rounded-2xl border bg-card shadow-card">
      <section className="space-y-4 p-5 md:p-6">
        <h2 className="font-display text-lg text-primary">Prescription</h2>
        <dl className="grid grid-cols-2 gap-4 md:grid-cols-3">
          <Field label="Patient">{record.patient_name}</Field>
          <Field label="Species">{record.species}</Field>
          <Field label="Owner">{record.owner_name}</Field>
          <Field label="Medication">{record.medication}</Field>
          <Field label="Strength">{record.strength}</Field>
          <Field label="Form">{record.form}</Field>
          <Field label="Route">{record.route}</Field>
          <Field label="Quantity per fill">{record.quantity_per_fill} {record.unit}</Field>
          <Field label="Refills authorized">{record.refills_authorized}</Field>
        </dl>
        <dl className="rounded-md bg-muted/60 p-3">
          <Field label="Directions as signed">{record.directions}</Field>
        </dl>
      </section>
      <section className="space-y-4 p-5 md:p-6">
        <h2 className="font-display text-lg text-primary">Prescriber and dates</h2>
        <dl className="grid gap-4 sm:grid-cols-2 md:grid-cols-3">
          <Field label="Prescriber">{record.prescriber_name}</Field>
          <Field label="License">{record.license_state} {record.license_number}</Field>
          <Field label="Practice">{record.practice_name}{"\n"}{record.practice_phone}</Field>
          <Field label="Order reference (first 8 characters)">{record.reference}</Field>
          <Field label="Seal ID">{record.seal_reference.toUpperCase()}</Field>
          <Field label="Valid from">{record.starts_on}</Field>
          <Field label="Valid through">{record.expires_on}</Field>
          <Field label="Signed in chart">{timestamp(record.signed_at)}</Field>
          <Field label="QR code issued">{timestamp(record.issued_at)}</Field>
          <Field label="Previous checks">{prior}</Field>
        </dl>
      </section>
    </div>
    <p className="text-sm">If any detail differs, contact the practice using an independently confirmed number.</p>
  </article>;
}
