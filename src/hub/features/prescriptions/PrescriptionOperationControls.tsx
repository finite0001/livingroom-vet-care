import { Button } from "@/components/ui/button";
import { RecordDetails } from "../controlled-drugs/RecordDetails";
import { saveWords } from "./labels";
import type { PrescriptionOperationState } from "./prescription-state";
interface Props {
  state: PrescriptionOperationState;
  error: string;
  notice: string;
  commitLabel: string;
  reviewConfirmed: boolean;
  onCommit: () => Promise<void>;
  onRecover: () => Promise<void>;
  onDiscard: () => void;
}
export function PrescriptionOperationControls({ state, error, notice, commitLabel, reviewConfirmed, onCommit, onRecover, onDiscard }: Props) {
  return <div className="space-y-3">
    {error && <p role="alert" className="text-sm text-clinical-alert">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {state.operation && <RecordDetails items={[{ label: "Save reference", value: state.operation.id }]} />}
    {state.phase === "review" && <div className="flex flex-wrap gap-2"><Button type="button" disabled={!reviewConfirmed} onClick={() => void onCommit()}>{commitLabel}</Button><Button type="button" variant="outline" onClick={onDiscard}>Return to editing</Button></div>}
    {["committing", "recovering"].includes(state.phase) && <p role="status">{state.phase === "committing" ? saveWords.saving : saveWords.checking}</p>}
    {["uncertain", "retryable"].includes(state.phase) && <>
      <p className="text-sm">{saveWords.keepWaiting}</p>
      <div className="flex flex-wrap gap-2"><Button type="button" variant={state.phase === "uncertain" ? "default" : "outline"} onClick={() => void onRecover()}>{saveWords.checkSaved}</Button>{state.phase === "retryable" && <Button type="button" onClick={() => void onCommit()}>{saveWords.sendAgain}</Button>}</div>
    </>}
  </div>;
}
