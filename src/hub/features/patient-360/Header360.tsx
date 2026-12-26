import { displayPhone } from "@/lib/phone";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle, ArrowLeft, Award, CalendarPlus, FileSignature, Mail, MessageSquare, PawPrint,
  Phone, Receipt, Send, Stethoscope, Syringe,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { SendToClientDialog } from "@/hub/components/shared/SendToClientDialog";
import { cn } from "@/lib/utils";
import { patientAge } from "@/hub/features/patients/patient-details";
import { smsBlockedText, smsChipText, smsResumedText } from "@/hub/features/communications/sms-consent-status";
import {
  centsNumber, formatCents, householdHref, isAllergyAlert, newVisitNoteHref, patientHref, scheduleHref, type Read360,
} from "./model";

interface Header360Props {
  read: Read360;
  /** Right-aligned management control (edit household / edit patient). */
  manage?: ReactNode;
  photo?: ReactNode;
}

const CHANNEL_LABEL: Record<string, string> = { SMS: "Text", EMAIL: "Email", VOICE: "Phone", VOICEMAIL: "Phone" };

/**
 * On a phone every allergy always shows. Other red alerts fill up to this many
 * places; the rest are one tap away, with the count on the button.
 */
const PHONE_ALERTS = 2;
const LONG_ALERT = 40;

/**
 * Identity, contact, red-flag and balance header shared by patient and
 * household 360. On a phone only the name and the red alerts stay pinned; the
 * contact details scroll away. On a desktop the whole header stays.
 */
export function Header360({ read, manage, photo }: Header360Props) {
  const { household, patient, sms_consent: consent, balance } = read;
  const outstanding = centsNumber(balance.outstanding_cents);
  const allergies = patient
    ? patient.allergies ? [{ pet: null as string | null, text: patient.allergies }] : []
    : read.pets.filter((p) => p.allergies && !p.archived_at && !p.deceased_at).map((p) => ({ pet: p.name, text: p.allergies! }));
  const inactive = patient && (patient.deceased_at || patient.archived_at);
  const alerts = [
    ...allergies.map((a) => ({ key: `${a.pet}:${a.text}`, allergy: true, text: `Allergy${a.pet ? ` (${a.pet})` : ""}: ${a.text}` })),
    ...read.high_priority_problems.map((problem) => ({
      key: problem.id, allergy: isAllergyAlert(problem.title), text: `${!patient && problem.pet_name ? `${problem.pet_name}: ` : ""}${problem.title}`,
    })),
  ].sort((a, b) => Number(b.allergy) - Number(a.allergy));
  const phoneAlerts = Math.max(PHONE_ALERTS, alerts.filter((alert) => alert.allergy).length);
  const [allAlerts, setAllAlerts] = useState(false);
  const canExpand = alerts.length > phoneAlerts || alerts.some((alert) => alert.text.length > LONG_ALERT);
  const phone = household.primary_phone;
  const preferred = household.preferred_channel ? CHANNEL_LABEL[household.preferred_channel] ?? household.preferred_channel : "Text";
  return (
    <section className="z-20 border-b bg-card max-md:contents md:sticky md:top-0" aria-label={patient ? "Patient summary" : "Household summary"}>
      <div className="mx-auto w-full max-w-6xl space-y-2 bg-card px-4 py-3 max-md:sticky max-md:top-0 max-md:z-20 max-md:border-b md:px-6 md:pb-2">
        <div className="flex items-start gap-3">
          <Link
            to={patient ? householdHref(household.id) : "/hub/clients"}
            aria-label={patient ? `Back to ${household.full_name}` : "Back to households"}
            className="mt-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </Link>
          {photo}
          <div className="min-w-0 flex-1">
            {patient ? (
              <>
                <h1 className="flex items-center gap-2 font-display text-xl md:text-2xl">
                  <PawPrint className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="truncate">{patient.name}</span>
                </h1>
                <p className="truncate text-xs text-muted-foreground md:text-sm">
                  {[patient.species, patient.breed, patientAge(patient.dob, patient.birth_date_precision ?? "unknown", patient.deceased_at ?? undefined)].filter(Boolean).join(" · ")}
                  {" · "}
                  <Link to={householdHref(household.id)} className="text-primary hover:underline">{household.full_name}</Link>
                </p>
              </>
            ) : (
              <>
                <h1 className="truncate font-display text-xl md:text-2xl">{household.full_name}</h1>
                <p className="text-xs text-muted-foreground md:text-sm">
                  Household · {read.pets.filter((p) => !p.archived_at && !p.deceased_at).length} active patient{read.pets.filter((p) => !p.archived_at && !p.deceased_at).length === 1 ? "" : "s"}
                </p>
              </>
            )}
          </div>
          {manage && <div className="shrink-0">{manage}</div>}
        </div>

        {(inactive || alerts.length > 0) && (
          <ul className="flex flex-wrap items-center gap-1.5" aria-label="Alerts">
            {inactive && <li className="status-chip tone-neutral">{patient?.deceased_at ? `Deceased ${patient.deceased_at}` : "Archived"}</li>}
            {alerts.map((alert, index) => (
              <li
                key={alert.key}
                className={cn("status-chip tone-destructive max-w-full", !allAlerts && index >= phoneAlerts && "max-md:hidden")}
                title={alert.text}
              >
                {alert.allergy && <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />}
                <span className={cn("truncate", allAlerts && "max-md:whitespace-normal max-md:break-words max-md:leading-snug")}>{alert.text}</span>
              </li>
            ))}
            {canExpand && (
              <li className="md:hidden">
                <button
                  type="button"
                  aria-expanded={allAlerts}
                  onClick={() => setAllAlerts((open) => !open)}
                  className="inline-flex min-h-11 items-center px-1 text-sm font-semibold text-destructive underline"
                >
                  {allAlerts ? "Show less" : alerts.length > phoneAlerts ? `Show all ${alerts.length} alerts` : "Show full alert"}
                </button>
              </li>
            )}
          </ul>
        )}
      </div>

      <div className="mx-auto w-full max-w-6xl space-y-2 bg-card px-4 pb-3 max-md:border-b max-md:pt-3 md:px-6">
        <ul className="flex flex-wrap items-center gap-1.5" aria-label="Status">
          <li
            className={cn("status-chip max-w-full", consent.can_message ? "tone-success" : "tone-warning")}
            title={(consent.can_message ? smsResumedText(consent) : smsBlockedText(consent)) ?? undefined}
          >
            <span className="truncate">{smsChipText(consent)}</span>
          </li>
          <li className="status-chip tone-neutral">Prefers {preferred}</li>
          <li>
            <Link
              to={householdHref(household.id, "billing", "invoices")}
              className={cn("status-chip hover:underline", outstanding > 0 ? "tone-warning" : "tone-success")}
            >
              {outstanding > 0 ? `Balance due ${formatCents(outstanding)}` : "No balance due"}
            </Link>
          </li>
        </ul>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          {phone ? (
            <>
              <a href={`tel:${phone}`} className="inline-flex min-h-[36px] items-center gap-1.5 text-primary hover:underline" aria-label={`Call ${household.full_name} at ${displayPhone(phone)}`}>
                <Phone className="h-4 w-4" aria-hidden="true" />{displayPhone(phone)}
              </a>
              <a href={`sms:${phone}`} className="inline-flex min-h-[36px] items-center gap-1.5 text-primary hover:underline md:hidden" aria-label={`Text ${displayPhone(phone)} from this phone`}>
                <MessageSquare className="h-4 w-4" aria-hidden="true" />Text
              </a>
            </>
          ) : (
            <span className="text-muted-foreground">No phone</span>
          )}
          {household.primary_email ? (
            <a href={`mailto:${household.primary_email}`} className="inline-flex min-h-[36px] min-w-0 items-center gap-1.5 text-primary hover:underline">
              <Mail className="h-4 w-4 shrink-0" aria-hidden="true" /><span className="truncate">{household.primary_email}</span>
            </a>
          ) : (
            <span className="text-muted-foreground">No email</span>
          )}
        </div>
      </div>
    </section>
  );
}

interface QuickAction { label: string; to: string; icon: typeof Phone }

/** Quick actions: each opens the existing flow for that job. */
export function QuickActions360({ read }: { read: Read360 }) {
  const { household, patient } = read;
  const active = patient && !patient.archived_at && !patient.deceased_at;
  const actions: QuickAction[] = [
    ...(patient === null || active ? [{ label: "Book visit", to: scheduleHref({ book: true, clientId: household.id, petId: patient?.id ?? null }), icon: CalendarPlus }] : []),
    ...(patient
      ? [
          ...(active ? [{ label: "New visit note", to: newVisitNoteHref(patient.id), icon: Stethoscope }] : []),
          { label: "Record vaccine / treatment", to: patientHref(patient.id, "medical", "treatments"), icon: Syringe },
          { label: "Issue certificate", to: patientHref(patient.id, "documents", "certificates"), icon: Award },
          { label: "Release records", to: patientHref(patient.id, "documents", "releases"), icon: Send },
        ]
      : []),
    { label: "Invoice / payment link", to: householdHref(household.id, "billing", "invoices"), icon: Receipt },
    { label: "Estimate", to: householdHref(household.id, "billing", "estimates"), icon: FileSignature },
  ];
  return (
    <nav aria-label="Quick actions" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-wrap md:px-0">
      <SendToClientDialog
        clientId={household.id}
        trigger={
          <Button size="sm" className="guided-touch shrink-0">
            <MessageSquare className="mr-1.5 h-4 w-4" aria-hidden="true" />Message
          </Button>
        }
      />
      {actions.map((action) => (
        <Button key={action.label} asChild size="sm" variant="outline" className="guided-touch shrink-0">
          <Link to={action.to}>
            <action.icon className="mr-1.5 h-4 w-4" aria-hidden="true" />{action.label}
          </Link>
        </Button>
      ))}
    </nav>
  );
}
