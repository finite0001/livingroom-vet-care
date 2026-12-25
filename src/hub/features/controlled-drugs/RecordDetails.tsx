import { ChevronRight } from "lucide-react";
import { loadOnRequestNote } from "./labels.ts";

interface RecordDetail { readonly label: string; readonly value: string | null | undefined }
interface RecordDetailsProps {
  readonly items: readonly RecordDetail[];
  /** Printed registers keep every reference on paper. */
  readonly open?: boolean;
}
/** Exact IDs and recorded UTC times, kept but closed. */
export function RecordDetails({ items, open = false }: RecordDetailsProps) {
  const shown = items.filter(item => item.value);
  if (!shown.length) return null;
  return <details className="group/record min-w-0 text-xs text-muted-foreground" open={open || undefined}>
    <summary className="flex min-h-11 cursor-pointer items-center gap-1 font-medium underline-offset-4 hover:underline"><ChevronRight className="h-3.5 w-3.5 shrink-0 group-open/record:rotate-90" aria-hidden="true" />Record details</summary>
    <dl className="space-y-1 pb-2">{shown.map((item, index) => <div key={index}><dt className="inline">{item.label}: </dt><dd className="inline break-all font-mono">{item.value}</dd></div>)}</dl>
  </details>;
}

interface NamedReferenceProps { readonly kind: string; readonly id: string | null | undefined; readonly name?: string | null }
/** A name when this record holds one; otherwise the exact ID, saying the name is missing. */
export function NamedReference({ kind, id, name }: NamedReferenceProps) {
  if (!id) return null;
  return <span className="block break-words">{kind}: {name || <>name not in this record, ID <span className="break-all font-mono text-xs">{id}</span></>}</span>;
}

/** Put beside a button that loads a list only when pressed. */
export function LoadOnRequestNote() {
  return <p className="text-xs text-muted-foreground">{loadOnRequestNote}</p>;
}
