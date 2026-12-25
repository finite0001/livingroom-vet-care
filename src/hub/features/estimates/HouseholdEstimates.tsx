import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ZodError } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  createEstimateDraftApi,
  estimateLineCents,
  estimateTotalCents,
  dollarsToEstimateCents,
  type EstimateDraft,
  type EstimateFields,
  type EstimateLine,
  type EstimateRequest,
} from "./estimate-api";
import { useEstimateDraftOperation } from "./useEstimateDraftOperation";
import { EstimatePublicationWorkspace } from "./EstimatePublicationWorkspace";
import { EstimateDecisionWorkspace } from "./EstimateDecisionWorkspace";
import { EstimateSpecialPrices } from "./EstimateSpecialPrices";
import { useStaffNames } from "./use-staff-names";
import { useProcedureFinanceContext } from "../billing/use-procedure-finance-context";
import { householdHref } from "../patient-360/model";
import { ProcedureBillingOverview } from "../billing/ProcedureBillingOverview";
import { ProcedureServicePicker } from "../billing/ProcedureServicePicker";
import { billingRpc, useProcedureOrigins } from "../billing/use-procedure-billing";
import {
  procedureBillingHref, procedureInvoiceLive, procedureSource, serviceTotalCents,
  type ProcedureEstimateSource, type ReviewedService,
} from "../billing/procedure-billing";
const errorText = (error: unknown, fallback: string) => error instanceof ZodError
  ? "Estimate data could not be verified. Refresh and review the draft fields before continuing."
  : error instanceof Error ? error.message : fallback;
interface Props {
  clientId: string;
  onDirtyChange: (dirty: boolean) => void;
}
interface WorkspaceProps extends Props {
  actor: string;
  procedureContext?: ReturnType<typeof useProcedureFinanceContext>;
}
interface DraftComparison {
  draft: EstimateDraft | null;
}
interface FieldsSummaryProps {
  fields: EstimateFields;
}
interface Product {
  id: string;
  name: string;
  kind: "service" | "medication" | "vaccine";
  unit: string;
  unit_price_cents: number | string;
  version: number;
  active: boolean;
}
interface Patient {
  id: string;
  name: string;
}
interface EditorLine {
  id: string;
  product_id: string;
  product_version: number;
  description: string;
  kind: Product["kind"];
  unit: string;
  quantity: string;
  pricingKind: "unit" | "allocated";
  dollars: string;
  pricing_reason: string;
}
interface Editor {
  estimateId: string;
  petId: string;
  fromProcedure?: boolean;
  procedure?: ProcedureEstimateSource;
  expectedVersion: number | null;
  title: string;
  notes: string;
  terms: string;
  acceptBy: string;
  lines: EditorLine[];
}
const money = (cents: string | bigint) => {
  const c = BigInt(cents);
  return `$${c / 100n}.${String(c % 100n).padStart(2, "0")}`;
};
const dollars = (cents: string | number) => {
  const c = BigInt(cents);
  return `${c / 100n}.${String(c % 100n).padStart(2, "0")}`;
};
function procedureLine(service: ReviewedService, id = crypto.randomUUID() as string, quantity = "1"): EditorLine {
  return {
    id, product_id: service.id, product_version: service.version, description: service.name,
    kind: "service", unit: service.unit, quantity, pricingKind: "unit",
    dollars: dollars(service.unit_price_cents), pricing_reason: "",
  };
}
function editorFromRequest(r: EstimateRequest): Editor {
  return {
    estimateId: r.estimate_id,
    petId: r.pet_id,
    expectedVersion: r.expected_version,
    title: r.fields.title,
    notes: r.fields.notes,
    terms: r.fields.terms,
    acceptBy: r.fields.accept_by,
    lines: r.fields.lines.map((l) => ({
      id: l.id,
      product_id: l.product_id,
      product_version: l.product_version,
      description: l.description,
      kind: l.kind,
      unit: l.unit,
      quantity: l.quantity,
      pricingKind: l.pricing.kind,
      dollars: dollars(
        l.pricing.kind === "unit"
          ? l.pricing.unit_price_cents
          : l.pricing.amount_cents,
      ),
      pricing_reason: l.pricing_reason ?? "",
    })),
  };
}
function editorFromDraft(d: EstimateDraft) {
  return editorFromRequest({
    estimate_id: d.id,
    client_id: d.client_id,
    pet_id: d.pet_id,
    expected_version: d.version,
    fields: d.fields,
  });
}
function lineValue(l: EditorLine): EstimateLine {
  const cents = String(dollarsToEstimateCents(l.dollars));
  return {
    id: l.id,
    product_id: l.product_id,
    product_version: l.product_version,
    description: l.description.trim(),
    kind: l.kind,
    unit: l.unit,
    quantity: l.quantity,
    pricing:
      l.pricingKind === "unit"
        ? { kind: "unit", unit_price_cents: cents }
        : { kind: "allocated", amount_cents: cents },
    pricing_reason: l.pricing_reason.trim() || null,
  };
}
function fieldsValue(e: Editor): EstimateFields {
  return {
    title: e.title.trim(),
    notes: e.notes.trim(),
    terms: e.terms.trim(),
    accept_by: e.acceptBy,
    lines: e.lines.map(lineValue),
  };
}
function safeTotal(lines: EditorLine[]) {
  try {
    return money(String(estimateTotalCents(lines.map(lineValue))));
  } catch {
    return "Complete valid quantities and prices to calculate total";
  }
}
function safeLine(line: EditorLine) {
  try {
    return money(String(estimateLineCents(lineValue(line))));
  } catch {
    return "Invalid quantity or price";
  }
}
interface EstimateListProps {
  actor: string;
  clientId: string;
  drafts: EstimateDraft[];
  disabled: boolean;
  onOpen: (id: string) => void;
}
function HouseholdDraftList({ actor, clientId, drafts, disabled, onOpen }: EstimateListProps) {
  const links = useProcedureOrigins(actor, clientId, drafts.map(d => d.id), []);
  return drafts.map(d => {
    const origin = !links.isError && links.data?.estimates.find(o => o.id === d.id && o.pet_id === d.pet_id);
    const label = d.fields.title + " · revision " + d.version + " · " + money(d.total_cents);
    if (origin && origin.retired) {
      return <p key={d.id} className="text-sm text-muted-foreground">{label} · Retired proposal · {origin.name}</p>;
    }
    return origin && !disabled ? (
      <Button key={d.id} variant="outline" className="h-auto min-h-11 whitespace-normal" asChild>
        <Link to={procedureBillingHref(clientId, "estimates", origin)}>{label} · {origin.name}</Link>
      </Button>
    ) : (
      <Button key={d.id} variant="outline" disabled={disabled || links.isFetching} onClick={() => onOpen(d.id)}>
        {label}
      </Button>
    );
  });
}
export function HouseholdEstimates(props: Props) {
  const { session } = useAuth();
  const procedureContext = useProcedureFinanceContext(props.clientId, "estimates");
  return session ? (
    <EstimateDraftWorkspace
      key={`${session.user.id}:${props.clientId}`}
      actor={session.user.id}
      procedureContext={procedureContext}
      {...props}
    />
  ) : null;
}
export function EstimateDraftWorkspace({
  actor,
  clientId,
  onDirtyChange,
  procedureContext,
}: WorkspaceProps) {
  const api = useMemo(
    () => createEstimateDraftApi(supabase, actor, clientId),
    [actor, clientId],
  );
  type Page = Awaited<ReturnType<typeof api.list>>;
  type History = Awaited<ReturnType<typeof api.history>>;
  const [page, setPage] = useState<Page | null>(null),
    [history, setHistory] = useState<History | null>(null),
    [historyRows, setHistoryRows] = useState<EstimateDraft[]>([]),
    [editor, setEditor] = useState<Editor | null>(null),
    [publicationDraft, setPublicationDraft] = useState<EstimateDraft | null>(null),
    [publicationDirty, setPublicationDirty] = useState(false),
    [decisionDirty, setDecisionDirty] = useState(false),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [patients, setPatients] = useState<Patient[]>([]),
    [products, setProducts] = useState<Product[]>([]),
    [catalogSearch, setCatalogSearch] = useState(""),
    [patientSearch, setPatientSearch] = useState(""),
    [catalogMore, setCatalogMore] = useState(false),
    [patientsMore, setPatientsMore] = useState(false),
    [selectedProduct, setSelectedProduct] = useState(""),
    [caseService, setCaseService] = useState<ReviewedService | null>(null),
    [retirement, setRetirement] = useState({ id: "", reason: "" }),
    [reviewed, setReviewed] = useState(false),
    [compareRequired, setCompareRequired] = useState(false),
    [comparison, setComparison] = useState<DraftComparison | null>(null);
  const staffNames = useStaffNames(historyRows.map(d => d.updated_by));
  const item = procedureContext?.item;
  const visit = procedureContext?.visit;
  const source = item && visit ? procedureSource(visit, item) : null;
  const offer = source && item?.pricing?.decision === "case_specific" ? caseService : source && item?.pricing?.service;
  const existing = item?.estimate;
  const hasInvoice = procedureInvoiceLive(item?.invoice);
  const retirementKey = existing ? existing.estimate_id + ":" + existing.draft_version : "";
  const retirementReason = retirementKey === retirement.id ? retirement.reason : "";
  const reviewing = Boolean(procedureContext?.isFetching || procedureContext?.billing.isFetching);
  function refreshVisit() {
    procedureContext?.refreshBilling();
  }
  const alive = useRef(true),
    actionLock = useRef(false),
    editorRef = useRef(editor);
  editorRef.current = editor;
  const loadList = useCallback(
    async (cursor: Parameters<typeof api.list>[0] = null) => {
      const value = await api.list(cursor);
      if (alive.current) setPage(value);
    },
    [api],
  );
  const loadChoices = useCallback(
    async (productTerm: string, patientTerm: string) => {
      const [p, c] = await Promise.all([
        supabase
          .from("pets")
          .select("id,name")
          .eq("client_id", clientId)
          .is("archived_at", null)
          .is("deceased_at", null)
          .ilike("name", `%${patientTerm}%`)
          .order("name")
          .order("id")
          .limit(101),
        supabase
          .from("catalog_products")
          .select("id,name,kind,unit,unit_price_cents,version,active")
          .eq("active", true)
          .ilike("name", `%${productTerm}%`)
          .order("name")
          .order("id")
          .limit(51),
      ]);
      if (p.error) throw p.error;
      if (c.error) throw c.error;
      if (alive.current) {
        setPatients((p.data ?? []).slice(0, 100));
        setPatientsMore((p.data ?? []).length > 100);
        setProducts((c.data ?? []).slice(0, 50) as Product[]);
        setCatalogMore((c.data ?? []).length > 50);
      }
    },
    [clientId],
  );
  const operation = useEstimateDraftOperation({
    actor,
    clientId,
    api,
    onSaved: (r, procedure) => {
      setEditor({ ...editorFromDraft(r.result), procedure, fromProcedure: Boolean(procedure) });
      if (procedure) refreshVisit();
      setDirty(false);
      setReviewed(false);
      setCompareRequired(false);
      setComparison(null);
      setHistory(null);
      setHistoryRows([]);
      void loadList().catch(() =>
        setError("Saved revision confirmed, but draft list could not refresh."),
      );
    },
    onRejected: () => {
      refreshVisit();
      setReviewed(false);
      setCompareRequired(true);
      setComparison(null);
    },
    onClosed: () => {
      setReviewed(false);
      setCompareRequired(true);
      setComparison(null);
    },
  });
  useEffect(() => {
    alive.current = true;
    setBusy(true);
    Promise.all([loadList(), loadChoices("", "")])
      .catch((e) => {
        if (alive.current)
          setError(errorText(e, "Estimate workspace could not load."));
      })
      .finally(() => {
        if (alive.current) setBusy(false);
      });
    return () => {
      alive.current = false;
    };
  }, [loadList, loadChoices]);
  useEffect(() => {
    if (operation.pending && !editorRef.current) {
      setEditor({ ...editorFromRequest(operation.pending.payload), procedure: operation.pending.procedure,
        fromProcedure: Boolean(operation.pending.procedure) });
      setDirty(true);
    }
  }, [operation.pending]);
  const unsaved = dirty || operation.locked || busy || publicationDirty || decisionDirty;
  useEffect(() => {
    onDirtyChange(unsaved);
    return () => onDirtyChange(false);
  }, [unsaved, onDirtyChange]);
  const locked = busy || operation.locked || publicationDraft !== null;
  async function run(action: () => Promise<void>) {
    if (actionLock.current || operation.locked || publicationDraft !== null) return;
    actionLock.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      if (alive.current)
        setError(errorText(e, "Estimate request failed."));
    } finally {
      actionLock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  function edit(patch: Partial<Editor>) {
    if (!editor || locked) return;
    setEditor({ ...editor, ...patch });
    setDirty(true);
    setReviewed(false);
  }
  function editLine(index: number, patch: Partial<EditorLine>) {
    if (!editor) return;
    edit({
      lines: editor.lines.map((l, i) => (i === index ? { ...l, ...patch } : l)),
    });
  }
  function newDraft(fromProcedure = false) {
    if (locked || dirty) return;
    const context = fromProcedure ? procedureContext?.data : undefined;
    if (fromProcedure && (!context || reviewing || existing || hasInvoice)) return;
    const fee = fromProcedure && offer ? procedureLine(offer) : undefined;
    setEditor({
      estimateId: crypto.randomUUID(),
      petId: context?.pet.id ?? "",
      procedure: fee && source ? { ...source, line_id: fee.id } : undefined,
      fromProcedure,
      expectedVersion: null,
      title: context?.procedure.name ?? "",
      notes: "",
      terms: "",
      acceptBy: "",
      lines: fee ? [fee] : [],
    });
    setDirty(true);
    setReviewed(false);
    setCompareRequired(false);
    setComparison(null);
    setHistory(null);
    setHistoryRows([]);
    setError("");
  }
  function useCurrentFee() {
    if (!source || !offer || !editor || !editor.fromProcedure || reviewing || hasInvoice) return;
    const index = editor.lines.findIndex(l => l.id === editor.procedure?.line_id);
    const fee = procedureLine(offer, editor.procedure?.line_id, editor.lines[index]?.quantity);
    edit({
      procedure: { ...source, line_id: fee.id },
      lines: index < 0 ? [fee, ...editor.lines] : editor.lines.map((l, i) => i === index ? fee : l),
    });
  }
  async function open(id: string) {
    await run(async () => {
      const expectedPatient = procedureContext?.data?.pet.id;
      const r = await api.read(id);
      if (!r) throw new Error("Draft unavailable.");
      if (expectedPatient && r.pet_id !== expectedPatient) {
        throw new Error("This estimate belongs to another patient.");
      }
      if (expectedPatient && (existing?.estimate_id !== id || existing.draft_version !== r.version)) {
        refreshVisit();
        throw new Error("The linked revision changed. Review the refreshed visit.");
      }
      if (alive.current) {
        setEditor({ ...editorFromDraft(r), procedure: existing?.source, fromProcedure: Boolean(existing) });
        setDirty(false);
        setReviewed(false);
        setCompareRequired(false);
        setComparison(null);
        setHistory(null);
        setHistoryRows([]);
      }
    });
  }
  async function openPublication() {
    if (!editor || locked || dirty || compareRequired || editor.expectedVersion === null) return;
    const estimateId = editor.estimateId;
    await run(async () => {
      const saved = await api.read(estimateId);
      if (!saved) throw new Error("Saved draft unavailable. Refresh the draft list before publication review.");
      if (!alive.current) return;
      if (editor.procedure && (saved.version !== editor.expectedVersion ||
          saved.pet_id !== editor.petId || saved.id !== editor.estimateId)) {
        refreshVisit();
        throw new Error("The saved procedure estimate changed. Reopen the current revision.");
      }
      // Mount locked until the child reports its restored recovery state. This
      // prevents closing over an unresolved publication before its first effect.
      setPublicationDirty(true);
      setDecisionDirty(true);
      setPublicationDraft(saved);
      setEditor({ ...editorFromDraft(saved), procedure: editor.procedure, fromProcedure: editor.fromProcedure });
      setReviewed(false);
      setHistory(null);
      setHistoryRows([]);
    });
  }
  function closePublication() {
    if (publicationDirty || decisionDirty || busy || !publicationDraft) return;
    setPublicationDraft(null);
    refreshVisit();
  }
  function addLine() {
    const p = products.find((p) => p.id === selectedProduct);
    if (!p || !editor || editor.lines.length >= 100) return;
    if (editor.lines.some(l => l.id === editor.procedure?.line_id && l.product_id === p.id)) {
      setError("This procedure already includes that service. Review its quantity instead.");
      return;
    }
    edit({
      lines: [
        ...editor.lines,
        {
          id: crypto.randomUUID(),
          product_id: p.id,
          product_version: p.version,
          description: p.name,
          kind: p.kind,
          unit: p.unit,
          quantity: "1",
          pricingKind: "unit",
          dollars: dollars(p.unit_price_cents),
          pricing_reason: "",
        },
      ],
    });
    setSelectedProduct("");
  }
  function request(): EstimateRequest {
    if (!editor) throw new Error("Open a draft first.");
    return {
      estimate_id: editor.estimateId,
      client_id: clientId,
      pet_id: editor.petId,
      expected_version: editor.expectedVersion,
      fields: fieldsValue(editor),
    };
  }
  async function compare() {
    if (!editor) return;
    await run(async () => {
      const [r] = await Promise.all([
        api.read(editor.estimateId),
        loadChoices(catalogSearch, patientSearch),
      ]);
      if (alive.current) setComparison({ draft: r });
    });
  }
  function useComparedVersion() {
    if (!editor || !comparison || locked) return;
    if (comparison.draft && comparison.draft.pet_id !== editor.petId) {
      setError("Patient identity differs. Open the current draft instead.");
      return;
    }
    setEditor({
      ...editor,
      expectedVersion: comparison.draft?.version ?? null,
    });
    setCompareRequired(false);
    setComparison(null);
    setReviewed(false);
    setDirty(true);
  }
  function validateReview() {
    if (locked) return;
    try {
      const q = request();
      if (editor?.fromProcedure) {
        const line = q.fields.lines.find(l => l.id === editor.procedure?.line_id);
        if (!source || !editor.procedure || reviewing || hasInvoice ||
            source.review_id !== editor.procedure.review_id || source.appointment_id !== editor.procedure.appointment_id ||
            source.encounter_id !== editor.procedure.encounter_id || source.procedure_id !== editor.procedure.procedure_id ||
            visit?.pet_id !== editor.petId || (existing && existing.estimate_id !== editor.estimateId) || !line ||
            (item?.pricing?.service && (item.pricing.service.id !== line.product_id ||
              item.pricing.service.version !== line.product_version || !serviceTotalCents(item.pricing.service, line.quantity)))) {
          throw new Error("Review the current procedure, fee and linked invoice before saving this draft.");
        }
      }
      api.parseOperation({
        id: crypto.randomUUID(),
        kind: "save_estimate_draft",
        payload: q,
        ...(editor?.procedure && { procedure: editor.procedure }),
      });
      for (const l of q.fields.lines) {
        const p = products.find((p) => p.id === l.product_id);
        if (p && p.version !== l.product_version)
          throw new Error(
            "A selected catalog version changed. Review and adopt its current unit and version explicitly.",
          );
        if (
          p &&
          l.pricing.kind === "unit" &&
          l.pricing.unit_price_cents !== String(p.unit_price_cents) &&
          !l.pricing_reason
        )
          throw new Error(
            "Explain the unit price change in the pricing reason before saving.",
          );
      }
      setReviewed(true);
      setError("");
    } catch (e) {
      setError(errorText(e, "Complete valid draft fields."));
    }
  }
  return (
    <section
      aria-label="Household estimates"
      className="space-y-4 rounded-lg border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Estimates</h2>
          <p className="text-sm text-muted-foreground">
            Draft planning only. Saving does not approve care, reserve stock,
            create charges or request payment.
          </p>
        </div>
        {!procedureContext?.requested && (
          <Button disabled={locked || dirty} onClick={() => newDraft()}>
            New estimate draft
          </Button>
        )}
      </div>
      {procedureContext?.requested && (
        <section aria-label="Estimate from planned procedure" className="space-y-2 rounded-md border p-3">
          {procedureContext.isError ? (
            <p role="alert" className="text-sm text-destructive">
              The planned procedure could not be verified for this household.
            </p>
          ) : procedureContext.data ? (
            <>
              <h3 className="font-medium">
                {procedureContext.data.pet.name} · {procedureContext.data.procedure.name}
              </h3>
              <p className="text-sm text-muted-foreground">
                Review the charges and terms before requesting the client’s estimate decision.
                Clinical consent is handled separately.
              </p>
              {item && visit ? (
                <ProcedureBillingOverview item={item} petId={visit.pet_id} appointmentId={visit.appointment_id} />
              ) : !reviewing && (
                <p className="text-sm">No verified fee is available. You can prepare notes, but saving a linked draft requires a reviewed fee.</p>
              )}
              {existing && visit && item && !hasInvoice && (
                existing.status === "draft" || existing.status === "withdrawn" ? (
                  <details className="space-y-2 rounded-md border p-3 text-sm" key={retirementKey}>
                    <summary className="min-h-11 cursor-pointer py-2">Retire estimate proposal</summary>
                    <p>Keep this revision and its decisions in history. Review any required clinical consent again after retirement.</p>
                    <label className="block">
                      Reason for retiring this estimate
                      <Input maxLength={1000} value={retirementReason} disabled={locked || dirty || reviewing}
                        onChange={event => setRetirement({ id: retirementKey, reason: event.target.value })} />
                    </label>
                    <Button variant="outline" disabled={locked || dirty || reviewing || !retirementReason.trim()}
                      onClick={() => void run(async () => {
                        try {
                          const retired = await billingRpc("retire_procedure_estimate", {
                            p_actor_id: actor, p_client_id: clientId, p_pet_id: visit.pet_id,
                            p_appointment_id: visit.appointment_id, p_procedure_id: item.procedure_id,
                            p_estimate_id: existing.estimate_id, p_draft_version: existing.draft_version,
                            p_reason: retirementReason.trim(),
                          });
                          if (retired !== existing.estimate_id) throw new Error("Review the latest estimate before continuing.");
                          setEditor(null);
                          setHistory(null);
                          setHistoryRows([]);
                          setRetirement({ id: "", reason: "" });
                        } finally {
                          refreshVisit();
                        }
                      })}>
                      Confirm estimate retirement
                    </Button>
                  </details>
                ) : (
                  <p className="text-sm">To retire this proposal, open it and withdraw the current publication first.</p>
                )
              )}
              {source && item?.pricing?.decision === "case_specific" && !hasInvoice && (
                <ProcedureServicePicker selected={caseService} onSelect={setCaseService} />
              )}
              <div className="flex flex-wrap gap-2">
                {existing ? (
                  <Button variant="outline" disabled={locked || dirty || reviewing} onClick={() => void open(existing.estimate_id)}>
                    Open linked estimate revision {existing.draft_version}
                  </Button>
                ) : !hasInvoice && (!source || offer) && (
                  <Button variant="outline" disabled={locked || dirty || reviewing} onClick={() => newDraft(true)}>
                    Start estimate for planned procedure
                  </Button>
                )}
                {hasInvoice && <p className="text-sm">Resolve the linked invoice before changing the estimate.</p>}
                <Button variant="outline" disabled={locked || reviewing} onClick={refreshVisit}>Refresh visit billing</Button>
                {visit && item && (hasInvoice || existing?.status === "accepted") && !dirty && (
                  <Button variant="outline" asChild>
                    <Link to={procedureBillingHref(clientId, "invoices", { ...visit, procedure_id: item.procedure_id })}>
                      {hasInvoice ? "Review linked invoice" : "Review accepted service for invoicing"}
                    </Link>
                  </Button>
                )}
              </div>
            </>
          ) : (
            <p role="status" className="text-sm">Verifying planned procedure…</p>
          )}
          <Button asChild variant="outline">
            <Link to={householdHref(clientId, "billing", "estimates")}>All household estimates</Link>
          </Button>
        </section>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {operation.error && (
        <p role="alert" className="text-destructive">
          {operation.error}
        </p>
      )}
      {operation.notice && <p role="status">{operation.notice}</p>}
      {!procedureContext?.requested && <div className="space-y-2">
        <h3 className="font-medium">Saved drafts</h3>
        {page?.drafts.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No estimate drafts saved.
          </p>
        )}
        {procedureContext
          ? <HouseholdDraftList actor={actor} clientId={clientId} drafts={page?.drafts ?? []}
              disabled={locked || dirty} onOpen={id => void open(id)} />
          : page?.drafts.map((d) => (
          <Button
            key={d.id}
            variant="outline"
            disabled={locked || dirty}
            onClick={() => void open(d.id)}
          >
            {d.fields.title} · revision {d.version} · {money(d.total_cents)}
          </Button>
        ))}
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={locked || dirty}
            onClick={() => void run(() => loadList())}
          >
            Refresh first draft page
          </Button>
          {page?.has_more && (
            <Button
              variant="outline"
              disabled={locked || dirty}
              onClick={() => void run(() => loadList(page.next_cursor))}
            >
              Older draft page
            </Button>
          )}
        </div>
      </div>}
      {editor && (
        <div className="space-y-4 border-t pt-4">
          <h3 className="font-semibold">
            Draft estimate{" "}
            {editor.expectedVersion === null
              ? "· unsaved"
              : `· editing revision ${editor.expectedVersion}`}
          </h3>
          <p className="break-all text-xs text-muted-foreground">
            {editor.estimateId}
          </p>
          {editor.fromProcedure && (
            <div className="space-y-2 text-sm">
              <p>{editor.procedure
                ? "This estimate is linked to the visit. The reviewed service uses the saved catalog unit and price."
                : "Select a reviewed service for this procedure before saving."}</p>
              {offer && source && !hasInvoice && (!editor.procedure || editor.procedure.review_id !== source.review_id ||
                !editor.lines.some(l => l.id === editor.procedure?.line_id && l.product_id === offer.id && l.product_version === offer.version)) && (
                <Button variant="outline" disabled={locked || reviewing} onClick={useCurrentFee}>
                  Apply reviewed service · {offer.name} · {money(String(offer.unit_price_cents))}
                </Button>
              )}
            </div>
          )}
          <fieldset disabled={locked || Boolean(editor.fromProcedure && hasInvoice)} className="space-y-4">
            <div className="grid gap-3 md:grid-cols-2">
              <label>
                Estimate title
                <Input
                  value={editor.title}
                  onChange={(e) => edit({ title: e.target.value })}
                />
              </label>
              <label>
                Acceptance deadline
                <Input
                  type="date"
                  value={editor.acceptBy}
                  onChange={(e) => edit({ acceptBy: e.target.value })}
                />
              </label>
            </div>
            <p className="text-xs text-muted-foreground">
              The deadline will apply through that date in Mountain Time. A past
              deadline can be retained in a draft.
            </p>
            {editor.expectedVersion === null && !editor.fromProcedure ? (
              <>
                <label>
                  Find household patient
                  <Input
                    value={patientSearch}
                    onChange={(e) => setPatientSearch(e.target.value)}
                  />
                </label>
                <Button
                  variant="outline"
                  onClick={() =>
                    void run(() => loadChoices(catalogSearch, patientSearch))
                  }
                >
                  Search household patients
                </Button>
                <label className="block">
                  Patient
                  <select
                    className="block w-full rounded-md border bg-background p-2"
                    value={editor.petId}
                    onChange={(e) => edit({ petId: e.target.value })}
                  >
                    <option value="">Choose active household patient</option>
                    {patients.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                    {editor.petId &&
                      !patients.some((p) => p.id === editor.petId) && (
                        <option value={editor.petId}>
                          Previously selected patient · {editor.petId}
                        </option>
                      )}
                  </select>
                </label>
                {patientsMore && (
                  <p>More than 100 matching patients; refine the search.</p>
                )}
              </>
            ) : (
              <p>
                Patient:{" "}
                {(procedureContext?.data?.pet.id === editor.petId ? procedureContext.data.pet.name : undefined) ??
                  patients.find((p) => p.id === editor.petId)?.name ??
                  editor.petId}{" "}
                · fixed for this estimate
              </p>
            )}
            <label className="block">
              Draft notes
              <Textarea
                value={editor.notes}
                onChange={(e) => edit({ notes: e.target.value })}
              />
            </label>
            <label className="block">
              Estimate terms and exclusions
              <Textarea
                value={editor.terms}
                onChange={(e) => edit({ terms: e.target.value })}
              />
            </label>
            <div className="space-y-2">
              <label>
                Find active catalog product
                <Input
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                />
              </label>
              <Button
                variant="outline"
                onClick={() =>
                  void run(() => loadChoices(catalogSearch, patientSearch))
                }
              >
                Search catalog
              </Button>
              {catalogMore && (
                <p>
                  Showing the first 50 matches; refine the search to find
                  another product.
                </p>
              )}
              <label className="block">
                Catalog product
                <select
                  className="block w-full rounded-md border bg-background p-2"
                  value={selectedProduct}
                  onChange={(e) => setSelectedProduct(e.target.value)}
                >
                  <option value="">Choose product</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.unit} · {money(String(p.unit_price_cents))}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                variant="outline"
                disabled={!selectedProduct || editor.lines.length >= 100}
                onClick={addLine}
              >
                Add estimate line
              </Button>
            </div>
            {editor.lines.map((l, index) => {
              const p = products.find((p) => p.id === l.product_id);
              const linked = editor.procedure?.line_id === l.id;
              return (
                <fieldset
                  key={l.id}
                  className="space-y-3 rounded-md border p-3"
                >
                  <legend className="px-1 font-medium">Line {index + 1}{linked && " · Planned procedure"}</legend>
                  <p className="text-sm text-muted-foreground">
                    {l.kind} · {l.unit} · catalog revision {l.product_version}
                  </p>
                  {!linked && p && p.version !== l.product_version && (
                    <div role="alert">
                      <p>
                        Current catalog revision is {p.version}, unit {p.unit},
                        unit price {money(String(p.unit_price_cents))}. Your
                        chosen description and price are retained.
                      </p>
                      <Button
                        variant="outline"
                        onClick={() =>
                          editLine(index, {
                            product_version: p.version,
                            kind: p.kind,
                            unit: p.unit,
                          })
                        }
                      >
                        Use current catalog unit and revision for line{" "}
                        {index + 1}
                      </Button>
                    </div>
                  )}
                  <label className="block">
                    Description for line {index + 1}
                    <Input
                      readOnly={linked}
                      value={l.description}
                      onChange={(e) =>
                        editLine(index, { description: e.target.value })
                      }
                    />
                  </label>
                  <div className="grid gap-3 md:grid-cols-3">
                    <label>
                      Quantity for line {index + 1}
                      <Input
                        inputMode="decimal"
                        value={l.quantity}
                        onChange={(e) =>
                          editLine(index, { quantity: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Pricing for line {index + 1}
                      <select
                        className="block w-full rounded-md border bg-background p-2"
                        disabled={linked}
                        value={l.pricingKind}
                        onChange={(e) =>
                          editLine(index, {
                            pricingKind: e.target
                              .value as EditorLine["pricingKind"],
                          })
                        }
                      >
                        <option value="unit">Per unit</option>
                        <option value="allocated">
                          Whole-line allocated amount
                        </option>
                      </select>
                    </label>
                    <label>
                      {l.pricingKind === "unit"
                        ? "Unit price"
                        : "Whole-line amount"}{" "}
                      in dollars for line {index + 1}
                      <Input
                        inputMode="decimal"
                        readOnly={linked}
                        value={l.dollars}
                        onChange={(e) =>
                          editLine(index, { dollars: e.target.value })
                        }
                      />
                    </label>
                  </div>
                  <label className="block">
                    Pricing reason for line {index + 1}
                    <Textarea
                      readOnly={linked}
                      value={l.pricing_reason}
                      onChange={(e) =>
                        editLine(index, { pricing_reason: e.target.value })
                      }
                    />
                  </label>
                  <p className="text-xs text-muted-foreground">
                    A reason is required for allocated pricing, zero amounts, or
                    a unit price different from the selected catalog price.
                    Allocated pricing preserves the actual quantity. Only staff see the reason.
                  </p>
                  <p>Line total: {safeLine(l)}</p>
                  <Button disabled={linked}
                    variant="outline"
                    onClick={() =>
                      edit({
                        lines: editor.lines.filter((_, i) => i !== index),
                      })
                    }
                  >
                    Remove line {index + 1}
                  </Button>
                </fieldset>
              );
            })}
            <p className="font-semibold">
              Draft total: {safeTotal(editor.lines)}
            </p>
          </fieldset>
          {compareRequired && (
            <div className="space-y-2 rounded-md border p-3">
              <p role="status">
                Review the current saved revision and catalog before another
                save. Your edits are retained.
              </p>
              <Button
                variant="outline"
                disabled={locked}
                onClick={() => void compare()}
              >
                Load current revision for comparison
              </Button>
              {comparison && (
                <>
                  <p>
                    {comparison.draft
                      ? `Current saved revision ${comparison.draft.version}: ${comparison.draft.fields.title} · ${money(comparison.draft.total_cents)}`
                      : "No saved draft exists for this estimate ID."}
                  </p>
                  {comparison.draft && (
                    <EstimateFieldsSummary fields={comparison.draft.fields} />
                  )}
                  <Button disabled={locked} onClick={useComparedVersion}>
                    Keep my edits against this current revision
                  </Button>
                </>
              )}
            </div>
          )}
          {!operation.pending && (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={locked || !dirty || compareRequired || Boolean(editor.fromProcedure && (!editor.procedure || hasInvoice || reviewing))}
                onClick={validateReview}
              >
                Review draft save
              </Button>
              {reviewed && (
                <>
                  <p className="text-sm">
                    Save the displayed patient, terms and {editor.lines.length}{" "}
                    lines for {safeTotal(editor.lines)} as a new draft revision.
                  </p>
                  <Button
                    disabled={locked || compareRequired || Boolean(editor.fromProcedure && (!editor.procedure || hasInvoice || reviewing))}
                    onClick={() => void operation.save(request(), editor.procedure)}
                  >
                    Save reviewed draft
                  </Button>
                </>
              )}
              <Button
                variant="outline"
                disabled={locked}
                onClick={() => {
                  if (locked) return;
                  if (
                    !dirty ||
                    window.confirm(
                      "Discard unsent estimate edits? Submitted recovery requests remain saved.",
                    )
                  ) {
                    setEditor(null);
                    setDirty(false);
                    setReviewed(false);
                    setHistory(null);
                    setHistoryRows([]);
                  }
                }}
              >
                Close draft editor
              </Button>
            </div>
          )}
          {operation.pending && (
            <div className="space-y-2 rounded-md border p-3">
              <p className="break-all text-sm">
                Original save request {operation.pending.id}
              </p>
              <Button
                disabled={operation.busy || operation.blocked}
                onClick={() => void operation.recover()}
              >
                Recover original estimate save
              </Button>
              {operation.retryable && (
                <Button
                  variant="outline"
                  disabled={operation.busy || operation.blocked}
                  onClick={() => void operation.retry()}
                >
                  Retry identical estimate save
                </Button>
              )}
              <Button
                variant="outline"
                disabled={operation.busy || operation.blocked}
                onClick={() => void operation.close()}
              >
                Resolve or close original estimate save
              </Button>
            </div>
          )}
          {editor.expectedVersion !== null && !publicationDraft && (
            <Button
              variant="outline"
              disabled={locked || dirty || compareRequired}
              onClick={() => void openPublication()}
            >
              Review publication and history
            </Button>
          )}
          {editor.expectedVersion !== null && !dirty && editor.lines.some(l => l.pricing_reason.trim()) && (
            <EstimateSpecialPrices key={`${editor.estimateId}:${editor.expectedVersion}`} api={api} estimateId={editor.estimateId} />
          )}
          <div className="space-y-2">
            <h4 className="font-medium">Immutable revision history</h4>
            <Button
              variant="outline"
              disabled={locked || editor.expectedVersion === null}
              onClick={() =>
                void run(async () => {
                  const h = await api.history(editor.estimateId);
                  if (alive.current) {
                    setHistory(h);
                    setHistoryRows(h.revisions);
                  }
                })
              }
            >
              Load revision history
            </Button>
            {historyRows.map((d) => (
              <details key={d.version} className="rounded-md border p-3">
                <summary>
                  Revision {d.version} · {money(d.total_cents)} ·{" "}
                  {new Date(d.updated_at).toLocaleString()}
                </summary>
                <p className="text-xs">Recorded by {staffNames[d.updated_by] ?? "staff"}</p>
                <EstimateFieldsSummary fields={d.fields} />
              </details>
            ))}
            {history?.has_more && (
              <Button
                variant="outline"
                disabled={locked}
                onClick={() =>
                  void run(async () => {
                    const h = await api.history(
                      editor.estimateId,
                      history.next_before_version,
                    );
                    if (alive.current) {
                      setHistory(h);
                      setHistoryRows((rows) => [...rows, ...h.revisions]);
                    }
                  })
                }
              >
                Older revisions
              </Button>
            )}
          </div>
        </div>
      )}
      {publicationDraft && (
        <div className="space-y-3 border-t pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              Draft editing and selection are paused while publication is open.
              Resolve saved publication requests and discard unpublished reviews before closing.
            </p>
            <Button
              variant="outline"
              disabled={publicationDirty || decisionDirty || busy}
              onClick={closePublication}
            >
              Close publication workspace
            </Button>
          </div>
          <EstimatePublicationWorkspace
            draft={publicationDraft}
            onDirtyChange={setPublicationDirty}
          />
          <EstimateDecisionWorkspace
            draft={publicationDraft}
            onDirtyChange={setDecisionDirty}
          />
        </div>
      )}
    </section>
  );
}

function EstimateFieldsSummary({ fields }: FieldsSummaryProps) {
  return (
    <div className="space-y-3 pt-3 text-sm">
      <h5 className="font-semibold">{fields.title}</h5>
      <dl className="space-y-2">
        <div>
          <dt className="font-medium">Acceptance deadline</dt>
          <dd>
            {fields.accept_by} · through the end of this date in Mountain Time
          </dd>
        </div>
        <div>
          <dt className="font-medium">Notes</dt>
          <dd className="whitespace-pre-wrap">
            {fields.notes || "No notes recorded."}
          </dd>
        </div>
        <div>
          <dt className="font-medium">Terms and exclusions</dt>
          <dd className="whitespace-pre-wrap">{fields.terms}</dd>
        </div>
      </dl>
      <ol className="space-y-2">
        {fields.lines.map((line, index) => (
          <li key={line.id} className="rounded-md border p-3">
            <p className="font-medium">
              {index + 1}. {line.description}
            </p>
            <p>
              {line.kind} · {line.quantity} {line.unit}
            </p>
            <p>
              {line.pricing.kind === "unit"
                ? `Unit price: ${money(line.pricing.unit_price_cents)} per ${line.unit}`
                : `Allocated whole-line amount: ${money(line.pricing.amount_cents)}`}
            </p>
            <p>Line amount: {money(estimateLineCents(line))}</p>
            {line.pricing_reason && (
              <p className="whitespace-pre-wrap">
                Pricing reason: {line.pricing_reason}
              </p>
            )}
          </li>
        ))}
      </ol>
      <p className="font-semibold">
        Draft total: {money(estimateTotalCents(fields.lines))}
      </p>
    </div>
  );
}
