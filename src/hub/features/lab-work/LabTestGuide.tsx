import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hub/contexts/auth-context";
import { useUnsavedChanges } from "../clinical/use-unsaved-changes";
import type { Procedure } from "../procedures/api";
import { openingLabs } from "../scheduling/procedure-services";
import { listMappings, mappingFields, reviewMapping, type LabMapping, type MappingFields } from "./test-mapping";

interface LabTestGuideProps {
  procedures: Procedure[];
}
const selectClass = "min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm";
const fieldLabels = [
  ["code", "Test code", 80],
  ["test_name", "Exact test or panel name", 160],
  ["specimen_reference", "Specimen and handling reference", 500],
  ["turnaround", "Expected turnaround", 200],
  ["components", "Included tests or components", 1000],
  ["billing_note", "Billing scope and exclusions", 500],
  ["review_note", "Review note", 500],
] as const;

export function MappingSummary({ mapping }: { mapping: LabMapping }) {
  return <div className="space-y-1 break-words rounded-md border p-3 text-sm">
    <p className="font-medium">{mapping.route === "antech" ? "Antech send-out" : "In-house"} · {mapping.code} · {mapping.test_name}</p>
    <p>{mapping.species === "both" ? "Dog and cat" : mapping.species} · revision {mapping.revision} · {mapping.active ? "Reviewed" : "Retired"}</p>
    <dl className="grid gap-2 md:grid-cols-2">
      {fieldLabels.slice(2,6).map(([key, label]) => <div key={key}>
        <dt className="text-muted-foreground">{label}</dt><dd>{mapping[key]}</dd>
      </div>)}
    </dl>
  </div>;
}

interface MappingReviewProps {
  actor: string;
  item: Procedure;
  prior?: LabMapping;
  route: MappingFields["route"];
  species: MappingFields["species"];
  onDone: () => void;
}
function MappingReview({ actor, item, prior, route, species, onDone }: MappingReviewProps) {
  const id = useRef(crypto.randomUUID());
  const cache = useQueryClient();
  const [draft, setDraft] = useState<MappingFields>({
    route, species, active: true, code: prior?.code ?? "", test_name: prior?.test_name ?? "",
    specimen_reference: prior?.specimen_reference ?? "", turnaround: prior?.turnaround ?? "",
    components: prior?.components ?? "", billing_note: prior?.billing_note ?? "", review_note: "",
  });
  const [attest, setAttest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const guard = useUnsavedChanges(true, "Leave without saving this laboratory test review?");
  async function save() {
    if (busy || !attest) return;
    setBusy(true);
    setError(false);
    try {
      await reviewMapping(actor, id.current, item, prior, draft, attest);
      await cache.invalidateQueries({ queryKey: ["lab-test-mappings"] });
      onDone();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <fieldset disabled={busy} className="space-y-3 rounded-md border p-3 text-sm">
      <legend className="px-1 font-medium">Review {item.name} · {route === "antech" ? "Antech" : "In-house"}</legend>
      <div className="grid gap-3 md:grid-cols-2">
        {fieldLabels.map(([key, label, max]) => <div key={key} className="space-y-1">
          <Label htmlFor={`test-mapping-${key}`}>{label}</Label>
          <Input id={`test-mapping-${key}`} value={draft[key]} maxLength={max} required
            onChange={(event) => { setAttest(false); setDraft({ ...draft, [key]: event.target.value }); }} />
        </div>)}
      </div>
      {prior?.active && <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={!draft.active}
          onChange={(e) => { setAttest(false); setDraft({ ...draft, active: !e.target.checked }); }} />
        Retire this mapping for new orders
      </label>}
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
        I reviewed the test code, species, handling reference, components and billing scope.
      </label>
      {error && <p role="alert">Save unconfirmed. Retry unchanged or reload to check the current revision.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!attest || !mappingFields.safeParse(draft).success}
          onClick={() => void save()}>{busy ? "Saving…" : "Save reviewed test"}</Button>
        <Button type="button" variant="outline" onClick={onDone}>Discard review</Button>
      </div>
    </fieldset>
    {guard}
  </>;
}

export function LabTestGuide({ procedures }: LabTestGuideProps) {
  const { session, hasRole } = useAuth();
  const actor = session?.user.id;
  const [open, setOpen] = useState(false);
  const [procedureId, setProcedureId] = useState("");
  const [route, setRoute] = useState<MappingFields["route"]>("antech");
  const [species, setSpecies] = useState<MappingFields["species"]>("both");
  const [review, setReview] = useState<MappingReviewProps | null>(null);
  const labs = procedures.filter((p) => p.category === "diagnostics" && p.subcategory === "laboratory" && p.provided);
  const item = labs.find((p) => p.id === procedureId);
  const mappings = useQuery({
    queryKey: ["lab-test-mappings", actor, "catalog"],
    queryFn: () => listMappings(actor!),
    enabled: Boolean(actor && open), retry: false,
  });
  const prior = mappings.data?.find((m) => m.procedure_id === item?.id && m.route === route && m.species === species);
  const choice = item?.name === "Complete Blood Count (CBC)" ? "CBC" : item?.name ?? "";
  const guide = "https://www.antechdiagnostics.com/test-guide/?post_type=test&test-country=united-states&test-search=" + encodeURIComponent(choice);
  return <details className="min-w-0 rounded-lg border bg-card p-4" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">Laboratory test guide · Antech and in-house</summary>
    <div className="mt-3 space-y-3 text-sm">
      <p className="text-muted-foreground">Map an offered procedure to a manual test. Staff can select the reviewed version in Lab work. No order is sent to a lab and no charge is added.</p>
      <fieldset disabled={Boolean(review)} className="grid gap-3 md:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor="guide-procedure">Laboratory procedure</Label>
          <select id="guide-procedure" className={selectClass} value={procedureId} onChange={(e) => {
            setProcedureId(e.target.value);
            setSpecies(labs.find((p) => p.id === e.target.value)?.species ?? "both");
          }}>
            <option value="">Choose a procedure</option>
            {[true,false].map((first) => <optgroup key={String(first)} label={first ? "Opening shortlist" : "Other laboratory procedures"}>
              {labs.filter((p) => openingLabs.includes(p.name) === first).map((p) =>
                <option key={p.id} value={p.id}>{p.name}</option>)}
            </optgroup>)}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="guide-route">Testing location</Label>
          <select id="guide-route" className={selectClass} value={route} onChange={(e) => setRoute(e.target.value as MappingFields["route"])}>
            <option value="antech">Antech send-out</option><option value="in_house">In-house</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="guide-species">Applicable species</Label>
          <select id="guide-species" className={selectClass} value={species}
            disabled={!item || item.species !== "both"} onChange={(e) => setSpecies(e.target.value as MappingFields["species"])}>
            <option value="both">Dog and cat</option><option value="dog">Dog only</option><option value="cat">Cat only</option>
          </select>
        </div>
      </fieldset>
      {route === "antech" && <div>
        <a className="inline-flex min-h-11 items-center text-primary underline" target="_blank" rel="noopener noreferrer"
          href={guide}>Open Antech U.S. Test Guide</a>
        {choice === "CBC" && <p>Check T330 against the current guide and any panels that include a CBC before choosing a code.</p>}
      </div>}
      {mappings.isError ? <p role="alert">Could not load test reviews. <Button type="button" variant="outline" onClick={() => void mappings.refetch()}>Retry</Button></p>
        : item && mappings.isSuccess && <>
          {prior ? <>
            <MappingSummary mapping={prior} />
            {prior.procedure_version !== item.version && <p role="status">The procedure changed. Review this test again before ordering.</p>}
          </> : <p>No test reviewed for this procedure, location and species.</p>}
          {!review && actor && (hasRole("DVM") || hasRole("ADMIN")) &&
            <Button type="button" variant="outline" onClick={() => setReview({
              actor, prior, item, species, route, onDone: () => setReview(null),
            })}>Review test mapping</Button>}
        </>}
      {review && actor === review.actor && <MappingReview {...review} />}
    </div>
  </details>;
}
