import { PageTitle } from "@/hub/components/shared/PageTitle";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FilePenLine, Layers3, ListChecks, Plus, Search, Send } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePageTitle } from "@/hooks/use-page-title";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { canManageSetup } from "@/hub/lib/roles";
import { useAuth } from "@/hub/contexts/auth-context";
import { cn } from "@/lib/utils";
import { useUnsavedChanges } from "../clinical/use-unsaved-changes";
import { FormsByProcedure } from "./FormsByProcedure";
import { FormVisits } from "./FormVisits";
import { SectionEditor } from "./SectionEditor";
import { libraryKey, readLibrary } from "./api";
import { linkedProcedures, sectionKinds, sectionLabels } from "./helpers";
import type { FormLibrary } from "./model";

export function FormLibraryPage() {
  usePageTitle("Forms & waivers");
  const { session, hasRole } = useAuth();
  const actor = session?.user.id;
  const reviewer = canManageSetup(hasRole);
  return actor ? <Library key={actor + String(reviewer)} actor={actor} reviewer={reviewer} /> : null;
}

interface LibraryProps { actor: string; reviewer: boolean }

function Library({ actor, reviewer }: LibraryProps) {
  const [params, setParams] = useSearchParams();
  // Protect an in-progress edit even if Back changes only this page’s search parameters.
  const [editing, setEditing] = useState<EditingView | null>(null);
  const dirty = editing !== null;
  const procedure = editing ? editing.procedure : params.get("procedure") || undefined;
  const target = params.get("tab");
  const tab = editing?.tab ?? (target === "visits" ? "visits" : target === "procedures" || procedure ? "procedures" : "wording");
  const setDirty = (active: boolean) => setEditing(active ? { tab, procedure } : null);
  function setTab(next: string) {
    if (!dirty && next !== tab) setParams(next === "wording" ? {} : { tab: next }, { replace: true });
  }
  const guard = useUnsavedChanges(dirty, "Leaving discards unsaved wording or review choices. If you started saving, check the library before trying again.");
  const query = useQuery({
    queryKey: [...libraryKey(actor), reviewer],
    queryFn: () => readLibrary(actor),
    retry: false,
    gcTime: 0,
  });
  const library = query.data;
  const canDisplay = library && (!library.can_manage || reviewer);

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 md:p-6">
      {guard}
      <header className="space-y-2">
        <PageTitle>Forms &amp; waivers</PageTitle>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
          {canDisplay && library.can_manage
            ? "Manage shared consent, waivers and liability wording. Use By procedure to choose the sections clients see."
            : "Review approved wording and see which procedures use it."}
          {" "}Share a private signing link from Send &amp; track or the visit.
        </p>
      </header>
      {query.isPending && <p role="status">Loading forms…</p>}
      {(query.isError || (library && !canDisplay)) && (
        <LoadErrorState label="Current forms" onRetry={() => void query.refetch()}
          detail="Check your staff access and connection. Refresh before making changes." />
      )}
      {canDisplay && (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList aria-label="Forms and waivers" className="grid h-auto w-full grid-cols-[.85fr_1.1fr_1.1fr] rounded-xl md:max-w-lg">
            <TabsTrigger value="wording" disabled={dirty && tab !== "wording"} className={tabClass}>
              <Layers3 className="hidden size-4 md:block" aria-hidden="true" /> Wording
            </TabsTrigger>
            <TabsTrigger value="procedures" disabled={dirty && tab !== "procedures"} className={tabClass}>
              <ListChecks className="hidden size-4 md:block" aria-hidden="true" /> By procedure
            </TabsTrigger>
            <TabsTrigger value="visits" disabled={dirty} className={tabClass}>
              <Send className="hidden size-4 md:block" aria-hidden="true" /> Send &amp; track
            </TabsTrigger>
          </TabsList>
          <TabsContent value="wording" className="mt-5">
            <Wording library={library} dirty={dirty} onDirtyChange={setDirty}
              stale={query.isError} onProcedures={() => setTab("procedures")} onOpenVisits={() => setTab("visits")} />
          </TabsContent>
          <TabsContent value="procedures" className="mt-5">
            <FormsByProcedure key={procedure} library={library} initialProcedureId={procedure} onDirtyChange={setDirty}
              stale={query.isError} onOpenWording={() => setTab("wording")} onOpenVisits={() => setTab("visits")} />
          </TabsContent>
          <TabsContent value="visits" className="mt-5">
            {tab === "visits" && <FormVisits actor={actor} />}
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

const tabClass = "min-h-11 min-w-0 gap-2 whitespace-normal rounded-lg px-1 text-xs md:text-sm";
interface EditingView { tab: string; procedure?: string }

interface WordingProps {
  library: FormLibrary;
  dirty: boolean;
  stale: boolean;
  onDirtyChange(dirty: boolean): void;
  onProcedures(): void;
  onOpenVisits(): void;
}

function Wording({ library, dirty, stale, onDirtyChange, onProcedures, onOpenVisits }: WordingProps) {
  const [selected, setSelected] = useState("");
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const needle = search.trim().toLowerCase();
  const rows = library.sections.filter(section =>
    (!kind || kind === section.kind) && [section.approved, section.draft].some(row =>
      row && (row.title.toLowerCase().includes(needle) || row.body.toLowerCase().includes(needle))))
    .sort((a, b) => (a.draft ?? a.approved)!.title.localeCompare((b.draft ?? b.approved)!.title));
  const empty = library.sections.length === 0;
  function start() {
    setSelected(crypto.randomUUID());
    setCreating(true);
    onDirtyChange(true);
  }

  return (
    <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(17rem,1fr)_minmax(0,2fr)]">
      <section className={cn("min-w-0 space-y-3", selected && "hidden lg:block")} aria-label="Wording library">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-lg">Sections ({library.sections.length})</h2>
          {library.can_manage && <Button type="button" onClick={start} disabled={dirty || stale} className="px-3">
            <Plus aria-hidden="true" /> New section
          </Button>}
        </div>
        {!empty && <>
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground" />
            <Input type="search" aria-label="Search wording" placeholder="Search wording" className="h-11 pl-9"
              value={search} disabled={dirty} onChange={e => setSearch(e.target.value)} />
          </div>
          <select aria-label="Filter by section type" className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm"
            disabled={dirty} value={kind} onChange={e => setKind(e.target.value)}>
            <option value="">All section types</option>
            {sectionKinds.map(value => <option value={value} key={value}>{sectionLabels[value]}</option>)}
          </select>
          {rows.length === 0 && <p className="py-3 text-sm text-muted-foreground">No matching sections.</p>}
          <ul className="max-h-[60dvh] space-y-2 overflow-y-auto p-1">
            {rows.map(section => {
              const count = linkedProcedures(library, section).filter(p => p.provided).length;
              const title = (section.draft ?? section.approved)!.title;
              return <li key={section.id}>
                <button type="button" className={cn("w-full rounded-lg border bg-card p-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected === section.id ? "border-primary bg-primary/5" : "hover:border-primary/60")}
                  onClick={() => setSelected(section.id)} disabled={dirty} aria-pressed={selected === section.id}>
                  <span className="flex flex-wrap items-center justify-between gap-1 text-xs">
                    <span className="text-muted-foreground">{sectionLabels[section.kind]}</span>
                    {section.draft && <span className="rounded-full bg-warning/10 px-2 py-0.5 font-medium text-warning">Draft</span>}
                  </span>
                  <span className="my-1 block break-words font-semibold">{title}</span>
                  <span className="text-xs text-muted-foreground">{section.approved
                    ? `Published v${section.approved.version} · ${count} ${count === 1 ? "procedure" : "procedures"}`
                    : "Awaiting first publication"}</span>
                </button>
              </li>;
            })}
          </ul>
        </>}
        {dirty && <p className="text-sm text-muted-foreground">Finish this section to switch views.</p>}
      </section>
      <div className="min-w-0 space-y-3">
        {selected ? <>
          {!dirty && <Button type="button" variant="ghost" className="lg:hidden" onClick={() => setSelected("")}>
            <ArrowLeft aria-hidden="true" /> All sections
          </Button>}
          <SectionEditor key={selected} library={library} sectionId={selected} creating={creating} stale={stale}
            onDirtyChange={onDirtyChange} onCancelNew={() => { setSelected(""); setCreating(false); }}
            onSaved={() => { setCreating(false); setSearch(""); setKind(""); }}
            onProcedures={onProcedures} onOpenVisits={onOpenVisits} />
        </> : <section className={cn("rounded-xl border bg-card p-6 shadow-soft md:p-8", !empty && "hidden lg:block")}>
          <FilePenLine aria-hidden="true" className="mb-4 size-7 text-primary" />
          <h2 className="font-display text-lg">{empty
            ? (library.can_manage ? "Start with procedure consent" : "No published wording yet")
            : "Choose a section"}</h2>
          <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
            {empty && library.can_manage
              ? "Save a draft, review the exact words the client will see, then publish. Pair consent with a waiver or liability acknowledgment only where needed."
              : empty ? "A veterinarian or administrator can publish the first section."
              : "Select a section to see its wording, published history and linked procedures."}
          </p>
        </section>}
      </div>
    </div>
  );
}
