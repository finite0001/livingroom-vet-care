import { useState } from "react";
import { z } from "zod";
import { save as send } from "./api";
import { Check, Field, Form, Grid, Select } from "./fields";
import { dollars, longDay, ownTaxSave, taxSave, todayInDenver, type TaxForm } from "./model";
import { useSave } from "./use-save";

const ownTaxAnswer = z.object({ effective_on: z.string() });
const filing = { SINGLE_OR_MFS: "Single or married filing separately", MARRIED_JOINT: "Married filing jointly", HEAD_OF_HOUSEHOLD: "Head of household" };

/** What is on file, in the words of the forms. */
export function formLines(form: TaxForm): string[] {
  const c = form.content as Record<string, string | number | boolean | null>;
  if (form.kind === "W4")
    return c.version === "2020_OR_LATER"
      ? [filing[c.filingStatus as keyof typeof filing], c.step2Checkbox ? "Step 2 box ticked" : "Step 2 box not ticked", `Step 3 $${dollars(c.step3CreditsCents as number)}`,
          `Step 4(a) $${dollars(c.step4aOtherIncomeCents as number)}`, `4(b) $${dollars(c.step4bDeductionsCents as number)}`, `4(c) $${dollars(c.step4cExtraCents as number)}`, ...(c.exempt ? ["Claims exempt"] : [])]
      : ["Older form", c.maritalStatus === "MARRIED" ? "Married" : "Single", `${c.allowances} allowances`, `Extra $${dollars(c.extraCents as number)}`, ...(c.exempt ? ["Claims exempt"] : [])];
  if (form.kind === "DR0004")
    return [`${c.formYear} form`, c.line2Blank ? "Line 2 left blank" : `Line 2: $${dollars(c.annualAllowanceCents as number)}`,
      ...(Number(c.formYear) >= 2027 ? [`Line 3 credit $${dollars(c.taxCreditAllowanceCents as number)}`] : []), `Extra $${dollars(c.extraCents as number)}`];
  return ["Some taxes do not apply"];
}

export function FormsOnFile({ forms }: { forms: TaxForm[] }) {
  if (!forms.length) return <p className="text-sm">No tax forms on file.</p>;
  return (
    <ul className="divide-y text-sm">
      {forms.map((f) => (
        <li key={f.id} className="py-2">
          <span className="font-medium">{f.kind === "W4" ? "Federal W-4" : f.kind === "DR0004" ? "Colorado DR 0004" : "Exemption"}</span>
          {` from ${longDay(f.effective_on)}`}
          {f.ended_on && `, ended ${longDay(f.ended_on)}`}
          <span className="block break-words text-muted-foreground">{formLines(f).join(" · ")}</span>
        </li>
      ))}
    </ul>
  );
}

function ColoradoFields({ own }: { own?: boolean }) {
  const thisYear = Number(todayInDenver().slice(0, 4));
  const [year, setYear] = useState(String(thisYear));
  const [line2, setLine2] = useState("");
  const years = Object.fromEntries(Array.from({ length: thisYear + 2 - 2022 }, (_, i) => [String(2022 + i), String(2022 + i)]));
  return (
    <fieldset className="space-y-3 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">Colorado form DR 0004</legend>
      <Select name="formYear" label="Year printed on the form" options={years} value={year} onChange={(e) => setYear(e.target.value)} />
      <div role="radiogroup" aria-label="Line 2, annual withholding allowance" className="space-y-1 text-sm">
        <p className="font-medium">Line 2, annual withholding allowance</p>
        <p className="text-muted-foreground">Blank and 0 are different. Pick what is on the form.</p>
        {(own ? [["BLANK", "I am leaving line 2 blank"], ["NUMBER", "I wrote a number (0 counts)"]] : [["BLANK", "They left line 2 blank"], ["NUMBER", "They wrote a number (0 counts)"]]).map(([value, label]) => (
          <label key={value} className="flex min-h-11 items-center gap-3">
            <input type="radio" name="line2" value={value} checked={line2 === value} onChange={() => setLine2(value)} className="h-5 w-5 shrink-0 accent-[hsl(var(--primary))]" />
            {label}
          </label>
        ))}
        {line2 === "NUMBER" && <Field name="allowance" label="The number on line 2 ($ a year)" inputMode="decimal" />}
      </div>
      <Grid>
        {Number(year) >= 2027 && <Field name="credit" label="Line 3, tax credit allowance ($ a year)" inputMode="decimal" help="Blank if they left it blank." />}
        <Field name="coExtra" label="Extra Colorado tax each paycheck ($)" inputMode="decimal" />
        {!own && <Field name="dr_signed_on" label="Date they signed it (optional)" type="date" />}
      </Grid>
    </fieldset>
  );
}

const whole = (kind: string) => kind === "W4" || kind === "BOTH";

/** Federal fields, the same whether a pay manager types them in or the person fills their own. */
function W4Fields({ older }: { older: boolean }) {
  if (older)
    return (
      <Grid>
        <Select name="maritalStatus" label="Marital status" options={{ SINGLE: "Single", MARRIED: "Married" }} />
        <Field name="allowances" label="Number of allowances" inputMode="numeric" />
        <Field name="extra" label="Extra federal tax each paycheck ($)" inputMode="decimal" />
      </Grid>
    );
  return (
    <>
      <Select name="filingStatus" label="Step 1(c) filing status" options={filing} />
      <Check name="step2" label="Step 2 box is ticked" />
      <p className="text-sm text-muted-foreground">Leave a box empty if it is empty on the form.</p>
      <Grid>
        <Field name="step3" label="Step 3 credits ($ a year)" inputMode="decimal" />
        <Field name="step4a" label="Step 4(a) other income ($ a year)" inputMode="decimal" />
        <Field name="step4b" label="Step 4(b) deductions ($ a year)" inputMode="decimal" />
        <Field name="step4c" label="Step 4(c) extra each paycheck ($)" inputMode="decimal" />
      </Grid>
    </>
  );
}

/** A person's own forms. They take effect from the date the database answers with. */
export function OwnTaxFormEntry({ staffId, exemptFrom, forms }: { staffId: string; exemptFrom: string[]; forms: TaxForm[] }) {
  const save = useSave();
  const [entry, setEntry] = useState(0);
  const [kind, setKind] = useState<"W4" | "BOTH" | "DR0004" | "NONE">("W4");
  const [federal, setFederal] = useState(false);
  const [colorado, setColorado] = useState(exemptFrom.includes("CO_SIT"));
  const [asked, setAsked] = useState(false);
  // A new claim, not one already on file, is read back before it is saved.
  const claiming = (whole(kind) && federal) || (colorado && !exemptFrom.includes("CO_SIT"));
  const hasColorado = forms.some((f) => f.kind === "DR0004" && !f.ended_on);
  return (
    <Form
      key={entry}
      save={save}
      button={claiming && asked ? "Yes, claim exempt" : "Save my form"}
      onSubmit={(get) => {
        if (claiming && !asked) return setAsked(true);
        void save
          .run(
            async (id) => ownTaxAnswer.parse(await send("payroll_tax_profile_save", { p_id: id, p_staff: staffId, p_data: ownTaxSave(get, kind, exemptFrom, todayInDenver()) })),
            (answer) => `Saved. Takes effect from ${longDay(answer.effective_on)}.`,
          )
          .then((ok) => {
            if (!ok) return;
            setAsked(false);
            setFederal(false);
            setEntry((n) => n + 1);
          });
      }}
    >
      <Select label="What are you changing?" placeholder={null} value={kind}
        onChange={(e) => { setKind(e.target.value as typeof kind); setAsked(false); }}
        options={{ W4: "Federal W-4", BOTH: "Federal W-4 and Colorado DR 0004", DR0004: "Colorado DR 0004 only", NONE: "Only my Colorado exemption" }} />
      {kind === "W4" && hasColorado && <p className="text-sm text-muted-foreground">A new W-4 ends your Colorado form. To keep a Colorado form, choose both and fill it in again.</p>}
      {whole(kind) && (
        <fieldset className="space-y-3 rounded-lg border p-3">
          <legend className="px-1 text-sm font-medium">Federal Form W-4</legend>
          <W4Fields older={false} />
          <Check name="exempt" label="Claim exempt from federal income tax" checked={federal} onChange={(e) => { setFederal(e.target.checked); setAsked(false); }} />
          <p className="text-sm text-muted-foreground">Exempt means no federal income tax is taken from your pay. It is only for people who owed none last year and expect to owe none this year. It lapses each February, so file a new one every year.</p>
        </fieldset>
      )}
      {(kind === "BOTH" || kind === "DR0004") && <ColoradoFields own />}
      <Check name="co_exempt" label="Claim exempt from Colorado withholding" checked={colorado} onChange={(e) => { setColorado(e.target.checked); setAsked(false); }} />
      <p className="text-sm text-muted-foreground">Exempt means no Colorado income tax is taken from your pay. If you owe tax anyway, you pay it when you file your return.</p>
      {claiming && asked && (
        <p role="status" className="rounded-lg border border-primary/40 p-3 text-sm font-medium">
          You are claiming exempt, so that tax will not be taken from your pay. If that is right, press "Yes, claim exempt".
        </p>
      )}
    </Form>
  );
}

export function TaxFormEntry({ staffId }: { staffId: string }) {
  const save = useSave();
  const [entry, setEntry] = useState(0);
  const [kind, setKind] = useState<"W4" | "BOTH" | "DR0004">("W4");
  const [older, setOlder] = useState(false);
  return (
    <Form
      key={entry}
      save={save}
      button="Save forms"
      onSubmit={(get) =>
        void save.run((id) => send("payroll_tax_profile_save", { p_id: id, p_staff: staffId, p_data: taxSave(get, kind, older) })).then((ok) => {
          if (!ok) return;
          setKind("W4");
          setOlder(false);
          setEntry((n) => n + 1);
        })
      }
    >
      <Grid>
        <Select label="What did they give you?" placeholder={null} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}
          options={{ W4: "Federal W-4", BOTH: "Federal W-4 and Colorado DR 0004", DR0004: "Colorado DR 0004 only" }} />
        <Field name="effective_on" label="Use it from" type="date" defaultValue={todayInDenver()} />
      </Grid>
      {kind === "W4" && <p className="text-sm text-muted-foreground">A new W-4 ends any Colorado form on file. If they gave a new Colorado form too, choose both.</p>}
      {kind !== "DR0004" && (
        <fieldset className="space-y-3 rounded-lg border p-3">
          <legend className="px-1 text-sm font-medium">Federal Form W-4</legend>
          <Check checked={older} onChange={(e) => setOlder(e.target.checked)} label="They gave an older form (2019 or earlier)" />
          <W4Fields older={older} />
          <Check name="exempt" label="They claim exempt" />
          <Field name="w4_signed_on" label="Date the W-4 was signed or received" type="date" />
        </fieldset>
      )}
      {kind !== "W4" && <ColoradoFields />}
    </Form>
  );
}
