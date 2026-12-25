import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fulfillmentModes } from "./labels";
export interface PrescriptionDraftFields {
  medicationName: string;
  strength: string;
  form: string;
  directions: string;
  route: string;
  quantity: string;
  stockUnit: string;
  refills: string;
  startsOn: string;
  expiresOn: string;
  fulfillmentMode: "" | "practice_stock" | "external_pharmacy";
  productId: string;
  encounterId: string;
}
export interface PrescriptionProductChoice { id: string; name: string; unit: string }
export interface PrescriptionEncounterChoice { id: string; label: string }
interface Props {
  values: PrescriptionDraftFields;
  onChange: (values: PrescriptionDraftFields) => void;
  products: PrescriptionProductChoice[];
  encounters: PrescriptionEncounterChoice[];
  disabled: boolean;
  identity: string;
  appointmentLinked?: boolean;
}
export function PrescriptionEditor({ values, onChange, products, encounters, disabled, identity, appointmentLinked = false }: Props) {
  const update = <K extends keyof PrescriptionDraftFields>(key: K, value: PrescriptionDraftFields[K]) => onChange({ ...values, [key]: value });
  const control = "h-11 w-full rounded-md border border-input bg-background px-3 text-sm";
  const fields: { key: "medicationName" | "strength" | "form" | "route" | "quantity" | "stockUnit" | "refills"; label: string; maximum: number }[] = [
    { key: "medicationName", label: "Medication name", maximum: 200 }, { key: "strength", label: "Strength", maximum: 200 },
    { key: "form", label: "Dosage form", maximum: 100 }, { key: "route", label: "Route", maximum: 100 },
    { key: "quantity", label: "Maximum quantity per fill", maximum: 20 }, { key: "stockUnit", label: "Unit (tablet, mL)", maximum: 50 },
    { key: "refills", label: "Refills after the first fill", maximum: 4 },
  ];
  return <fieldset disabled={disabled} className="space-y-4">
    <legend className="font-medium">Prescription draft</legend>
    <p className="text-sm text-muted-foreground">Saving a draft does not sign it, dispense anything or send an order.</p>
    <div className="grid gap-4 md:grid-cols-2">
      <div><Label htmlFor={`${identity}-mode`}>Who will fill it?</Label><select id={`${identity}-mode`} className={control} disabled={appointmentLinked} value={values.fulfillmentMode} onChange={event => onChange({ ...values, fulfillmentMode: event.target.value as PrescriptionDraftFields["fulfillmentMode"], productId: "" })}><option value="">Choose one</option>{Object.entries(fulfillmentModes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
      {values.fulfillmentMode === "practice_stock" && <div><Label htmlFor={`${identity}-product`}>Product from practice stock</Label><select id={`${identity}-product`} className={control} value={values.productId} onChange={event => update("productId", event.target.value)}><option value="">Select product</option>{values.productId && !products.some(p => p.id === values.productId) && <option value={values.productId}>The product already chosen (not in this list, reference ending {values.productId.slice(-6)})</option>}{products.map(product => <option key={product.id} value={product.id}>{product.name} · {product.unit}</option>)}</select><p className="mt-1 text-xs text-muted-foreground">The app does not swap products or convert units. Check the medication and unit below.</p></div>}
      {fields.map(field => <div key={field.key}><Label htmlFor={`${identity}-${field.key}`}>{field.label}</Label><Input id={`${identity}-${field.key}`} value={values[field.key]} maxLength={field.maximum} inputMode={field.key === "quantity" ? "decimal" : field.key === "refills" ? "numeric" : "text"} onChange={event => update(field.key, event.target.value)} /></div>)}
      <div><Label htmlFor={`${identity}-start`}>Start date</Label><Input id={`${identity}-start`} type="date" value={values.startsOn} onChange={event => update("startsOn", event.target.value)} /></div>
      <div><Label htmlFor={`${identity}-expiry`}>Expires on</Label><Input id={`${identity}-expiry`} type="date" value={values.expiresOn} onChange={event => update("expiresOn", event.target.value)} /></div>
      <div><Label htmlFor={`${identity}-encounter`}>{appointmentLinked ? "Linked visit" : "Visit (optional)"}</Label><select id={`${identity}-encounter`} className={control} disabled={appointmentLinked} value={values.encounterId} onChange={event => update("encounterId", event.target.value)}><option value="">No visit chosen</option>{values.encounterId && !encounters.some(e => e.id === values.encounterId) && <option value={values.encounterId}>{appointmentLinked ? "The visit for this appointment" : `The visit already chosen (not in this list, reference ending ${values.encounterId.slice(-6)})`}</option>}{encounters.map(encounter => <option key={encounter.id} value={encounter.id}>{encounter.label}</option>)}</select></div>
      <div className="md:col-span-2"><Label htmlFor={`${identity}-directions`}>Directions</Label><Textarea id={`${identity}-directions`} value={values.directions} maxLength={4000} className="min-h-28" onChange={event => update("directions", event.target.value)} /></div>
    </div>
    <p className="text-sm text-muted-foreground">This allows the first fill plus the refills above. Dispensing part of a fill still counts toward that fill. If a part fill is closed early, the rest of it cannot be dispensed.</p>
    {values.fulfillmentMode === "practice_stock" && <p className="text-sm">After signing, review the stock lot and billing, then record dispensing and pickup separately.</p>}
    {values.fulfillmentMode === "external_pharmacy" && <p className="text-sm">This does not use practice stock, and it does not show whether a pharmacy filled it. Choose the pharmacy after signing. To fill it from practice stock later, a veterinarian must replace it.</p>}
  </fieldset>;
}
