import { Button } from "@/components/ui/button";
import { niceMoment } from "../due/dates";
import type { Payments } from "./model";

export type Answer = "" | "NOT_SENT" | "SENT";

/** The server's refusal to replace or cancel a file somebody already downloaded. */
export const HANDED_OUT = /not sent to the bank, then confirm/i;

const WORDS = {
  BANK_FILE: { ask: "Was it uploaded to the bank?", no: "It was not uploaded", yes: "It was uploaded, or I am not sure" },
  CHECKS: { ask: "Was any check from it written or handed out?", no: "None was written or handed out", yes: "Yes, or I am not sure" },
};

interface HandedOutProps {
  kind: keyof typeof WORDS;
  handouts: Payments["files"][number]["handouts"];
  answer: Answer;
  onAnswer: (answer: Answer) => void;
}

/** A downloaded file may already be at the bank: say who has it and ask, before another is made or it is cancelled. */
export function HandedOut({ kind, handouts, answer, onAnswer }: HandedOutProps) {
  const words = WORDS[kind];
  return (
    <div role="group" aria-label={words.ask} className="w-full basis-full space-y-2 rounded-lg border border-warning p-3 text-sm">
      {handouts?.length ? (
        <ul>
          {handouts.map((h) => (
            <li key={h.handed_at}>
              Downloaded by {h.handed_to ?? "a pay manager"} on {niceMoment(h.handed_at)}.
            </li>
          ))}
        </ul>
      ) : (
        <p>This file was already downloaded.</p>
      )}
      <p className="font-medium">{words.ask}</p>
      <div className="flex flex-wrap gap-2">
        {([["NOT_SENT", words.no], ["SENT", words.yes]] as const).map(([value, label]) => (
          <Button key={value} type="button" variant={answer === value ? "default" : "outline"} aria-pressed={answer === value} className="h-auto whitespace-normal py-2" onClick={() => onAnswer(value)}>
            {label}
          </Button>
        ))}
      </div>
      {answer === "SENT" && (
        <p role="alert">Do not cancel it or make another: people could be paid twice. Check at the bank, then mark this one as done under "When it is done".</p>
      )}
    </div>
  );
}
