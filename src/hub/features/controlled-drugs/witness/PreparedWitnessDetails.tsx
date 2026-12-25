import { serializeEntryJson } from "../entry/codec.ts";
import { reviewEventLabels } from "../record-review/review-labels.ts";
import type { WitnessReply } from "./schema.ts";
import { BoulderTime } from "../BoulderTime";
import { channelLabels, custodyLabels, plainLabel, witnessBasisLabels } from "../labels.ts";
import { NamedReference, RecordDetails } from "../RecordDetails";
interface PreparedWitnessDetailsProps { readonly reply: WitnessReply }
export function PreparedWitnessDetails({ reply }: PreparedWitnessDetailsProps) {
  const p = reply.data.preparation;
  if (!p) return null;
  return <section className="min-w-0 space-y-4" aria-label="Exact prepared action for independent witness">
    <header><h3 className="break-words font-display text-xl">{p.frozen.catalog.name}</h3><p className="text-sm">{reviewEventLabels[reply.data.pointer.event_kind]} · counted in {p.frozen.catalog.unit}</p></header>
    <dl className="grid gap-3 break-words text-sm md:grid-cols-2">
      <div><dt className="font-medium">Recorder</dt><dd>{reply.data.recorder!.name}</dd></div>
      <div><dt className="font-medium">Basis</dt><dd>{witnessBasisLabels[p.context.basis.kind]}</dd></div>
      <div><dt className="font-medium">Recorder’s actual observation time</dt><dd>{p.context.basis.observed_at ? <BoulderTime at={p.context.basis.observed_at} /> : "No new physical observation for this entry"}</dd></div>
      <div><dt className="font-medium">Original preparation expires</dt><dd><BoulderTime at={p.expires_at} /></dd></div>
      <div className="md:col-span-2"><dt className="font-medium">Recorder’s note</dt><dd className="whitespace-pre-wrap">{p.context.basis.note ?? "No note in the preparation"}</dd></div>
    </dl>
    <section className="space-y-3" aria-label="Complete witness stock allocations"><h4 className="font-medium">Exact quantities and custody change</h4>
      {p.context.containers.length === 0 && <p className="text-sm">This entry uses no physical containers and moves no stock.</p>}
      {p.context.containers.map((container, index) => {
        const before = p.frozen.containers[index];
        return <article key={container.id} className="min-w-0 space-y-2 rounded-lg border p-3 text-sm">
          <h5 className="break-words font-medium">{container.create?.label ?? String(before.container?.label ?? "Captured container")}</h5>
          <dl className="grid gap-2 md:grid-cols-2"><div><dt className="font-medium">Before</dt><dd>{container.create ? "New container, not used before" : before.head ? plainLabel(custodyLabels, before.head.status) : "Earlier position not in this record"}<NamedReference kind="Location" id={before.head?.location_id} /><NamedReference kind="Custodian" id={before.head?.custodian_id} /></dd></div>
            <div><dt className="font-medium">After the recorder records it</dt><dd>{plainLabel(custodyLabels, container.after.status)}<NamedReference kind="Location" id={container.after.location_id} /><NamedReference kind="Custodian" id={container.after.custodian_id} /></dd></div></dl>
          <ul className="space-y-2">{container.lines.map((line, i) => {
            const lot = p.frozen.lots.find(value => value.id === line.lot_id)?.lot;
            return <li key={i} className="border-t pt-2"><p className="font-medium">Change {line.quantity_delta} {p.frozen.catalog.unit} · {channelLabels[line.channel]}</p><p className="break-words">Lot {lot ? String(lot.lot_number) : `number not in this record, ID ${line.lot_id}`}{lot && ` · expires ${String(lot.expires_on)}`}</p>
              <RecordDetails items={[{ label: "Lot ID", value: line.lot_id }, { label: "Dispense ID", value: line.dispense_id }, { label: "Return intake ID", value: line.intake_id }]} /></li>;
          })}</ul>
          <RecordDetails items={[{ label: "Container ID", value: container.id }]} />
        </article>;
      })}
    </section>
    <p className="text-sm">Attesting does not change stock or add a new observation. The recorder must separately execute this exact prepared action. Your attestation logging time is not a replacement physical observation time.</p>
    <RecordDetails items={[{ label: "Medication ID", value: p.frozen.catalog.id }, { label: "Recorder ID", value: reply.data.recorder!.id },
      { label: "Observation time (UTC)", value: p.context.basis.observed_at }, { label: "Preparation expires (UTC)", value: p.expires_at }]} />
    <details><summary className="cursor-pointer font-medium">Complete original action</summary><pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs">{serializeEntryJson(p.canonical_arguments, 2097152)}</pre></details>
    <details><summary className="cursor-pointer font-medium">Complete immutable preparation and frozen source records</summary><pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs">{serializeEntryJson(p, 4194304)}</pre></details>
  </section>;
}
