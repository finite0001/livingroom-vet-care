import { PriceLockedNote } from "@/hub/features/clinic-settings/PriceLockedNote";
import { usePriceLocked } from "@/hub/features/clinic-settings/use-price-permission";
import { PageTitle } from "@/hub/components/shared/PageTitle";
import { RestockAlerts, RestockSettings } from "./restocking/RestockAlerts";
import { Link } from "react-router-dom";
import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { products, lots, type Product, type LotBalance } from "./api";
import { ControlledDraftPanel } from "../controlled-drugs/ControlledDraftPanel";
import { SupplierIdentityPanel } from "./supplier-imports/SupplierIdentityPanel";
import { CatalogSetupPanel } from "./catalog-setup/catalog-setup-panel";
import { useStockMutation } from "./useStockMutation";
import { readVaccineProfiles } from "../vaccines/api";
import { VaccineProfileForm } from "../vaccines/VaccineProfileForm";
import {
  vaccineProfileQueryKey,
  vaccineProfileSummary,
} from "../vaccines/profile-display";
import {
  centsValue,
  quantityValue,
  denverDate,
  errorMessage,
  practiceTimestamp,
  stockAfterChange,
} from "./stock-policy";
const selectClass =
  "h-10 min-w-0 w-full rounded-md border border-input bg-background px-3 text-sm";
interface FieldProps {
  label: string;
  children: ReactElement<{ id?: string }>;
}
export function StockField({ label, children }: FieldProps) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1">
      <Label htmlFor={id}>{label}</Label>
      {cloneElement(children, { id })}
    </div>
  );
}
function MutationStatus({
  state,
}: {
  state: ReturnType<typeof useStockMutation>;
}) {
  return (
    <>
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      {state.success && (
        <p role="status" className="text-sm text-muted-foreground">
          {state.success}
        </p>
      )}
    </>
  );
}
interface FormLock {
  busy: boolean;
  uncertain: boolean;
}
/** Tells the page when a save is running or unconfirmed, so its form stays open. */
function useReportLock(
  { busy, uncertain }: FormLock,
  onLock?: (locked: boolean) => void,
) {
  const report = useRef(onLock);
  report.current = onLock;
  const locked = busy || uncertain;
  useEffect(() => {
    report.current?.(locked);
    return () => report.current?.(false);
  }, [locked]);
}
/** Moves focus to a form that just opened, so it is on screen and announced. */
function useFocusOnOpen() {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return ref;
}
interface CatalogFormProps {
  product: Product | null;
  onSaved: (name: string) => void;
  onCancel?: () => void;
  onLock?: (locked: boolean) => void;
}
function CatalogForm({ product, onSaved, onCancel, onLock }: CatalogFormProps) {
  const state = useStockMutation("catalog");
  useReportLock(state, onLock);
  const [validation, setValidation] = useState("");
  const priceLocked = usePriceLocked();
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.uncertain) {
      const form = event.currentTarget;
      // A locked form is left out of FormData, so read the field itself.
      const field = form.elements.namedItem("name");
      const name = field instanceof HTMLInputElement ? field.value.trim() : "";
      if (await state.retry()) {
        form.reset();
        onSaved(name);
      }
      return;
    }
    setValidation("");
    const form = event.currentTarget;
    const values = new FormData(form);
    try {
      const fields = {
        p_name: String(values.get("name")),
        p_kind: String(values.get("kind")),
        p_manufacturer: String(values.get("manufacturer")),
        p_unit: String(values.get("unit")),
        p_unit_price_cents: centsValue(String(values.get("price"))),
      };
      const args = product
        ? {
            ...fields,
            p_id: product.id,
            p_expected_version: product.version,
            p_active: values.get("active") === "on",
          }
        : { ...fields, p_id: crypto.randomUUID() };
      if (
        await state.run(
          product ? "save_catalog_product" : "create_inventory_product",
          args,
        )
      ) {
        form.reset();
        onSaved(fields.p_name.trim());
      }
    } catch (error) {
      setValidation(errorMessage(error));
    }
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <fieldset
        disabled={state.locked}
        className="grid min-w-0 gap-3 md:grid-cols-2"
      >
        <StockField label="Product name">
          <Input
            name="name"
            required
            maxLength={200}
            defaultValue={product?.name}
          />
        </StockField>
        <StockField label="Product type">
          <select
            name="kind"
            className={selectClass}
            defaultValue={product?.kind ?? "medication"}
          >
            {["medication", "vaccine", ...(priceLocked && product?.kind !== "service" ? [] : ["service"])].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </StockField>
        <StockField label="Manufacturer">
          <Input
            name="manufacturer"
            maxLength={200}
            defaultValue={product?.manufacturer}
          />
        </StockField>
        <StockField label="Stock unit (e.g. tablet, dose, mL)">
          <Input
            name="unit"
            required
            maxLength={50}
            defaultValue={product?.unit}
          />
        </StockField>
        <StockField label="Price per unit (USD)">
          <Input
            name="price"
            inputMode="decimal"
            required
            key={String(priceLocked)}
            readOnly={priceLocked}
            aria-describedby={priceLocked ? "price-locked" : undefined}
            defaultValue={
              product ? (product.unit_price_cents / 100).toFixed(2) : priceLocked ? "0.00" : ""
            }
          />
        </StockField>
        {product && (
          <label className="flex items-center gap-2">
            <input
              name="active"
              type="checkbox"
              defaultChecked={product.active}
            />
            Active product
          </label>
        )}
      </fieldset>
      {priceLocked && <PriceLockedNote id="price-locked" newItem={!product} />}
      {product && (
        <p className="text-xs text-muted-foreground">
          Type and stock unit cannot change after creation. Deactivate and
          create a new product when those change.
        </p>
      )}
      {validation && (
        <p role="alert" className="text-destructive">
          {validation}
        </p>
      )}
      <MutationStatus state={state} />
      <div className="flex flex-wrap gap-2">
        <Button disabled={state.busy || (priceLocked && product?.kind === "service")}>
          {state.uncertain
            ? "Retry same product request"
            : product
              ? "Save product"
              : "Create product"}
        </Button>
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            disabled={state.locked}
            onClick={onCancel}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
function ReceiveForm() {
  const state = useStockMutation("receive");
  const [validation, setValidation] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Product | null>(null);
  const catalog = useQuery({
    queryKey: ["inventory", "products", search],
    queryFn: () => products(search),
  });
  const matches = (catalog.data ?? [])
    .slice(0, 100)
    .filter((p) => p.active && p.kind !== "service");
  const options =
    selected && !matches.some((p) => p.id === selected.id)
      ? [selected, ...matches]
      : matches;
  function clear(form: HTMLFormElement) {
    form.reset();
    setSelected(null);
    setSearch("");
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.uncertain) {
      const form = event.currentTarget;
      if (await state.retry()) clear(form);
      return;
    }
    setValidation("");
    const form = event.currentTarget;
    const v = new FormData(form);
    try {
      const { data: existing, error } = await supabase
        .from("inventory_lots")
        .select("id")
        .eq("product_id", String(v.get("product")))
        .eq("lot_number", String(v.get("lot")))
        .eq("expires_on", String(v.get("expiry")))
        .eq("location", String(v.get("location")))
        .maybeSingle();
      if (error) throw error;
      if (
        await state.run("receive_inventory", {
          p_id: crypto.randomUUID(),
          p_lot_id: existing?.id ?? crypto.randomUUID(),
          p_product_id: String(v.get("product")),
          p_lot_number: String(v.get("lot")),
          p_expires_on: String(v.get("expiry")),
          p_location: String(v.get("location")),
          p_quantity: quantityValue(String(v.get("quantity"))),
          p_reason: String(v.get("reason")),
        })
      )
        clear(form);
    } catch (error) {
      setValidation(errorMessage(error));
    }
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <fieldset
        disabled={state.locked}
        className="grid min-w-0 gap-3 md:grid-cols-2"
      >
        <StockField label="Find product to receive">
          <Input
            value={search}
            maxLength={200}
            placeholder="Type part of the name"
            onChange={(e) => setSearch(e.target.value)}
          />
        </StockField>
        <StockField label="Stock product">
          <select
            name="product"
            className={selectClass}
            required
            value={selected?.id ?? ""}
            onChange={(e) =>
              setSelected(options.find((p) => p.id === e.target.value) ?? null)
            }
          >
            <option value="">Select product</option>
            {options.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.unit})
              </option>
            ))}
          </select>
        </StockField>
        <StockField label="Lot number">
          <Input name="lot" required maxLength={200} />
        </StockField>
        <StockField label="Expiration date">
          <Input name="expiry" type="date" required />
        </StockField>
        <StockField label="Stock location">
          <Input
            name="location"
            required
            maxLength={200}
            placeholder="Clinic or housecall kit"
          />
        </StockField>
        <StockField label="Quantity received">
          <Input name="quantity" inputMode="decimal" required />
        </StockField>
        <StockField label="Receipt reason">
          <Input
            name="reason"
            required
            maxLength={2000}
            placeholder="Supplier delivery / opening count"
          />
        </StockField>
      </fieldset>
      {catalog.error && (
        <p role="alert" className="text-destructive">
          {errorMessage(catalog.error)}
        </p>
      )}
      {catalog.isSuccess && search.trim() && !matches.length && (
        <p role="status" className="text-sm">
          No active product matches. Add it under Products first.
        </p>
      )}
      {(catalog.data?.length ?? 0) > 100 && (
        <p className="text-sm">
          Showing the first 100 products. Type part of the name to narrow the
          list.
        </p>
      )}
      {validation && (
        <p role="alert" className="text-destructive">
          {validation}
        </p>
      )}
      <MutationStatus state={state} />
      <Button disabled={state.busy}>
        {state.uncertain ? "Retry same receipt" : "Receive stock"}
      </Button>
    </form>
  );
}
interface AdjustmentFormProps {
  lot: LotBalance;
  onCancel: () => void;
  onLock: (locked: boolean) => void;
}
function AdjustmentForm({ lot, onCancel, onLock }: AdjustmentFormProps) {
  const state = useStockMutation(`adjust:${lot.id}`);
  useReportLock(state, onLock);
  const heading = useFocusOnOpen();
  const [validation, setValidation] = useState("");
  const [direction, setDirection] = useState<"" | "remove" | "add">("");
  const [amount, setAmount] = useState("");
  const after = stockAfterChange(lot.balance, direction, amount);
  function clear(form: HTMLFormElement) {
    form.reset();
    setDirection("");
    setAmount("");
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (state.uncertain) {
      if (await state.retry()) clear(form);
      return;
    }
    const v = new FormData(form);
    setValidation("");
    try {
      const quantity = quantityValue(amount);
      if (
        await state.run("adjust_inventory", {
          p_id: crypto.randomUUID(),
          p_lot_id: lot.id,
          p_quantity: direction === "remove" ? -quantity : quantity,
          p_reason: String(v.get("reason")),
        })
      )
        clear(form);
    } catch (error) {
      setValidation(errorMessage(error));
    }
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <h3 ref={heading} tabIndex={-1} className="font-semibold">
        Add or remove stock: {lot.product_name} · lot {lot.lot_number} ·{" "}
        {lot.location}
      </h3>
      <p className="text-sm text-muted-foreground">
        Enter only the difference, not the total you counted. Remove stock for
        waste, loss or a short count. Add stock only after a verified physical
        count or return. Billing credits never return stock automatically.
      </p>
      <fieldset
        disabled={state.locked}
        className="grid min-w-0 gap-3 md:grid-cols-2"
      >
        <StockField label="Add or remove?">
          <select
            className={selectClass}
            required
            value={direction}
            onChange={(e) => setDirection(e.target.value as typeof direction)}
          >
            <option value="">Choose one</option>
            <option value="remove">Remove stock</option>
            <option value="add">Add stock</option>
          </select>
        </StockField>
        <StockField label={`Change in stock (${lot.unit})`}>
          <Input
            required
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </StockField>
        <StockField label="Reason for the change">
          <Input name="reason" required maxLength={2000} />
        </StockField>
      </fieldset>
      <p role="status" className="rounded-md bg-muted p-3 font-medium">
        {after === null
          ? `${lot.balance} ${lot.unit} now`
          : `${lot.balance} ${lot.unit} now → ${after} ${lot.unit} after this change`}
      </p>
      {after !== null && after < 0 && (
        <p role="alert" className="text-sm text-destructive">
          This removes more than the {lot.balance} {lot.unit} recorded for this
          lot.
        </p>
      )}
      {validation && (
        <p role="alert" className="text-destructive">
          {validation}
        </p>
      )}
      <MutationStatus state={state} />
      <div className="flex flex-wrap gap-2">
        <Button disabled={state.busy}>
          {state.uncertain ? "Retry same change" : "Save stock change"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={state.locked}
          onClick={onCancel}
        >
          {state.success ? "Close" : "Cancel"}
        </Button>
      </div>
    </form>
  );
}
interface EditProductProps {
  product: Product;
  onSaved: (name: string) => void;
  onCancel: () => void;
  onLock: (locked: boolean) => void;
}
function EditProduct({ product, onSaved, onCancel, onLock }: EditProductProps) {
  const heading = useFocusOnOpen();
  return (
    <div className="space-y-4 border-t pt-3">
      <h3 ref={heading} tabIndex={-1} className="font-semibold">
        Edit {product.name}
      </h3>
      <CatalogForm
        product={product}
        onSaved={onSaved}
        onCancel={onCancel}
        onLock={onLock}
      />
      {product.active && product.kind !== "service" && (
        <RestockSettings
          key={`restock:${product.id}`}
          productId={product.id}
          productName={product.name}
          unit={product.unit}
        />
      )}
      {product.kind === "vaccine" && (
        <VaccineProfileForm
          key={product.id}
          productId={product.id}
          productName={product.name}
        />
      )}
    </div>
  );
}
export function InventoryPage() {
  const [search, setSearch] = useState("");
  const [lotSearch, setLotSearch] = useState("");
  const [editing, setEditing] = useState<Product | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [selectedLot, setSelectedLot] = useState<LotBalance | null>(null);
  const [productSaved, setProductSaved] = useState<{
    id: string | null;
    text: string;
  } | null>(null);
  const [productLocked, setProductLocked] = useState(false);
  const [lotLocked, setLotLocked] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupLoaded, setSetupLoaded] = useState(false);
  const catalog = useQuery({
    queryKey: ["inventory", "products", search],
    queryFn: () => products(search),
  });
  const stock = useQuery({
    queryKey: ["inventory", "lots", lotSearch],
    queryFn: () => lots(lotSearch),
  });
  // Keeps the open lot's amount current even when the search above hides it.
  const openLot = useQuery({
    queryKey: ["inventory", "lots", "open", selectedLot?.product_id],
    enabled: !!selectedLot,
    queryFn: () => lots("", selectedLot!.product_id),
  });
  const ledger = useQuery({
    queryKey: ["inventory", "ledger", selectedLot?.id],
    enabled: !!selectedLot,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("inventory_movements")
        .select("*")
        .eq("lot_id", selectedLot!.id)
        .order("created_at", { ascending: false })
        .limit(51);
      if (error) throw error;
      return data;
    },
  });
  const rows = catalog.data?.slice(0, 100) ?? [];
  const vaccineIds = rows.filter((p) => p.kind === "vaccine").map((p) => p.id);
  const vaccineProfiles = useQuery({
    queryKey: vaccineProfileQueryKey(vaccineIds),
    enabled: vaccineIds.length > 0,
    queryFn: () => readVaccineProfiles(vaccineIds),
  });
  const lotRows = stock.data?.slice(0, 100) ?? [];
  // An open form stays on the page even when a new search no longer matches it.
  const shownProducts =
    editing && !rows.some((p) => p.id === editing.id)
      ? [editing, ...rows]
      : rows;
  const shownLots =
    selectedLot && !lotRows.some((l) => l.id === selectedLot.id)
      ? [
          openLot.data?.find((l) => l.id === selectedLot.id) ?? selectedLot,
          ...lotRows,
        ]
      : lotRows;
  function closeProduct() {
    const id = editing?.id;
    setEditing(null);
    setFormKey((k) => k + 1);
    if (id) document.getElementById(`edit-product-${id}`)?.focus();
  }
  function closeLot() {
    const id = selectedLot?.id;
    setSelectedLot(null);
    if (id) document.getElementById(`change-stock-${id}`)?.focus();
  }
  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
      <header>
        <PageTitle>Inventory</PageTitle>
        <p className="text-muted-foreground">
          Medication and vaccine stock by lot, expiry and location.
        </p>
        <Button asChild variant="outline" className="mt-3">
          <Link to="/hub/whogot">Whogot</Link>
        </Button>
        <Button asChild variant="outline" className="mt-3 ml-2 min-h-11">
          <Link to="/hub/inventory/narcotics">Narcotics log</Link>
        </Button>
      </header>
      <RestockAlerts />
      <Card>
        <CardHeader>
          <CardTitle>Stock on hand</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Label htmlFor="lot-search">Search product, lot or location</Label>
          <Input
            id="lot-search"
            value={lotSearch}
            maxLength={200}
            onChange={(e) => setLotSearch(e.target.value)}
          />
          {stock.isPending && <p role="status">Loading balances…</p>}
          {stock.error && (
            <p role="alert" className="text-destructive">
              {errorMessage(stock.error)}
            </p>
          )}
          {(stock.data?.length ?? 0) > 100 && (
            <p>Showing 100 lots. Narrow your search.</p>
          )}
          {stock.isSuccess && !shownLots.length && (
            <p>
              {lotSearch.trim()
                ? "No stock matches this search."
                : "No stock recorded yet. Use Receive stock below to add your first lot."}
            </p>
          )}
          {shownLots.map((l) => (
            <div key={l.id} className="min-w-0 space-y-3 rounded-md border p-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    {l.product_name} · lot {l.lot_number}
                  </p>
                  <p className="text-sm">
                    {l.balance} {l.unit} · {l.location} · expires {l.expires_on}
                  </p>
                  {l.expires_on < denverDate() && (
                    <p className="text-sm font-semibold text-destructive">
                      Expired — cannot dispense
                    </p>
                  )}
                </div>
                <Button
                  id={`change-stock-${l.id}`}
                  variant="outline"
                  disabled={lotLocked}
                  onClick={() => setSelectedLot(l)}
                >
                  Add or remove stock
                </Button>
              </div>
              {selectedLot?.id === l.id && (
                <div className="space-y-3 border-t pt-3">
                  <AdjustmentForm
                    key={l.id}
                    lot={l}
                    onLock={setLotLocked}
                    onCancel={closeLot}
                  />
                  <h3 className="font-semibold">Recent stock changes</h3>
                  {ledger.error && (
                    <p role="alert" className="text-destructive">
                      {errorMessage(ledger.error)}
                    </p>
                  )}
                  {ledger.data?.slice(0, 50).map((m) => (
                    <p key={m.id} className="text-sm">
                      {practiceTimestamp(m.created_at)} ·{" "}
                      {m.quantity > 0 ? "+" : ""}
                      {m.quantity} ·{" "}
                      {m.kind === "native_return"
                        ? "Reviewed return to stock"
                        : m.kind}{" "}
                      · {m.reason}
                    </p>
                  ))}
                  {(ledger.data?.length ?? 0) > 50 && (
                    <p className="text-sm text-muted-foreground">
                      Showing the 50 newest changes. The amount on hand includes
                      every change.
                    </p>
                  )}
                </div>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Receive stock</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-3 text-sm text-muted-foreground">
            For more of a lot you already have, enter its exact lot number,
            expiration date and location.
          </p>
          <ReceiveForm />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Products</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Label htmlFor="catalog-search">Search products</Label>
          <Input
            id="catalog-search"
            value={search}
            maxLength={200}
            onChange={(e) => setSearch(e.target.value)}
          />
          {catalog.isPending && <p role="status">Loading products…</p>}
          {catalog.error && (
            <p role="alert" className="text-destructive">
              {errorMessage(catalog.error)}
            </p>
          )}
          {(catalog.data?.length ?? 0) > 100 && (
            <p>Showing 100 results. Narrow your search.</p>
          )}
          <div className="grid min-w-0 gap-2 md:grid-cols-2">
            {shownProducts.map((p) => (
              <div
                key={p.id}
                className={`min-w-0 space-y-3 rounded-md border p-3 ${editing?.id === p.id ? "md:col-span-2" : ""}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {p.name}
                      {!p.active && " · inactive"}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {p.kind} · ${(p.unit_price_cents / 100).toFixed(2)} /{" "}
                      {p.unit}
                    </p>
                    {p.kind === "vaccine" && vaccineProfiles.isSuccess && (
                      <p className="text-xs text-muted-foreground">
                        {vaccineProfileSummary(
                          vaccineProfiles.data.find(
                            (v) => v.product_id === p.id,
                          ),
                        )}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button asChild size="sm" variant="outline">
                      <Link to={`/hub/whogot?product=${p.id}`}>Whogot</Link>
                    </Button>
                    <Button
                      id={`edit-product-${p.id}`}
                      variant="outline"
                      disabled={productLocked}
                      onClick={() => {
                        setEditing(p);
                        setProductSaved(null);
                      }}
                    >
                      Edit
                    </Button>
                  </div>
                </div>
                {productSaved?.id === p.id && (
                  <p
                    role="status"
                    className="rounded-md bg-muted p-3 font-medium"
                  >
                    {productSaved.text}
                  </p>
                )}
                {editing?.id === p.id && (
                  <EditProduct
                    product={editing}
                    onLock={setProductLocked}
                    onCancel={closeProduct}
                    onSaved={(name) => {
                      setProductSaved({
                        id: p.id,
                        text: name ? `${name} saved.` : "Product saved.",
                      });
                      closeProduct();
                    }}
                  />
                )}
              </div>
            ))}
          </div>
          {productSaved?.id === null && (
            <p role="status" className="rounded-md bg-muted p-3 font-medium">
              {productSaved.text}
            </p>
          )}
          {!editing && (
            <>
              <h2 className="font-semibold">New product</h2>
              <CatalogForm
                key={formKey}
                product={null}
                onLock={setProductLocked}
                onSaved={(name) => {
                  setProductSaved({
                    id: null,
                    text: name ? `${name} added.` : "Product added.",
                  });
                  setFormKey((k) => k + 1);
                }}
              />
            </>
          )}
        </CardContent>
      </Card>
      <section
        aria-label="Inventory setup"
        className="space-y-4 rounded-lg border bg-card p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-lg">Inventory setup</h2>
            <p className="text-sm text-muted-foreground">
              Supplier products, controlled-drug drafts and the starting product
              list. Not needed for daily work.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            aria-expanded={setupOpen}
            aria-controls="inventory-setup-content"
            onClick={() => {
              setSetupOpen(!setupOpen);
              setSetupLoaded(true);
            }}
          >
            {setupOpen ? "Hide inventory setup" : "Open inventory setup"}
          </Button>
        </div>
        {/* Hidden, not removed, so unfinished setup work and its warnings survive. */}
        <div
          id="inventory-setup-content"
          hidden={!setupOpen}
          className={setupOpen ? "space-y-6" : undefined}
        >
          {setupLoaded && (
            <>
              <SupplierIdentityPanel />
              <ControlledDraftPanel />
              <CatalogSetupPanel />
            </>
          )}
        </div>
      </section>
    </div>
  );
}
