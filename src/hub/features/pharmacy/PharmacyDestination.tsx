import { ExternalLink, Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  formatPhone, initialFields, isPortal, methods, portals, providerLabel, resources, type PharmacyFields,
  type Destination, type Method, type PortalSettings, type Provider,
} from "./model";

export function DestinationSummary({ destination: d }: { destination: Destination }) {
  return (
    <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
      <p className="font-semibold">
        {d.provider === "owner" ? providerLabel(d.provider) : (d.name || providerLabel(d.provider)) + " · " + methods[d.method]}
      </p>
      {d.service && <p>{d.service}</p>}
      {d.address && <p className="whitespace-pre-wrap">{d.address}</p>}
      {d.phone && <p>Phone {formatPhone(d.phone)}</p>}
      {d.fax && <p className="font-semibold">Fax {formatPhone(d.fax)}</p>}
    </div>
  );
}

interface DestinationEditorProps {
  fields: PharmacyFields;
  onChange: (fields: PharmacyFields) => void;
  previous: Destination | null;
  settings: PortalSettings;
}
const manualMethods: Method[] = ["external_erx", "phone", "fax", "paper"];

export function DestinationEditor({ fields: f, onChange, previous, settings }: DestinationEditorProps) {
  const choices: Provider[] = ["owner", ...portals.filter(p => settings[p].enabled), "cvs", "walgreens", "other"];
  const update = (values: Partial<PharmacyFields>) => onChange({ ...f, ...values });
  return (
    <div className="space-y-4">
      {previous && !f.provider && (
        <div className="space-y-2 rounded-xl bg-muted p-3">
          <p className="text-xs font-medium text-muted-foreground">Previous pharmacy for this patient</p>
          <DestinationSummary destination={previous} />
          <Button type="button" variant="outline" onClick={() => onChange(initialFields(previous))}>Use these details</Button>
        </div>
      )}
      <fieldset>
        <legend className="mb-2 text-sm font-medium">How will the owner get the prescription?</legend>
        <div className="grid grid-cols-2 gap-2">
          {choices.map(brand => (
            <Button key={brand} type="button" variant={f.provider === brand ? "default" : "outline"}
              className="h-auto min-h-11 whitespace-normal px-2" aria-pressed={f.provider === brand}
              onClick={() => {
                if (brand !== f.provider) onChange({ ...initialFields(), provider: brand,
                  method: brand === "owner" ? "paper" : isPortal(brand) ? "portal" : "" });
              }}>
              {providerLabel(brand)}
            </Button>
          ))}
        </div>
      </fieldset>
      {isPortal(f.provider) && (
        <p className="text-sm">The signing veterinarian can open {providerLabel(f.provider)} after review. Match the client, pet and medication in the practice portal.</p>
      )}
      {f.provider === "owner" && <p className="text-sm">
        The signing veterinarian can print and sign one original for the owner to take or mail to a pharmacy. The owner can choose the pharmacy later.
      </p>}
      {f.provider && f.provider !== "owner" && !isPortal(f.provider) && (
        <>
          <div className="space-y-2 text-sm">
            {(f.provider === "cvs" || f.provider === "walgreens") &&
              <a className="inline-flex items-center gap-1 font-medium underline underline-offset-4"
                href={resources[f.provider]} rel="noopener noreferrer" target="_blank">
                <Store className="size-4" aria-hidden="true" /> Find a {providerLabel(f.provider)} location
                <ExternalLink className="size-4" aria-hidden="true" />
              </a>}
            <p>Verify the exact location, medication and accepted method with the pharmacy. Use its pharmacy phone number.</p>
          </div>
          {f.provider === "other" && <div className="space-y-1">
            <Label htmlFor="pharmacy-name">Pharmacy name</Label>
            <Input id="pharmacy-name" maxLength={120} value={f.name} onChange={e => update({ name: e.target.value })} />
          </div>}
          <div className="space-y-1">
            <Label htmlFor="pharmacy-address">Street address, city, state and ZIP</Label>
            <Input id="pharmacy-address" maxLength={300} value={f.address} onChange={e => update({ address: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pharmacy-phone">Pharmacy phone</Label>
            <Input id="pharmacy-phone" type="tel" maxLength={30} value={f.phone} onChange={e => update({ phone: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="pharmacy-method">How will the order reach the pharmacy?</Label>
            <select id="pharmacy-method" value={f.method}
              className={cn("flex min-h-11 w-full rounded-lg border border-input bg-background px-3 text-sm",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
              onChange={e => update({ method: e.target.value as Method, fax: "", service: "" })}>
              <option value="">Choose a confirmed method</option>
              {manualMethods.map(m => <option key={m} value={m}>{methods[m]}</option>)}
            </select>
          </div>
          {f.method === "external_erx" && <div className="space-y-1">
            <Label htmlFor="pharmacy-service">Name of the practice’s e-prescribing service</Label>
            <Input id="pharmacy-service" maxLength={100} value={f.service} onChange={e => update({ service: e.target.value })} />
            <p className="text-sm text-muted-foreground">Use only a service the practice can already access. Verify the store accepts veterinary prescriptions there.</p>
          </div>}
          {f.method === "fax" && <div className="space-y-1">
            <Label htmlFor="pharmacy-fax">Verified pharmacy fax</Label>
            <Input id="pharmacy-fax" type="tel" maxLength={30} value={f.fax} onChange={e => update({ fax: e.target.value })} />
            <p className="text-sm text-muted-foreground">Use the clinic’s separate fax service after checking the number.</p>
          </div>}
          {f.method === "paper" && <p className="text-sm text-muted-foreground">Confirm whether an original signature or a prescription pad is required.</p>}
        </>
      )}
    </div>
  );
}
