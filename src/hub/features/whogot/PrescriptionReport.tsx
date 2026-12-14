import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Download, Search } from "lucide-react";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useReviewStaffSessions } from "../controlled-drugs/record-review/staff-session-context";
import { formatDateTime, householdHref } from "../patient-360/model";
import { pharmacyPath, providerLabel, stageLabel } from "../pharmacy/model";
import { searchPrescriptionReport } from "./api";
import {
  blankReportFilters, collectReportRows, destinations, orderStates, prescriptionHref, prescriptionReportCsv,
  reportFilters, type ReportFilters, type ReportRow,
} from "./prescription-report";

interface ReportProps {
  actorId: string;
  initialMedication: string;
}

interface SearchProps extends ReportProps {
  isCurrent: () => boolean;
}

interface SearchRun {
  id: string;
  filters: ReportFilters;
}

interface ReportCursor {
  asOf: string | null;
  after: string | null;
}

export function PrescriptionReport({ actorId, initialMedication }: ReportProps) {
  const sessions = useReviewStaffSessions();
  const identity = useSyncExternalStore(sessions.subscribe, sessions.getSnapshot, sessions.getSnapshot);
  if (!identity || identity.actorId !== actorId) {
    return <p role="alert">Check your staff session before searching prescriptions.</p>;
  }
  return (
    <ReportSearch key={identity.generation} actorId={actorId} initialMedication={initialMedication}
      isCurrent={() => sessions.isCurrent(identity)} />
  );
}

function ReportSearch({ actorId, initialMedication, isCurrent }: SearchProps) {
  const [filters, setFilters] = useState<ReportFilters>({ ...blankReportFilters, medication: initialMedication });
  const [applied, setApplied] = useState<SearchRun | null>(null);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState("");
  const pending = useRef(false);
  // Switching reports or leaving the page cancels a pending file download.
  useEffect(() => () => { pending.current = false; }, []);

  function change(next: Partial<ReportFilters>) {
    setFilters(previous => ({ ...previous, ...next }));
    setApplied(null);
    setError("");
    setExportNotice("");
  }

  async function load(asOf: string | null, after: string | null) {
    if (!applied || !isCurrent()) throw new Error("Staff session changed.");
    const page = await searchPrescriptionReport(actorId, applied.filters, asOf, after);
    if (!isCurrent()) throw new Error("Staff session changed.");
    return page;
  }

  const result = useInfiniteQuery({
    queryKey: ["whogot-prescriptions", actorId, applied?.id],
    enabled: !!applied,
    initialPageParam: { asOf: null, after: null } as ReportCursor,
    queryFn: ({ pageParam }) => load(pageParam.asOf, pageParam.after),
    getNextPageParam: page => page.next_after ? { asOf: page.as_of, after: page.next_after } : undefined,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const pages = result.data?.pages ?? [];
  const rows = pages.flatMap(page => page.items);
  const snapshot = pages[0]?.as_of;

  async function download() {
    if (pending.current || !applied || !snapshot || !rows.length || result.isFetching) return;
    pending.current = true;
    setExporting(true);
    setExportNotice("");
    setError("");
    const current = () => pending.current && isCurrent();
    try {
      const all = await collectReportRows(pages, load, current);
      if (!current()) return;
      const csv = prescriptionReportCsv(all, snapshot, actorId);
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "prescription-report.csv";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportNotice(`Exported ${all.length} signed ${all.length === 1 ? "order" : "orders"}.`);
    } catch {
      if (current()) {
        setApplied(null);
        setError("Couldn’t verify the full report. No file was downloaded. Run the search again.");
      }
    } finally {
      if (current()) setExporting(false);
      pending.current = false;
    }
  }

  return (
    <section aria-label="Prescription report" className="space-y-4">
      <Card>
        <CardContent className="px-4 pt-5 sm:px-6">
          <form className="space-y-4" autoComplete="off" onSubmit={event => {
            event.preventDefault();
            if (pending.current) return;
            const parsed = reportFilters.safeParse(filters);
            if (!parsed.success) {
              setError("Check the signing dates. The start date must be on or before the end date.");
              return;
            }
            setError("");
            setExportNotice("");
            setApplied({ id: crypto.randomUUID(), filters: parsed.data });
          }}>
            <fieldset disabled={exporting} className="grid min-w-0 grid-cols-2 gap-3 md:gap-4 lg:grid-cols-3">
              <legend className="sr-only">Signed prescription filters</legend>
              <div className="col-span-2 flex min-w-0 flex-col justify-between gap-2 lg:col-span-1">
                <Label className="leading-5" htmlFor="report-drug">Medication name</Label>
                <Input id="report-drug" maxLength={200} value={filters.medication} placeholder="Any part of the name"
                  onChange={e => change({ medication: e.target.value })} />
              </div>
              <div className="flex min-w-0 flex-col justify-between gap-2">
                <Label className="leading-5" htmlFor="report-household">Client or patient name</Label>
                <Input id="report-household" maxLength={200} value={filters.household}
                  onChange={e => change({ household: e.target.value })} />
              </div>
              <div className="flex min-w-0 flex-col justify-between gap-2">
                <Label className="leading-5" htmlFor="report-staff">Prescriber or staff name</Label>
                <Input id="report-staff" maxLength={200} value={filters.staff}
                  onChange={e => change({ staff: e.target.value })} />
              </div>
              <div className="col-span-2 flex min-w-0 flex-col justify-between gap-2 min-[380px]:col-span-1">
                <Label className="leading-5" htmlFor="report-from">Signed from (Denver date)</Label>
                <Input id="report-from" type="date" className="min-w-0 px-1.5 sm:px-3"
                  value={filters.from} onChange={e => change({ from: e.target.value })} />
              </div>
              <div className="col-span-2 flex min-w-0 flex-col justify-between gap-2 min-[380px]:col-span-1">
                <Label className="leading-5" htmlFor="report-through">Signed through (Denver date)</Label>
                <Input id="report-through" type="date" className="min-w-0 px-1.5 sm:px-3"
                  value={filters.through} onChange={e => change({ through: e.target.value })} />
              </div>
              <div className="col-span-2 flex min-w-0 flex-col justify-between gap-2 lg:col-span-1">
                <Label className="leading-5" htmlFor="report-mode">Dispensing destination</Label>
                <select id="report-mode" value={filters.mode}
                  className="guided-touch h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm"
                  onChange={e => change({ mode: e.target.value as ReportFilters["mode"] })}>
                  <option value="all">All destinations</option>
                  <option value="practice_stock">{destinations.practice_stock}</option>
                  <option value="external_pharmacy">{destinations.external_pharmacy}</option>
                </select>
              </div>
            </fieldset>
            <p className="text-sm text-muted-foreground">
              Search any medication name, including items outside the catalog. Leave filters blank for all signed orders.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" className="guided-touch px-3" disabled={exporting}>
                <Search aria-hidden="true" /> Search prescriptions
              </Button>
              <Button type="button" variant="ghost" className="guided-touch px-3" disabled={exporting}
                onClick={() => change(blankReportFilters)}>Clear filters</Button>
            </div>
          </form>
        </CardContent>
      </Card>
      {error && <p role="alert" className="text-clinical-alert">{error}</p>}
      {applied && <>
        {result.isPaused ? <p role="status">Reconnect to load prescriptions.</p>
          : result.isPending && <p role="status">Searching signed orders…</p>}
        {result.isError && <p role="alert" className="text-clinical-alert">
          {result.isFetchNextPageError ? "Couldn’t load more prescriptions. The list is incomplete." : "Couldn’t verify this prescription report."}
          {" "}Run the search again.
        </p>}
        {snapshot && <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-sm">
              {rows.length} signed {rows.length === 1 ? "order" : "orders"} {result.hasNextPage ? "loaded" : "found"}
              {" · "}As of <time dateTime={snapshot}>{formatDateTime(snapshot)}</time> (Denver)
            </p>
            <Button type="button" variant="outline" className="guided-touch" onClick={() => void download()}
              disabled={!rows.length || exporting || result.isFetching || result.isPaused || result.isError}>
              <Download aria-hidden="true" /> {exporting ? "Exporting…" : "Export all matches CSV"}
            </Button>
          </div>
          {exportNotice && <p role="status" className="text-sm">{exportNotice}</p>}
          {!rows.length ? <p>No signed prescriptions match these filters.</p> : (
            <ul aria-label="Matching signed prescriptions" className="divide-y rounded-xl border bg-card shadow-card">
              {rows.map(row => <OrderRow key={row.authorization_id} row={row} />)}
            </ul>
          )}
          {result.hasNextPage &&
            <Button type="button" variant="outline" disabled={exporting || result.isFetching || result.isPaused}
              onClick={() => void result.fetchNextPage()}>
              {result.isFetchingNextPage ? "Loading…" : "Load more prescriptions"}
            </Button>}
        </>}
      </>}
    </section>
  );
}

interface OrderRowProps { row: ReportRow }

function OrderRow({ row }: OrderRowProps) {
  const outside = row.fulfillment_mode === "external_pharmacy";
  const earlierStaff = row.handoff_by.filter(name => name !== row.pharmacy_by);
  return (
    <li className="grid min-w-0 gap-3 p-4 text-sm [overflow-wrap:anywhere] md:grid-cols-2 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-1">
        <h3 className="font-display text-lg">{row.pet_name}</h3>
        <Link to={householdHref(row.client_id)} className="text-primary underline underline-offset-4">{row.client_name}</Link>
        <p className="pt-1 font-semibold">{row.medication} · {row.strength} · {row.form}</p>
        <p>{row.quantity_per_fill} {row.unit} per fill · {row.refills_authorized} {row.refills_authorized === 1 ? "refill" : "refills"}</p>
      </div>
      <div className="min-w-0 space-y-1">
        <Badge variant={row.state === "active" ? "secondary" : "outline"}>{orderStates[row.state]}</Badge>
        <p>Signed by {row.signer}</p>
        <p className="text-muted-foreground"><time dateTime={row.signed_at}>{formatDateTime(row.signed_at)}</time> (Denver)</p>
        {row.prepared_by && <p>Draft by {row.prepared_by}</p>}
        {row.status_by.length > 0 && <p>{orderStates[row.state]} by {row.status_by.join(", ")}</p>}
        <Link to={prescriptionHref(row)} className="guided-touch inline-flex items-center py-1 font-medium text-primary underline underline-offset-4">
          Open signed order<span className="sr-only"> for {row.pet_name}, {row.medication}</span>
        </Link>
      </div>
      <div className="min-w-0 space-y-1 md:col-span-2 lg:col-span-1">
        <p className="font-semibold">{destinations[row.fulfillment_mode]}{row.pharmacy_provider && " · " + providerLabel(row.pharmacy_provider)}</p>
        {outside ? <>
          <p>{row.pharmacy_stage ? stageLabel(row.pharmacy_stage, row.pharmacy_provider) : "No handoff recorded"}</p>
          {row.pharmacy_by && <p>Recorded by {row.pharmacy_by}</p>}
          {earlierStaff.length > 0 && <p>Earlier handoff steps by {earlierStaff.join(", ")}</p>}
          <Link to={pharmacyPath(row.authorization_id, row.pet_id, row.client_id)}
            className="guided-touch inline-flex items-center py-1 font-medium text-primary underline underline-offset-4">
            Review handoff<span className="sr-only"> for {row.pet_name}, {row.medication}</span>
          </Link>
        </> : <>
          <p>{row.dispense_count} {row.dispense_count === 1 ? "dispense" : "dispenses"}
            {row.dispensed_by.length > 0 && " · " + row.dispensed_by.join(", ")}</p>
          {row.last_dispensed_at && <p className="text-xs text-muted-foreground">Last dispensed {formatDateTime(row.last_dispensed_at)}</p>}
          <p>{row.pickup_count} {row.pickup_count === 1 ? "pickup" : "pickups"}
            {row.pickup_by.length > 0 && " · " + row.pickup_by.join(", ")}</p>
          {row.last_pickup_at && <p className="text-xs text-muted-foreground">Last pickup {formatDateTime(row.last_pickup_at)}</p>}
          {(row.correction_count > 0 || row.return_count > 0) && <p className="font-medium">
            {row.correction_count} {row.correction_count === 1 ? "correction" : "corrections"}
            {" · "}{row.return_count} {row.return_count === 1 ? "return intake" : "return intakes"}
          </p>}
          {row.corrected_by.length > 0 && <p>Corrections by {row.corrected_by.join(", ")}</p>}
          {row.return_by.length > 0 && <p>Returns handled by {row.return_by.join(", ")}</p>}
        </>}
      </div>
    </li>
  );
}
