import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { answerSendBack, sendBack } from "./api";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { errorText, unreadable } from "../errors";
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";
import { fixFor, laterRunIn, ROUTES, PayrollRefusal, type SentBack } from "./model";
import { LaterRun } from "./LaterRun";
import { YearFixLink } from "../year/Entry";
import { refusedYear } from "../year/model";

/** One request id per save: kept after a failure so a retry is the same request, renewed after success. */
export function useSave() {
  const cache = useQueryClient();
  const [id, setId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** True when the save was confirmed. */
  async function run(action: (requestId: string) => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action(id);
      setId(crypto.randomUUID());
      await refreshStaffFacts(cache);
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { run, busy, error };
}

function FixLink({ code, message, about }: { code: string; message: string; about?: string | null }) {
  if (refusedYear(message)) return <YearFixLink message={message} />;
  const fix = fixFor(code, message);
  if (!fix) return null;
  return (
    <Button asChild variant="outline"><Link to={fix.to === ROUTES.people && about ? `${fix.to}?person=${about}` : fix.to}>
      {fix.label}
    </Link></Button>
  );
}

export function ProblemList({ items }: { items: { code: string; message: string; about?: string | null }[] }) {
  return (
    <ul className="space-y-2">
      {items.map((p, i) => (
        <li key={`${p.code}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3 text-sm">
          <span className="min-w-0 flex-1 basis-56">{p.message}</span>
          <FixLink code={p.code} message={p.message} about={p.about} />
        </li>
      ))}
    </ul>
  );
}

/** The totals moved since this was worked out: read them again. A saved run is made again from More pay options. */
function CalculateAgain() {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return (
    <div className="space-y-2">
      <p>What this contractor has been paid this year, counting payments approved but not sent, changes the tax held back.</p>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          if (pathname === ROUTES.more) return void cache.invalidateQueries({ queryKey: ["workforce", "more-pay"] });
          cache.removeQueries({ queryKey: ["workforce", "more-pay"] });
          navigate(ROUTES.more);
        }}
      >
        Calculate again
      </Button>
    </div>
  );
}

/** A refusal as the sentence the server returned, with a link to the fix. */
export function Refused({ error, onRetry, label = "This" }: { error: unknown; onRetry?: () => void; label?: string }) {
  const { runId } = useParams();
  if (!error) return null;
  const message = errorText(error);
  if (onRetry && unreadable(error)) return <LoadErrorState compact label={label} detail={message} onRetry={onRetry} />;
  const code = error instanceof PayrollRefusal ? error.code : "";
  const later = laterRunIn(message);
  // The server's and the database's refusals for a day in another year than the payday.
  const wrongYear = !!runId && /cannot be recorded as paid in|were handed over in/.test(message);
  return (
    <div role="alert" className="space-y-2 rounded-lg border border-destructive/40 p-3 text-sm">
      <p className="flex flex-wrap gap-x-3">
        <span>{message}</span>
        <FixLink code={code} message={message} />
      </p>
      {(code === "WITHHOLDING_DIFFERS" || /(needs|does not need) backup withholding/.test(message)) && <CalculateAgain />}
      {later && <LaterRun {...later} />}
      {wrongYear && (
        <Link className="inline-flex min-h-11 items-center underline" to={`${ROUTES.run(runId!)}?reverse=1`}>
          Reverse this payment
        </Link>
      )}
      {error instanceof PayrollRefusal && error.problems.length > 0 && <ProblemList items={error.problems} />}
    </div>
  );
}

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4">
      <h2 className="font-display text-lg">{title}</h2>
      {children}
    </section>
  );
}

/** Only the people who will be paid some other way than was asked, or not by deposit, with why. */
export function PayMethods({ methods }: { methods?: { staff_id?: string; name?: string | null; method?: string; reason?: string | null }[] }) {
  const differs = methods?.filter((m) => m.reason) ?? [];
  if (!differs.length) return null;
  return (
    <ul aria-label="How people will be paid" className="space-y-1 rounded-lg border border-warning/50 p-3 text-sm">
      {differs.map((m) => (
        <li key={m.staff_id}>
          <span className="font-medium">{m.name ?? "Staff"}:</span> {m.reason}
        </li>
      ))}
    </ul>
  );
}

export function Amounts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="min-w-0 break-words text-muted-foreground">{label}</dt>
          <dd className="text-right tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ReasonForm({ label, button, onSubmit }: { label: string; button: string; onSubmit: (id: string, text: string) => Promise<unknown> }) {
  const save = useSave();
  const [text, setText] = useState("");
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save.run((id) => onSubmit(id, text.trim()));
      }}
    >
      <label className="min-w-0 flex-1 basis-56 space-y-1 text-sm">
        <span>{label}</span>
        <Input required maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <Button type="submit" variant="outline" disabled={save.busy}>
        {button}
      </Button>
      <div className="basis-full">
        <Refused error={save.error} />
      </div>
    </form>
  );
}

/** The second person's other answer: return it with a reason. */
export function SendBack({ runId, kind, onDone }: { runId: string; kind: "RUN" | "PAYMENTS"; onDone: () => void }) {
  return (
    <ReasonForm
      label="Or say what to correct (no account or Social Security numbers)"
      button="Send back"
      onSubmit={async (id, reason) => {
        await sendBack(id, runId, kind, reason);
        onDone();
      }}
    />
  );
}

/** Why it came back. Payments wait for a pay manager's answer; a payroll is answered by saving it again. */
export function SentBackNotice({ note, kind, onDone }: { note: SentBack; kind: "RUN" | "PAYMENTS"; onDone: () => void }) {
  if (note.answer !== null) return null;
  return (
    <div role="status" className="space-y-2 rounded-lg border border-warning p-3 text-sm">
      <p className="break-words">
        <span className="font-medium">Sent back by {note.sent_by ?? "the second person"}:</span> {note.reason}
      </p>
      {kind === "RUN" ? (
        <p>Correct it and save it again. It then comes back for approval.</p>
      ) : (
        <ReasonForm
          label="What did you correct or check?"
          button="Answer and ask again"
          onSubmit={async (_id, text) => {
            await answerSendBack(note.id, text);
            onDone();
          }}
        />
      )}
    </div>
  );
}
