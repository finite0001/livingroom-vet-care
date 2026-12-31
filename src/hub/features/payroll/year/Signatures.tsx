import { Button } from "@/components/ui/button";
import { Result } from "../setup/fields";
import { useSave } from "../setup/use-save";
import { niceDate } from "../due/dates";
import { signYear } from "./api";
import type { YearView } from "./model";

const role = { CLINIC: "Clinic", OUTSIDE_ACCOUNTANT: "Accountant" };
const voided: Record<string, string> = {
  UPDATED_LATER: "a value was marked as changed afterwards",
  PROBLEM_LATER: "a problem was recorded afterwards",
  NEWER_TABLES: "the tax numbers changed afterwards",
};

export function Signatures({ view }: { view: YearView }) {
  return (
    <>
      {view.signed.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nobody has signed yet.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {view.signed.map((s, i) => (
            <li key={i} className="break-words">
              <strong className="font-medium">{s.name}</strong> ({role[s.role]}) signed on {niceDate(s.signedOn)}. Tax numbers {s.tablesVersion}.
            </li>
          ))}
        </ul>
      )}
      {view.voided.map((s, i) => (
        <p key={i} className="break-words text-sm text-muted-foreground">
          {s.name} signed on {niceDate(s.signedOn)} (tables {s.tablesVersion}). It no longer counts: {voided[s.reason] ?? "something changed afterwards"}.
        </p>
      ))}
    </>
  );
}

/** The button, or the exact reason it cannot be pressed. */
export function SignOff({ view }: { view: YearView }) {
  const save = useSave();
  if (view.ready) return <p className="text-sm font-medium text-success">Two people signed. Nothing else to do.</p>;
  return (
    <div className="space-y-2">
      <p className="text-sm">Signing means you agree that {view.year} pay will use the right tax numbers.</p>
      {view.signBlock && <p id={`sign-why-${view.year}`} className="text-sm text-muted-foreground">{view.signBlock}</p>}
      <Result save={save} />
      <Button
        type="button"
        className="min-h-11"
        disabled={save.pending || view.signBlock !== null}
        aria-describedby={view.signBlock ? `sign-why-${view.year}` : undefined}
        onClick={() => void save.run((id) => signYear(id, view.year), "Signed.")}
      >
        {save.pending ? "Signing…" : `Sign off ${view.year}`}
      </Button>
    </div>
  );
}
