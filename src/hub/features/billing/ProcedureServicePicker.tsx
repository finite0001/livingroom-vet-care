import { useState } from "react";
import { Link } from "react-router-dom";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hub/contexts/auth-context";
import { billingAmount, type ReviewedService } from "./procedure-billing";
import { useServiceSearch } from "./use-procedure-billing";

interface ProcedureServicePickerProps {
  selected: ReviewedService | null;
  onSelect: (service: ReviewedService | null) => void;
}

export function ProcedureServicePicker({ selected, onSelect }: ProcedureServicePickerProps) {
  const { session } = useAuth();
  const [term, setTerm] = useState("");
  const products = useServiceSearch(session?.user.id, term, true);
  const rows = products.data?.slice(0, 50) ?? [];
  return (
    <div className="grid gap-2">
      <label className="text-sm">
        Search catalog services
        <Input value={term} onChange={event => { setTerm(event.target.value); onSelect(null); }} />
      </label>
      <label className="text-sm">
        Service and price
        <select className="block min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-2"
          disabled={products.isFetching || products.isError}
          value={selected?.id ?? ""}
          onChange={event => {
            const row = rows.find(r => r.id === event.target.value && r.active && r.unit_price_cents > 0);
            onSelect(row ? {
              id: row.id, name: row.name, unit: row.unit, unit_price_cents: row.unit_price_cents, version: row.version,
            } : null);
          }}>
          <option value="">Choose an active, priced service</option>
          {rows.map(r => (
            <option key={r.id} value={r.id} disabled={!r.active || !r.unit_price_cents}>
              {r.name} · {billingAmount(r.unit_price_cents)} / {r.unit}
              {!r.active ? " · inactive" : !r.unit_price_cents ? " · needs price" : ""}
            </option>
          ))}
        </select>
      </label>
      {products.isError && <p role="alert" className="text-sm text-destructive">Service catalog unavailable. Refresh before choosing a fee.</p>}
      {!products.isFetching && !products.isError && !rows.length && <p className="text-sm">No matching services.</p>}
      {(products.data?.length ?? 0) > 50 && <p className="text-sm">Showing 50 matches. Refine the service search.</p>}
      <p className="text-sm text-muted-foreground">
        Review inactive entries before creating a service.{" "}
        <Link className="text-primary underline" to="/hub/inventory">Manage catalog prices and active services</Link>
      </p>
    </div>
  );
}
