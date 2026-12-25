import { InvoiceReminderPanel } from "./reminders/InvoiceReminderPanel";
import { ReconciliationPanel } from "../payments/ReconciliationPanel";
import { PaymentDeliveryPanel } from "../payments/PaymentDeliveryPanel";
import { PaymentCollectionPanel } from "../payments/PaymentCollectionPanel";
import { InvoicePayments } from "../payments/InvoicePayments";
import { DocumentSmsComposer } from "../document-links/DocumentSmsComposer";
import { useEffect, useRef, useState } from "react";
import { Link, useBlocker } from "react-router-dom";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { Database, Tables } from "@/integrations/supabase/types";
import { dollarsToCents, money } from "./money";
import { InvoiceEmailComposer } from "./InvoiceEmailComposer";
import { InvoiceSection } from "./InvoiceSection";
import { invoiceStatusLabel, isDiscardedDraft } from "./invoice-status";
import { refreshMoney } from "./refresh-money";
import { InvoiceDocumentPreview } from "./InvoiceDocumentPreview";
import { householdHref } from "../patient-360/model";
import { useProcedureFinanceContext } from "./use-procedure-finance-context";
import { ProcedureInvoicePanel } from "./ProcedureInvoicePanel";
import { billingRpc, useProcedureOrigins } from "./use-procedure-billing";
import { billingAmount, procedureBillingHref, procedureDraftReview, procedureInvoiceLive, type ProcedureInvoiceOrigin } from "./procedure-billing";

interface HouseholdInvoicesProps {
  clientId: string;
  onDirtyChange?: (dirty: boolean) => void;
  externalNavigationGuard?: boolean;
}
interface PendingOperation {
  run: () => Promise<void>;
  label: string;
  notice?: string;
}
type Invoice = Tables<"billing_invoices">;
interface InvoiceLine extends Tables<"billing_invoice_items"> {
  catalog_products?: { kind: string } | null;
  billing_invoice_item_removals?: { id: string } | null;
}
const selectClass =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
const messageOf = (error: unknown) =>
  error && typeof error === "object" && "message" in error
    ? String(error.message)
    : "Request failed. Retry the same operation when connected.";
const knownRejection = (error: unknown) =>
  error &&
  typeof error === "object" &&
  "code" in error &&
  ["23514", "23503", "42501", "PT409", "22P02", "22003"].includes(
    String(error.code),
  );

export function HouseholdInvoices({ clientId, onDirtyChange, externalNavigationGuard = false }: HouseholdInvoicesProps) {
  const { session } = useAuth();
  const procedureContext = useProcedureFinanceContext(clientId, "invoices");
  const source = procedureContext.data;
  const cache = useQueryClient();
  const [childPending, setChildPending] = useState(false);
  const [procedurePending, setProcedurePending] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [paymentReview, setPaymentReview] = useState<{ invoiceId: string; sourceKey: string } | null>(null);
  const [page, setPage] = useState(0);
  const createId = useRef<string | null>(null);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const unconfirmed = busy || Boolean(createId.current) || childPending || procedurePending;
  useEffect(() => { onDirtyChange?.(unconfirmed); return () => onDirtyChange?.(false); }, [onDirtyChange, unconfirmed]);
  useEffect(() => {
    if (!unconfirmed || externalNavigationGuard) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [unconfirmed, externalNavigationGuard]);
  const invoices = useQuery({
    queryKey: ["household-invoices", clientId, page],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("billing_invoices")
        .select("*")
        .eq("client_id", clientId)
        .order("created_at", { ascending: false })
        .order("id")
        .range(page * 20, page * 20 + 19);
      if (error) throw error;
      return data;
    },
  });
  const linked = procedureContext.item?.invoice;
  const activeLink = procedureInvoiceLive(linked);
  const origins = useProcedureOrigins(session?.user.id, clientId, [], invoices.data?.map(i => i.id) ?? []);
  const issuedIds = invoices.data?.filter((invoice) => invoice.status === "issued" && !activeLink).map((invoice) => invoice.id) ?? [];
  const patientInvoices = useQuery({
    queryKey: ["issued-invoices-for-procedure-patient", session?.user.id, clientId, source?.pet.id, issuedIds],
    enabled: Boolean(source && issuedIds.length),
    retry: false,
    queryFn: async () => {
      if (!source) throw new Error("A verified patient is required.");
      const { data, error } = await supabase.from("billing_invoices")
        .select("id,client_id,billing_invoice_items!inner(pet_id,billing_invoice_item_removals(id))")
        .eq("client_id", clientId)
        .eq("status", "issued")
        .in("id", issuedIds)
        .eq("billing_invoice_items.pet_id", source.pet.id)
        .limit(500, { referencedTable: "billing_invoice_items" });
      if (error) throw error;
      return data.filter((invoice) => invoice.client_id === clientId &&
        invoice.billing_invoice_items.some((item) => item.pet_id === source.pet.id && !item.billing_invoice_item_removals));
    },
  });
  const sourceKey = source ? `${source.encounterId}:${source.procedure.id}` : null;
  const listedInvoices = procedureContext.requested
    ? (invoices.data ?? []).filter((invoice) => patientInvoices.data?.some((match) => invoice.id === match.id))
    : invoices.data ?? [];
  const checkingInvoices = procedureContext.requested &&
    (procedureContext.isFetching || procedureContext.billing.isFetching || patientInvoices.isFetching);
  function openInvoice(id: string) {
    setSelected(id);
    setPaymentReview(sourceKey ? { invoiceId: id, sourceKey } : null);
  }
  async function create() {
    if (locked.current || !session?.user.id) return;
    locked.current = true;
    setBusy(true);
    setError("");
    createId.current ??= crypto.randomUUID();
    try {
      const { data, error } = await supabase.rpc("create_billing_invoice", {
        p_id: createId.current,
        p_client_id: clientId,
      });
      if (error) throw error;
      createId.current = null;
      setSelected(data.id);
      setPage(0);
      await refreshMoney(cache, { clientId });
    } catch (failure) {
      if (knownRejection(failure)) createId.current = null;
      setError(messageOf(failure));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader className="flex flex-wrap gap-3 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle>Invoices</CardTitle>
        {!procedureContext.requested && <Button disabled={busy || childPending} onClick={() => void create()}>
          {busy
            ? "Creating…"
            : createId.current
            ? "Retry creating invoice"
            : "New draft invoice"}
        </Button>}
      </CardHeader>
      <CardContent className="space-y-4">
        {!externalNavigationGuard && <InvoiceNavigationGuard dirty={unconfirmed} />}
        <p className="text-sm text-muted-foreground">
          Open an invoice to take a payment or send it.
        </p>
        {procedureContext.requested && (
          <section aria-label="Payment review from planned procedure" className="space-y-2 rounded-md border p-3">
            {procedureContext.isError ? (
              <p role="alert" className="text-sm text-destructive">The planned procedure could not be verified for this household.</p>
            ) : source ? (
              <>
                <h3 className="font-medium">{source.pet.name} · {source.procedure.name}</h3>
                {procedureContext.visit && procedureContext.item && session && (
                  <ProcedureInvoicePanel
                    key={session.user.id + ":" + sourceKey}
                    actor={session.user.id}
                    visit={procedureContext.visit}
                    item={procedureContext.item}
                    drafts={(invoices.data ?? []).filter(i => i.status === "draft" && i.client_id === clientId)}
                    disabled={busy || childPending || checkingInvoices || invoices.isFetching || invoices.isError}
                    onOpen={openInvoice}
                    onPending={setProcedurePending}
                  />
                )}
                {!procedureContext.item && !checkingInvoices && <p className="text-sm">
                  Linked billing details unavailable. Only independently verified patient invoices can be reviewed.
                </p>}
                <p className="text-sm text-muted-foreground">
                  {activeLink ? "Use the linked invoice." : "Choose an issued invoice with a charge for this patient."} Check all charges and the recipient before preparing a payment link.
                </p>
                <Button variant="outline" disabled={unconfirmed || checkingInvoices} onClick={() => void procedureContext.billing.refetch()}>
                  Refresh visit billing
                </Button>
              </>
            ) : (
              <p role="status" className="text-sm">Verifying planned procedure…</p>
            )}
            <Button asChild variant="outline">
              <Link to={householdHref(clientId, "billing", "invoices")}>All household invoices</Link>
            </Button>
          </section>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {invoices.isPending
          ? <p role="status">Loading invoices…</p>
          : invoices.isError
          ? (
            <p role="alert">
              Invoices unavailable.{" "}
              <Button variant="outline" onClick={() => void invoices.refetch()}>
                Retry invoices
              </Button>
            </p>
          )
          : (
            <>
              <ul className="space-y-2">
                {listedInvoices.map((invoice) => (
                  <li key={invoice.id}>
                    <Button
                      disabled={unconfirmed || checkingInvoices || patientInvoices.isError && procedureContext.requested}
                      variant={selected === invoice.id
                        ? "secondary"
                        : "outline"}
                      className="h-auto w-full justify-start whitespace-normal text-left"
                      onClick={() => openInvoice(invoice.id)}
                    >
                      {procedureContext.requested && "Review payment · "}{new Date(invoice.created_at).toLocaleDateString(
                        "en-US",
                        {
                          timeZone: "America/Denver",
                        },
                      )} · {invoiceStatusLabel(invoice)} · {invoice.total_cents === null
                        ? "Draft charges"
                        : money(invoice.total_cents)} · {invoice.id.slice(0, 8)}
                    </Button>
                    {!procedureContext.requested && origins.data?.invoices.filter(o => o.id === invoice.id).map(origin => (
                      <p key={origin.item_id + ":" + origin.linked_version} className="text-sm text-muted-foreground">
                        {origin.name} · {origin.retired ? "Link removed" : origin.treatment ? "Recorded treatment" : "Planned procedure"}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
              {checkingInvoices && <p role="status">Checking issued invoices for this patient…</p>}
              {source && patientInvoices.isError && (
                <p role="alert">
                  Issued invoices could not be checked.{" "}
                  <Button variant="outline" onClick={() => void patientInvoices.refetch()}>Retry invoice check</Button>
                </p>
              )}
              {!activeLink && !listedInvoices.length && !checkingInvoices && !patientInvoices.isError && (
                source ? <p>No issued invoices with this patient’s charges on this page.</p>
                  : !procedureContext.requested && <p>No invoices on this page.</p>
              )}
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  disabled={unconfirmed || checkingInvoices || !page}
                  onClick={() => setPage((value) => value - 1)}
                >
                  Previous invoices
                </Button>
                <Button
                  variant="outline"
                  disabled={unconfirmed || checkingInvoices || invoices.data.length < 20}
                  onClick={() => setPage((value) => value + 1)}
                >
                  More invoices
                </Button>
              </div>
            </>
          )}
        {selected && (!procedureContext.requested || (paymentReview?.invoiceId === selected &&
          paymentReview.sourceKey === sourceKey && (!activeLink || linked?.invoice_id === selected))) && (
          <InvoiceEditor
            key={selected}
            invoiceId={selected}
            clientId={clientId}
            onPending={setChildPending}
            plannedPaymentPetId={paymentReview?.invoiceId === selected && paymentReview.sourceKey === sourceKey ? source?.pet.id : undefined}
          />
        )}
      </CardContent>
    </Card>
  );
}

interface RemoveProposalProps {
  row: ProcedureInvoiceOrigin;
  disabled: boolean;
  onConfirm: (reason: string) => void;
}
function RemoveProposal({ row, disabled, onConfirm }: RemoveProposalProps) {
  const [reason, setReason] = useState("");
  return (
    <details className="space-y-2 rounded-md border p-3 text-sm">
      <summary className="min-h-11 cursor-pointer py-2">
        {row.treatment ? "Correct treatment link" : "Remove proposed service"} · {row.description} · {billingAmount(row.amount_cents)}
      </summary>
      <p>{row.treatment
        ? "A veterinarian or administrator can remove this association. The treatment charge, stock history and required consent checks remain."
        : "Remove only this proposal. All other invoice items stay on the draft."}</p>
      <label className="block">
        Reason for removal
        <Input value={reason} maxLength={1000} disabled={disabled} onChange={e => setReason(e.target.value)} />
      </label>
      <Button variant="outline" disabled={disabled || !reason.trim()} onClick={() => onConfirm(reason.trim())}>
        {row.treatment ? "Remove association and keep charge" : "Confirm service removal"}
      </Button>
    </details>
  );
}

interface InvoiceEditorProps {
  invoiceId: string;
  clientId: string;
  onPending: (pending: boolean) => void;
  plannedPaymentPetId?: string;
}
function InvoiceEditor({ invoiceId, clientId, onPending, plannedPaymentPetId }: InvoiceEditorProps) {
  const { session, hasRole } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const cache = useQueryClient();
  const origins = useProcedureOrigins(session?.user.id, clientId, [], [invoiceId]);
  const [serviceSearch, setServiceSearch] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [petId, setPetId] = useState("");
  const [credit, setCredit] = useState("");
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState<PendingOperation | null>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [emailDirty, setEmailDirty] = useState(false);
  const [reminderDirty, setReminderDirty] = useState(false);
  const [smsDirty, setSmsDirty] = useState(false);
  const [paymentDirty, setPaymentDirty] = useState(false);
  const [collectionDirty, setCollectionDirty] = useState(false);
  const [deliveryDirty, setDeliveryDirty] = useState(false);
  const [reconciliationDirty, setReconciliationDirty] = useState(false);
  const [reconciliationAttention, setReconciliationAttention] = useState(false);
  const [reminderAttention, setReminderAttention] = useState(false);
  const paymentReviewHeading = useRef<HTMLHeadingElement>(null);
  const [attachmentRequestId, setAttachmentRequestId] = useState<string | null>(
    null,
  );
  useEffect(() => setAttachmentRequestId(null), [session?.user.id]);
  useEffect(() => {
    onPending(
      busy ||
        Boolean(pending) ||
        emailDirty ||
        smsDirty ||
        paymentDirty ||
        collectionDirty ||
        reconciliationDirty || reminderDirty || deliveryDirty,
    );
    return () => onPending(false);
  }, [
    busy,
    pending,
    emailDirty,
    reminderDirty,
    smsDirty,
    paymentDirty,
    collectionDirty,
    deliveryDirty,
    reconciliationDirty,
    onPending,
  ]);
  const invoice = useQuery({
    queryKey: ["invoice", invoiceId, clientId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("billing_invoices")
        .select("*")
        .eq("id", invoiceId)
        .eq("client_id", clientId)
        .single();
      if (error) throw error;
      return data;
    },
  });
  const details = useQuery({
    queryKey: ["invoice-details", invoiceId],
    queryFn: async () => {
      const items: InvoiceLine[] = [];
      const credits: Tables<"billing_credits">[] = [];
      for (let offset = 0;; offset += 500) {
        const { data, error } = await supabase
          .from("billing_invoice_items")
          .select("*,catalog_products(kind),billing_invoice_item_removals(id)")
          .eq("invoice_id", invoiceId)
          .order("created_at")
          .order("id")
          .range(offset, offset + 499);
        if (error) throw error;
        items.push(...data.filter((item) => !item.billing_invoice_item_removals));
        if (data.length < 500) break;
      }
      for (let offset = 0;; offset += 500) {
        const { data, error } = await supabase
          .from("billing_credits")
          .select("*")
          .eq("invoice_id", invoiceId)
          .order("created_at")
          .order("id")
          .range(offset, offset + 499);
        if (error) throw error;
        credits.push(...data);
        if (data.length < 500) break;
      }
      return { items, credits };
    },
  });
  const linkedOrigins = origins.isError ? [] : (origins.data?.invoices ?? []);
  const verifiesPaymentPatient = Boolean(plannedPaymentPetId &&
    (details.data?.items.some((item) => item.pet_id === plannedPaymentPetId) ||
      (invoice.data?.status === "draft" && linkedOrigins.some(o => !o.retired && o.pet_id === plannedPaymentPetId))));
  const showPaymentReview = invoice.data?.status === "issued" && verifiesPaymentPatient;
  useEffect(() => {
    if (!showPaymentReview) return;
    const heading = paymentReviewHeading.current;
    heading?.scrollIntoView({ block: "start" });
    heading?.focus({ preventScroll: true });
  }, [showPaymentReview]);
  const options = useQuery({
    queryKey: ["invoice-options", clientId, serviceSearch],
    queryFn: async () => {
      const [products, pets] = await Promise.all([
        supabase
          .from("catalog_products")
          .select("*")
          .eq("kind", "service")
          .eq("active", true)
          .ilike("name", `%${serviceSearch.replace(/[%_]/g, "")}%`)
          .order("name")
          .limit(50),
        supabase
          .from("pets")
          .select("id,name")
          .eq("client_id", clientId)
          .order("name"),
      ]);
      if (products.error) throw products.error;
      if (pets.error) throw pets.error;
      return { products: products.data, pets: pets.data };
    },
  });
  async function refresh() {
    await refreshMoney(cache, { invoiceId, clientId });
  }
  /** Resolves true only once the change is confirmed saved. */
  async function run(operation: PendingOperation): Promise<boolean> {
    if (lock.current || !session?.user.id) return false;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    setPending(operation);
    try {
      await operation.run();
      setPending(null);
      setNotice(operation.notice ?? `${operation.label} recorded.`);
      await refresh();
      return true;
    } catch (failure) {
      if (knownRejection(failure)) {
        setPending(null);
        await refresh();
      }
      setError(messageOf(failure));
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  /** Clears a form only after its change is saved, including after a retry. */
  function clearing(save: () => Promise<void>, clear: () => void): () => Promise<void> {
    return async () => {
      await save();
      clear();
    };
  }
  function rpc<N extends keyof Database["public"]["Functions"]>(
    name: N,
    args: Database["public"]["Functions"][N]["Args"],
  ): () => Promise<void> {
    return async () => {
      const { error } = await supabase.rpc(name, args);
      if (error) throw error;
    };
  }
  function addService() {
    if (
      !serviceId ||
      !Number.isFinite(Number(quantity)) ||
      Number(quantity) <= 0
    ) {
      setError("Choose a service and positive quantity.");
      return;
    }
    const name = options.data?.products.find((product) => product.id === serviceId)?.name ?? "Service";
    void run({
      label: "Service charge",
      notice: `${name} added.`,
      run: clearing(rpc("add_invoice_service", {
        p_id: crypto.randomUUID(),
        p_invoice_id: invoiceId,
        p_pet_id: petId || null,
        p_product_id: serviceId,
        p_quantity: Number(quantity),
      }), () => { setServiceId(""); setQuantity("1"); }),
    });
  }
  function addCredit() {
    try {
      const amount = dollarsToCents(credit);
      if (!reason.trim()) throw new Error("A reason is required.");
      void run({
        label: "Accounting credit",
        notice: `${money(amount)} credit recorded.`,
        run: clearing(rpc("credit_billing_invoice", {
          p_id: crypto.randomUUID(),
          p_invoice_id: invoiceId,
          p_amount_cents: amount,
          p_reason: reason.trim(),
        }), () => { setCredit(""); setReason(""); }),
      });
    } catch (failure) {
      setError(messageOf(failure));
    }
  }
  if (invoice.isPending || details.isPending || (plannedPaymentPetId && origins.isPending)) {
    return <p role="status">Loading invoice details…</p>;
  }
  if (!invoice.data || !details.data) {
    return (
      <p role="alert">
        Invoice details unavailable.{" "}
        <Button onClick={() => void refresh()}>Retry invoice details</Button>
      </p>
    );
  }
  if (plannedPaymentPetId && !verifiesPaymentPatient) {
    return <p role="alert">This invoice has no verified charge for the selected patient.</p>;
  }
  const record: Invoice = invoice.data;
  const discarded = isDiscardedDraft(record);
  const settled = record.status === "issued" || (record.status === "void" && !discarded);
  const canRemove = (item: InvoiceLine) => record.status === "draft" && item.catalog_products?.kind === "service" &&
    !linkedOrigins.some((origin) => origin.item_id === item.id);
  const { suggestions, reviewedItems, stale } = procedureDraftReview(record, details.data.items, linkedOrigins);
  const total = record.total_cents ?? (details.data.items.reduce((sum, item) => sum + item.amount_cents, 0) +
    suggestions.reduce((sum, item) => sum + Number(item.amount_cents), 0));
  if (!Number.isSafeInteger(total)) {
    return <p role="alert">The invoice total exceeds the supported display range. Review the proposed amounts.</p>;
  }
  const credits = details.data.credits.reduce(
    (sum, item) => sum + item.amount_cents,
    0,
  );
  const readFailed = invoice.isError || details.isError || stale || Boolean(plannedPaymentPetId && origins.isError);
  const disabled = busy ||
    Boolean(pending) ||
    emailDirty ||
    smsDirty ||
    paymentDirty ||
    collectionDirty ||
    reconciliationDirty || reminderDirty || deliveryDirty ||
    readFailed;
  return (
    <section
      aria-label="Invoice details"
      className="space-y-4 rounded-md border p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Invoice {invoiceId.slice(0, 8)}</h3>
        <Badge variant="outline">{invoiceStatusLabel(record)}</Badge>
        <InvoiceDocumentPreview
          key={session?.user.id}
          invoiceId={invoiceId}
          clientId={clientId}
          disabled={disabled}
        />
      </div>
      <p className="text-xs text-muted-foreground break-all">
        Record ID: {invoiceId} · Revision {record.version}
      </p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {linkedOrigins.map(o => (
        <p key={o.item_id + ":" + o.linked_version} className="text-sm">
          {o.retired ? o.treatment ? "Treatment link removed, charge retained" : "Service proposal removed"
            : o.treatment ? "Recorded treatment" : "Planned procedure"} ·{" "}
          <Link className="text-primary underline" to={procedureBillingHref(clientId, "invoices", o)}>{o.name}</Link>
        </p>
      ))}
      {notice && <p role="status">{notice}</p>}
      {readFailed && (
        <p role="alert">
          Current invoice details could not be refreshed. Your open work is
          retained; reload current details before continuing.{" "}
          <Button variant="outline" onClick={() => void refresh()}>
            Retry current invoice details
          </Button>
        </p>
      )}
      {pending && (
        <div className="space-y-2">
          <p className="text-sm">
            The last request has not been confirmed. Retry the same request
            before starting another change.
          </p>
          <Button disabled={busy} onClick={() => void run(pending)}>
            Retry {pending.label.toLowerCase()}
          </Button>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Invoice line items</caption>
          <thead>
            <tr>
              <th className="px-1 py-2 md:px-2">Description</th>
              <th className="hidden p-2 md:table-cell">Quantity</th>
              <th className="hidden p-2 md:table-cell">Unit price</th>
              <th className="px-1 py-2 md:px-2">Amount</th>
              {record.status === "draft" && <th className="px-1 py-2 md:px-2"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {details.data.items.map((item) => (
              <tr key={item.id} className="border-t">
                <td className="px-1 py-2 md:px-2">
                  {item.description}
                  <span className="block text-xs text-muted-foreground md:hidden">{item.quantity} × {money(item.unit_price_cents)}</span>
                </td>
                <td className="hidden p-2 md:table-cell">{item.quantity}</td>
                <td className="hidden p-2 md:table-cell">{money(item.unit_price_cents)}</td>
                <td className="px-1 py-2 md:px-2">{money(item.amount_cents)}</td>
                {record.status === "draft" && (
                  <td className="px-1 py-2 md:px-2">
                    {canRemove(item) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Remove ${item.description}`}
                        disabled={disabled || origins.isFetching}
                        onClick={() => void run({
                          label: "Charge removal",
                          notice: `${item.description} removed.`,
                          run: rpc("remove_invoice_line", {
                            p_item_id: item.id, p_invoice_id: invoiceId, p_expected_version: record.version,
                          }),
                        })}
                      >
                        Remove
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {suggestions.map(item => (
              <tr key={item.item_id} className="border-t">
                <td className="px-1 py-2 md:px-2">
                  {item.description} · Proposed service
                  <span className="block text-xs text-muted-foreground md:hidden">{item.quantity} × {billingAmount(item.unit_price_cents)}</span>
                </td>
                <td className="hidden p-2 md:table-cell">{item.quantity}</td>
                <td className="hidden p-2 md:table-cell">{billingAmount(item.unit_price_cents)}</td>
                <td className="px-1 py-2 md:px-2">{billingAmount(item.amount_cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="grid gap-3 sm:grid-cols-3">
        <div>
          <dt>Charges</dt>
          <dd className="font-semibold">{money(total)}</dd>
        </div>
        <div>
          <dt>Accounting credits</dt>
          <dd>{money(credits)}</dd>
        </div>
        <div>
          <dt>Net charges</dt>
          <dd>{money(record.status === "void" ? 0 : total - credits)}</dd>
        </div>
      </dl>
      {record.status === "draft" && (
        <>
          {options.isPending
            ? <p>Loading services…</p>
            : options.isError
            ? (
              <p role="alert">
                Services unavailable.{" "}
                <Button onClick={() => void options.refetch()}>
                  Retry services
                </Button>
              </p>
            )
            : (
              <fieldset
                disabled={disabled}
                className="grid gap-3 sm:grid-cols-2"
              >
                <div>
                  <Label htmlFor="invoice-service-search">Find service</Label>
                  <Input
                    id="invoice-service-search"
                    value={serviceSearch}
                    onChange={(event) => {
                      setServiceSearch(event.target.value);
                      setServiceId("");
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    Up to 50 matches.
                  </p>
                </div>
                <div>
                  <Label htmlFor="invoice-service">Service</Label>
                  <select
                    id="invoice-service"
                    className={selectClass}
                    value={serviceId}
                    onChange={(event) => setServiceId(event.target.value)}
                  >
                    <option value="">Choose service</option>
                    {options.data.products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.name} · {money(product.unit_price_cents)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor="invoice-patient">Patient for charge</Label>
                  <select
                    id="invoice-patient"
                    className={selectClass}
                    value={petId}
                    onChange={(event) => setPetId(event.target.value)}
                  >
                    <option value="">Household</option>
                    {options.data.pets.map((pet) => (
                      <option key={pet.id} value={pet.id}>
                        {pet.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor="invoice-quantity">Service quantity</Label>
                  <Input
                    id="invoice-quantity"
                    type="number"
                    min="0.001"
                    step="0.001"
                    value={quantity}
                    onChange={(event) => setQuantity(event.target.value)}
                  />
                </div>
                <Button onClick={addService} disabled={!serviceId}>
                  Add service charge
                </Button>
              </fieldset>
            )}
          <p className="text-sm text-muted-foreground">
            Medication and vaccine charges are added with their patient
            treatment. Issuing posts the proposed services and freezes all charges and their total.
          </p>
          <Button
            disabled={disabled || origins.isFetching || !(details.data.items.length || suggestions.length)}
            onClick={() =>
              void run({
                label: "Invoice issuance",
                run: reviewedItems.length ? async () => {
                  const result = await billingRpc("issue_reviewed_procedure_invoice", {
                    p_actor_id: session?.user.id, p_id: invoiceId, p_expected_version: record.version,
                    p_expected_items: reviewedItems,
                  });
                  if (!result || typeof result !== "object" || !("id" in result) || result.id !== invoiceId ||
                      !("status" in result) || result.status !== "issued" ||
                      !("total_cents" in result) || result.total_cents !== total) {
                    throw new Error("The issued invoice could not be confirmed. Refresh the current invoice.");
                  }
                } : rpc("issue_billing_invoice", {
                  p_id: invoiceId,
                  p_expected_version: record.version,
                }),
              })}
          >
            Issue invoice for {money(total)}
          </Button>
          <InvoiceSection title="Discard draft">
            <p className="text-sm text-muted-foreground">Nothing is billed. The draft closes and stays in the invoice list.</p>
            <Button
              variant="outline"
              disabled={disabled || origins.isFetching}
              onClick={() => void run({
                label: "Draft discard",
                notice: "Draft discarded.",
                run: rpc("discard_invoice_draft", { p_id: invoiceId, p_expected_version: record.version }),
              })}
            >
              Discard this draft
            </Button>
          </InvoiceSection>
          {linkedOrigins.filter(o => !o.retired).map(row => (
            <RemoveProposal key={row.item_id + ":" + row.linked_version} row={row}
              disabled={disabled || origins.isFetching || !session?.user.id}
              onConfirm={reason => void run({
                label: row.treatment ? "Treatment link removal" : "Service proposal removal",
                run: async () => {
                  const result = await billingRpc("retire_procedure_invoice_draft", {
                    p_actor_id: session?.user.id, p_client_id: clientId, p_invoice_id: invoiceId,
                    p_expected_version: record.version, p_reason: reason, p_item_id: row.item_id,
                  });
                  if (!result || typeof result !== "object" || !("invoice_id" in result) ||
                      result.invoice_id !== invoiceId || !("status" in result) || result.status !== "retired" ||
                      !("item_id" in result) || result.item_id !== row.item_id) {
                    throw new Error("Could not verify proposal removal. Retry this request.");
                  }
                },
              })} />
          ))}
        </>
      )}
      {showPaymentReview && (
        <h4 ref={paymentReviewHeading} tabIndex={-1} className="scroll-mt-24 font-semibold">
          Review payment for this invoice
        </h4>
      )}
      {settled && (
        <InvoicePayments
          invoiceId={invoiceId}
          clientId={clientId}
          invoiceTotalCents={record.total_cents}
          canPrepare={record.status === "issued"}
          disabled={busy ||
            Boolean(pending) ||
            emailDirty ||
            smsDirty ||
            collectionDirty ||
            reconciliationDirty || reminderDirty || deliveryDirty ||
            readFailed}
          onDirtyChange={setPaymentDirty}
        />
      )}
      {settled && (
        <InvoiceEmailComposer
          invoiceId={invoiceId}
          clientId={clientId}
          canPrepare={record.status === "issued"}
          disabled={busy ||
            Boolean(pending) ||
            smsDirty ||
            paymentDirty ||
            collectionDirty ||
            reconciliationDirty || reminderDirty || deliveryDirty ||
            readFailed}
          onDirtyChange={setEmailDirty}
          onPaymentHandoff={setAttachmentRequestId}
        />
      )}
      {settled && (
        <DocumentSmsComposer
          family="invoice"
          sourceId={invoiceId}
          clientId={clientId}
          canPrepare={record.status === "issued"}
          disabled={busy ||
            Boolean(pending) ||
            emailDirty ||
            paymentDirty ||
            collectionDirty ||
            reconciliationDirty || reminderDirty || deliveryDirty ||
            readFailed}
          onDirtyChange={setSmsDirty}
        />
      )}
      {settled && (
        <PaymentCollectionPanel
          invoiceId={invoiceId}
          clientId={clientId}
          canPrepare={record.status === "issued"}
          disabled={busy ||
            Boolean(pending) ||
            emailDirty ||
            smsDirty ||
            paymentDirty ||
            reconciliationDirty || reminderDirty || deliveryDirty ||
            readFailed}
          onDirtyChange={setCollectionDirty}
        />
      )}
      {settled && (
        <PaymentDeliveryPanel
          invoiceId={invoiceId}
          clientId={clientId}
          canPrepare={record.status === "issued"}
          attachmentRequestId={attachmentRequestId}
          disabled={busy ||
            Boolean(pending) ||
            emailDirty ||
            smsDirty ||
            paymentDirty ||
            collectionDirty ||
            reconciliationDirty ||
            reminderDirty || readFailed}
          onDirtyChange={setDeliveryDirty}
        />
      )}
      {record.status === "issued" && !isAdmin && (
        <p className="text-sm text-muted-foreground">Ask an administrator to void this invoice or give a credit.</p>
      )}
      {record.status === "issued" && isAdmin && (
        <InvoiceSection title="Correct or void" needsAttention={Boolean(credit || reason)}>
        <fieldset disabled={disabled} className="space-y-3">
          <div>
            <Label htmlFor="invoice-correction-reason">
              Credit or void reason
            </Label>
            <Input
              id="invoice-correction-reason"
              maxLength={2000}
              value={reason}
              onChange={(event) =>
                setReason(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="invoice-credit">Accounting credit (USD)</Label>
            <Input
              id="invoice-credit"
              inputMode="decimal"
              value={credit}
              onChange={(event) =>
                setCredit(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={!reason.trim() || !credit || credits >= total}
              onClick={addCredit}
            >
              Record accounting credit
            </Button>
            <Button
              variant="outline"
              disabled={!reason.trim() || Boolean(credits)}
              onClick={() =>
                void run({
                  label: "Invoice void",
                  notice: "Invoice voided.",
                  run: clearing(rpc("void_billing_invoice", {
                    p_id: invoiceId,
                    p_expected_version: record.version,
                    p_reason: reason.trim(),
                  }), () => { setCredit(""); setReason(""); }),
                })}
            >
              Void invoice and retain history
            </Button>
          </div>
        </fieldset>
        </InvoiceSection>
      )}
      {settled && isAdmin && (
        <InvoiceSection title="Payment problems" needsAttention={reconciliationAttention}>
        <ReconciliationPanel
          invoiceId={invoiceId}
          clientId={clientId}
          disabled={busy || Boolean(pending) || emailDirty || smsDirty ||
            paymentDirty || collectionDirty || deliveryDirty || reminderDirty || readFailed}
          onDirtyChange={setReconciliationDirty}
          onAttentionChange={setReconciliationAttention}
        />
        </InvoiceSection>
      )}
      {settled && (
        <InvoiceSection title="Reminders" needsAttention={reminderAttention}>
        <InvoiceReminderPanel
          invoiceId={invoiceId}
          clientId={clientId}
          issuedAt={record.issued_at}
          canEdit={record.status === "issued"}
          disabled={busy || Boolean(pending) || emailDirty || smsDirty || paymentDirty || collectionDirty || reconciliationDirty || deliveryDirty || readFailed}
          onDirtyChange={setReminderDirty}
          onAttentionChange={setReminderAttention}
        />
        </InvoiceSection>
      )}
      {settled && record.status === "void" && <p>Void reason: {record.void_reason}</p>}
      {Boolean(details.data.credits.length) && (
        <div>
          <h4 className="font-semibold">Credit history</h4>
          <ul className="space-y-2">
            {details.data.credits.map((item) => (
              <li key={item.id}>
                {money(item.amount_cents)} · {item.reason} ·{" "}
                {new Date(item.created_at).toLocaleDateString("en-US", {
                  timeZone: "America/Denver",
                })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

interface InvoiceNavigationGuardProps { dirty: boolean }
function InvoiceNavigationGuard({ dirty }: InvoiceNavigationGuardProps) {
  const blocker = useBlocker(dirty);
  return (<AlertDialog open={blocker.state === "blocked"}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Leave unfinished invoice work?
              </AlertDialogTitle>
              <AlertDialogDescription>
                Unsaved email text will be discarded. A submitted request may
                already be recorded; recover the saved invoice email or review
                invoice history before submitting it again.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel
                onClick={() => blocker.state === "blocked" && blocker.reset()}
              >
                Stay and reconcile
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={() => blocker.state === "blocked" && blocker.proceed()}
              >
                Leave and review later
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>);
}
