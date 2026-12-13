import { useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { procedureCategoryLabels, procedureCategoryOrder } from "../procedures/api";
import { AssignmentChoices } from "./AssignmentChoices";
import { AssignmentHistory } from "./AssignmentHistory";
import { sectionKinds, sectionLabels, sectionName } from "./helpers";
import type { FormLibrary, FormProcedure } from "./model";

interface Props {
  library: FormLibrary;
  initialProcedureId?: string;
  onDirtyChange: (dirty: boolean) => void;
  onOpenWording?: () => void;
  onOpenVisits?: () => void;
  stale?: boolean;
}

interface Assignment {
  library: FormLibrary;
  procedures: FormProcedure[];
}

const species = { both: "Dogs and cats", dog: "Dogs", cat: "Cats" };
const selectClass = "block h-11 w-full min-w-0 truncate rounded-md border bg-background px-2 text-sm";

function statusFor(row: FormProcedure) {
  if (!row.provided) return "Not offered";
  if (!row.revision) return "No form";
  return row.procedure_version === row.version ? "Assigned" : "Needs review";
}

function sectionSummary(library: FormLibrary, row: FormProcedure) {
  return sectionKinds.flatMap(kind => {
    const ref = row[kind];
    if (!ref) return [];
    const current = library.sections.find(s => s.id === ref.id)?.approved?.version === ref.version;
    const title = current ? sectionName(library, ref) : "Earlier wording";
    return [`${sectionLabels[kind]} — ${title} v${ref.version}`];
  }).join(" · ");
}

export function FormsByProcedure({ library, initialProcedureId, onDirtyChange, onOpenWording, onOpenVisits, stale = false }: Props) {
  const [focusedId, setFocusedId] = useState(initialProcedureId);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [assignment, setAssignment] = useState<Assignment | null>(null);
  const [saved, setSaved] = useState(0);
  const canAssign = library.can_manage && library.sections.some(s => s.kind === "consent" && s.approved);
  const selectedRows = library.procedures.filter(row => row.provided && selected.has(row.id));
  const needle = search.trim().toLowerCase();
  const visible = library.procedures.filter(row => {
    if (focusedId) return row.id === focusedId;
    if (status ? statusFor(row) !== status : !row.provided) return false;
    if (category && row.category !== category && row.subcategory !== category) return false;
    if (!needle) return true;
    const labels = [row.name, procedureCategoryLabels[row.category], row.subcategory, species[row.species], sectionSummary(library, row)];
    return labels.join(" ").toLowerCase().includes(needle);
  });
  const matching = visible.filter(row => row.provided);
  const allSelected = matching.length > 0 && matching.every(row => selected.has(row.id));

  function select(rows: FormProcedure[], include: boolean) {
    setSaved(0);
    setSelected(previous => {
      const next = new Set(previous);
      for (const row of rows) {
        if (include) next.add(row.id);
        else next.delete(row.id);
      }
      return next;
    });
  }

  function start() {
    if (!canAssign || stale || !selectedRows.length) return;
    setAssignment({ library, procedures: selectedRows });
    setSaved(0);
    onDirtyChange(true);
  }

  if (assignment) return <AssignmentChoices library={assignment.library} procedures={assignment.procedures}
    stale={stale || !library.can_manage || library !== assignment.library}
    onDone={count => {
      setSaved(count);
      if (count || library !== assignment.library) setSelected(new Set());
      setAssignment(null);
      onDirtyChange(false);
    }} />;

  return <section className="min-w-0 space-y-4 rounded-xl border bg-card p-4 text-sm shadow-card md:p-6">
    <div className="space-y-1">
      <h2 className="font-display text-lg">Procedure forms</h2>
      <p className="text-muted-foreground">
        {canAssign ? "Select one or more offered procedures to assign approved wording. Selections stay checked as you filter." :
          "Browse the forms used for each procedure and review earlier versions."}
      </p>
    </div>
    {library.can_manage && !canAssign && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted p-3">
      <p>Publish a procedure consent in Wording before assigning forms.</p>
      {onOpenWording && <Button type="button" variant="outline" onClick={onOpenWording}>Open wording</Button>}
    </div>}
    {saved > 0 && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-success/10 p-3">
      <p role="status" className="font-medium">
        Updated {saved} {saved === 1 ? "form" : "forms"}. No messages sent.
      </p>
      {onOpenVisits && <Button type="button" variant="outline" onClick={onOpenVisits}>Open Send &amp; track</Button>}
    </div>}
    {focusedId ? <Button type="button" variant="outline" onClick={() => setFocusedId(undefined)}>Show all procedures</Button>
      : <div className="grid min-w-0 gap-3 md:grid-cols-[2fr_1fr_1fr]">
        <label className="min-w-0 space-y-1">
          <span className="font-medium">Search procedures</span>
          <span className="relative block">
            <Search className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground" aria-hidden="true" />
            <Input type="search" className="h-11 pl-9" value={search} placeholder="Name, species or form title"
              onChange={e => setSearch(e.target.value)} />
          </span>
        </label>
        <label className="min-w-0 space-y-1">
          <span className="font-medium">Category</span>
          <select className={selectClass} value={category} onChange={e => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {procedureCategoryOrder.map(key => <option key={key} value={key}>{procedureCategoryLabels[key]}</option>)}
            <option value="laboratory">Laboratory</option>
            <option value="imaging">Imaging</option>
          </select>
        </label>
        <label className="min-w-0 space-y-1">
          <span className="font-medium">Form status</span>
          <select className={selectClass} value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All offered</option>
            <option>No form</option>
            <option>Assigned</option>
            <option>Needs review</option>
            <option>Not offered</option>
          </select>
        </label>
      </div>}
    {canAssign && <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" className="px-3" disabled={!matching.length || stale}
          onClick={() => select(matching, !allSelected)}>
          {allSelected ? "Deselect matching" : "Select all matching"} ({matching.length})
        </Button>
        <Button type="button" variant="ghost" className="px-3" disabled={!selectedRows.length}
          onClick={() => select(selectedRows, false)}>Clear selection</Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span role="status" className="font-medium">{selectedRows.length} selected</span>
        <Button type="button" onClick={start} disabled={!selectedRows.length || stale}>Choose wording</Button>
      </div>
    </div>}
    {!visible.length ? <p role="status" className="py-5 text-muted-foreground">
      {focusedId ? "This procedure isn’t in the library." : "No matching procedures. Try a different search or filter."}
    </p> : <ul aria-label="Procedures" className="max-h-[54dvh] divide-y overflow-y-auto rounded-xl border bg-background">
      {visible.map(row => {
        const statusLabel = statusFor(row);
        const selectable = canAssign && row.provided;
        const checked = selectable && selected.has(row.id);
        const name = <span className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
          <span className="block font-medium">{row.name}</span>
          <span className="block text-xs text-muted-foreground">{procedureCategoryLabels[row.category]} · {species[row.species]}</span>
          {row.revision > 0 && <span className="block text-xs text-muted-foreground">{sectionSummary(library, row)}</span>}
        </span>;
        return <li key={row.id} className={cn("flex flex-wrap items-center justify-between gap-2 px-3 py-2",
          checked ? "bg-sage/20" : "bg-card")}>
          {selectable ? <label className="flex min-h-11 min-w-0 flex-1 basis-52 cursor-pointer items-start gap-3">
            <input type="checkbox" checked={checked} aria-label={row.name} disabled={stale}
              className="mt-0.5 size-4 shrink-0 accent-primary" onChange={e => select([row], e.target.checked)} />
            {name}
          </label> : name}
          <div className="flex items-center gap-1">
            <span className={cn("rounded-md bg-muted px-2 py-1 text-xs font-medium",
              statusLabel === "Needs review" && "bg-warning/10 text-warning",
              statusLabel === "Assigned" && "bg-success/10 text-success")}>
              {statusLabel}{row.revision > 0 && ` · v${row.revision}`}
            </span>
            {row.revision > 0 && <AssignmentHistory actor={library.actor_id} procedure={row} />}
          </div>
        </li>;
      })}
    </ul>}
  </section>;
}
