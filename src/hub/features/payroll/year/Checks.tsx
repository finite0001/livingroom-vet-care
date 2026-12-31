import { useId, useState, type FormEvent } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { niceDate } from "../due/dates";
import { plain } from "../words";
import { Result } from "../setup/fields";
import { useSave } from "../setup/use-save";
import { closeFinding, saveReview } from "./api";
import type { YearView } from "./model";

export function Official({ url, name }: { url: string; name: string }) {
  return (
    <a className="inline-flex min-h-11 items-center gap-1 text-sm underline" href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open the official page for ${name}`}>
      Official page <ExternalLink className="h-4 w-4" aria-hidden />
    </a>
  );
}

function NoteForm({ label, hint, button, pending, onSend }: { label: string; hint: string; button: string; pending: boolean; onSend: (note: string) => void }) {
  const id = useId();
  const [note, setNote] = useState("");
  return (
    <form
      className="space-y-2"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (note.trim()) onSend(note.trim());
      }}
    >
      <label htmlFor={id} className="block text-sm font-medium">{label}</label>
      <Input id={id} value={note} maxLength={500} autoComplete="off" required onChange={(e) => setNote(e.target.value)} aria-describedby={`${id}-hint`} />
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">{hint}</p>
      <Button type="submit" disabled={pending || !note.trim()}>{pending ? "Saving…" : button}</Button>
    </form>
  );
}

/** What to send to whoever maintains the system. */
function Report({ name, url, note }: { name: string; url: string; note: string }) {
  const [copied, setCopied] = useState("");
  return (
    <div className="space-y-2 rounded-lg border border-warning p-3 text-sm">
      <p role="status">Saved. This is now on the Payroll page's waiting list and blocks signing until it is fixed.</p>
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          void navigator.clipboard.writeText(`${name}\n${url}\n${note}`).then(
            () => setCopied("Copied."),
            () => setCopied("Could not copy. Select the name, link and note above."),
          )
        }
      >
        Copy details
      </Button>
      {copied && <p>{copied}</p>}
    </div>
  );
}

const said = { UNCHANGED: "Still correct", UPDATED: "Changed", PROBLEM: "Could not tell" };

export function CheckRow({ view, check }: { view: YearView; check: YearView["checked"][number] }) {
  const save = useSave();
  const [asking, setAsking] = useState<"UPDATED" | "PROBLEM" | null>(null);
  async function send(result: "UNCHANGED" | "UPDATED" | "PROBLEM", note?: string) {
    const ok = await save.run((id) => saveReview(id, { key: check.key, year: view.year, result, tables_version: view.version!, ...(note ? { note } : {}) }));
    if (ok) setAsking(null);
  }
  const ask = (result: "UPDATED" | "PROBLEM") => (
    <Button type="button" variant="outline" aria-expanded={asking === result} disabled={save.pending} onClick={() => setAsking(asking === result ? null : result)}>
      {result === "UPDATED" ? "It changed" : "I can't tell"}
    </Button>
  );
  return (
    <li className="min-w-0 space-y-2 p-4" aria-label={check.name}>
      <p className="break-words font-medium">{check.name}</p>
      {check.value === "See source" ? (
        <p className="break-words text-sm">
          There is no single number to compare. On the official page, look for any change to “{check.name}” for {view.year}.
        </p>
      ) : (
        <p className="break-words text-sm">The system uses: {plain(check.value)}</p>
      )}
      <Official url={check.sourceUrl} name={check.name} />
      {check.review && (
        <p className="break-words text-sm text-muted-foreground">
          {said[check.review.result]}, {check.review.by}, {niceDate(check.review.on)}.{check.review.note && ` “${check.review.note}”`}
          {check.todo && ` ${plain(check.todo)}`}
        </p>
      )}
      {view.tables && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={save.pending} onClick={() => void send("UNCHANGED")}>Still correct</Button>
          {ask("UPDATED")}
          {ask("PROBLEM")}
        </div>
      )}
      {(check.review?.result === "UPDATED" || check.review?.result === "PROBLEM") && !check.done && <Report name={check.name} url={check.sourceUrl} note={check.review.note ?? ""} />}
      {asking && (
        <NoteForm
          key={asking}
          label={asking === "UPDATED" ? "What changed? (one line)" : "What is unclear? (one line)"}
          hint="Saving this changes no numbers. It stops this year from being signed until someone fixes it."
          button="Save note"
          pending={save.pending}
          onSend={(note) => void send(asking, note)}
        />
      )}
      <Result save={save} />
    </li>
  );
}

const seen = {
  NEW_YEAR_PUBLISHED: "A new year's publication appeared.",
  TEXT_CHANGED: "The official page changed.",
  CANNOT_CHECK: "The automatic check could not read the page.",
};

export function FindingRow({ finding }: { finding: YearView["findings"][number] }) {
  const save = useSave();
  const [dismissing, setDismissing] = useState(false);
  return (
    <li className="min-w-0 space-y-2 p-4" aria-label={finding.name}>
      <p className="break-words font-medium">{finding.name}</p>
      <p className="text-sm">{seen[finding.kind]} Seen {niceDate(finding.seenOn)}.</p>
      {finding.excerpt && <blockquote className="border-l-2 pl-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">{finding.excerpt}</blockquote>}
      {finding.url && <Official url={finding.url} name={finding.name} />}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={save.pending} onClick={() => void save.run(() => closeFinding(finding.id, "REVIEWED", ""))}>Reviewed</Button>
        <Button type="button" variant="outline" aria-expanded={dismissing} disabled={save.pending} onClick={() => setDismissing(!dismissing)}>Dismiss</Button>
      </div>
      {dismissing && (
        <NoteForm label="Why can this be dismissed?" hint="It stays on record with your name." button="Dismiss it" pending={save.pending} onSend={(reason) => void save.run(() => closeFinding(finding.id, "DISMISSED", reason))} />
      )}
      <Result save={save} />
    </li>
  );
}
