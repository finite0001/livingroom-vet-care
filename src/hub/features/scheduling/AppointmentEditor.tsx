import { refreshScheduleFacts } from "./refresh-schedule-facts";
import { editorCompletionReceiptSchema } from "./next-visit-review-model";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";
import { usePatientAlertReview } from "../clinical/alert-review";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Tables } from "@/integrations/supabase/types";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { navItems } from "@/hub/components/layout/nav-items";
import { defaultBookingTime, denverInstant, denverLocal, reminderOffsets, shortLocalLabel } from "./time";
import { HouseholdPicker, type Household } from "./HouseholdPicker";
import { didNotHappen, visitActions, visitStatuses } from "./visit-status";
import { practiceBaseAddress } from "./housecall-route";
import { appointmentBinding, catalogList } from "./catalog-api";
import { listProcedures, type Procedure } from "../procedures/api";
import { ProcedureChoices } from "./ProcedureChoices";
import { additionalPetExam, remoteService, serviceReviewIssue } from "./procedure-services";
import { ProcedureVisitPanel } from "@/hub/features/procedures/ProcedureVisitPanel";
import { NoReminderNote } from "../clinic-day/NoReminderNote";
import { BookingReminders, SavedReminderPreview } from "../care-reminders/BookingReminders";
import { TeleconsultJoiningInstructions } from "./TeleconsultJoiningInstructions";
import { visitTypeLabel, type VisitMode } from "./visit-mode";
import {
  matchesType,
  requiresTimeReview,
  type TypeDefinition,
  type ResourceDefinition,
  type BookingReceipt,
} from "./catalog-model";
import { useBookingAction } from "./use-reviewed-action";
import { NextVisitDraftGuard } from "./NextVisitDraftGuard";
import { appointmentCompletion } from "./next-visit-review-api";
import {
  useNextVisitReview,
  type ReviewReceipt,
} from "./use-next-visit-review";
import { nextVisitOutcomeRequest } from "./next-visit-api";
import type {
  NextVisitContext,
  NextVisitOutcomeValues,
} from "./next-visit-model";
type Appointment = Tables<"appointments">;
const baseAddress = practiceBaseAddress;
const selectClass =
  "flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm";
import { toast } from "sonner";
import { useCompletionCheck } from "./use-completion-check";
import { outcomeUnknown, plainError } from "@/hub/lib/plain-error";
interface EditorProps {
  appointment: Appointment | null;
  initialDay: string;
  /** Days already on screen behind the form, so a saved visit elsewhere gets a "View day" link. */
  shownDays?: string[];
  initialClientId?: string;
  initialPetId?: string;
  siblingVisit?: Appointment | null;
  onAddPet?: (source: Appointment) => void;
  close: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onCompleted?: (context: NextVisitContext) => void;
  followup?: NextVisitContext;
  onOutcome?: (context: NextVisitContext) => void;
}
export function AppointmentEditor({
  appointment,
  initialDay,
  shownDays,
  initialClientId,
  initialPetId,
  siblingVisit,
  onAddPet,
  close,
  onCompleted,
  onDirtyChange,
  followup,
  onOutcome,
}: EditorProps) {
  const { session, hasRole } = useAuth();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [editingInstructions, setEditingInstructions] = useState(false);
  const [relatedId, setRelatedId] = useState(siblingVisit?.id ?? "");
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Household | null>(null);
  const [moreOpen, setMoreOpen] = useState(Boolean(appointment));
  const [clientId, setClientId] = useState(
    appointment?.client_id ??
      followup?.occurrence.client_id ??
      initialClientId ??
      "",
  );
  // Null means not chosen by hand, so the form may offer an obvious answer.
  const [petChoice, setPetId] = useState<string | null>(
    appointment?.pet_id ?? followup?.occurrence.pet_id ?? (initialPetId || null),
  );
  const [clinicianChoice, setClinician] = useState<string | null>(
    appointment ? (appointment.assigned_dvm_id ?? "") : null,
  );
  const priorMode = siblingVisit?.visit_type ?? followup?.occurrence.snapshot.visit_type;
  const chooseLocation = Boolean(siblingVisit || followup);
  const [visitType, setVisitType] = useState(appointment?.visit_type ?? (chooseLocation ? "" : "clinic"));
  const [address, setAddress] = useState(
    appointment?.address_snapshot ?? (chooseLocation ? "" : baseAddress),
  );
  const [local, setLocal] = useState(
    appointment
      ? denverLocal(appointment.scheduled_at)
      : followup
        ? ""
        : defaultBookingTime(initialDay),
  );
  const [duration, setDuration] = useState(
    String(appointment?.duration_minutes ?? 30),
  );
  const [before, setBefore] = useState(
    String(appointment?.travel_before_minutes ?? 0),
  );
  const [after, setAfter] = useState(
    String(appointment?.travel_after_minutes ?? 0),
  );
  const [reason, setReason] = useState(appointment?.appointment_type ?? "");
  const [status, setStatus] = useState<Appointment["status"]>(
    appointment?.status ?? "SCHEDULED",
  );
  const [room, setRoom] = useState(appointment?.resource_name ?? "");
  const [notes, setNotes] = useState(appointment?.notes ?? "");
  const [offsets, setOffsets] = useState(
    (appointment?.reminder_offsets ?? [48, 24]).join(","),
  );
  const lookups = useQuery({
    queryKey: ["schedule-lookups", clientId],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const results = await Promise.all([
        supabase
          .from("pets")
          .select("id,name,species,client_id,archived_at,deceased_at,allergies")
          .eq("client_id", clientId || "00000000-0000-0000-0000-000000000000"),
        supabase.rpc("schedule_clinicians"),
        clientId
          ? supabase
              .from("clients")
              .select("id,full_name,housecall_address")
              .eq("id", clientId)
          : Promise.resolve({ data: [], error: null }),
      ]);
      for (const result of results) if (result.error) throw result.error;
      return {
        household: results[2].data![0] as Household | undefined,
        pets: results[0].data!,
        staff: results[1].data!,
      };
    },
  });
  const household = !clientId
    ? null
    : ([lookups.data?.household, picked].find((row) => row?.id === clientId) ??
      { id: clientId, full_name: null, housecall_address: null });
  const pets = lookups.data?.pets.filter(
    (pet) =>
      pet.client_id === clientId &&
      pet.id !== siblingVisit?.pet_id &&
      ((!pet.archived_at && !pet.deceased_at) || pet.id === appointment?.pet_id),
  ) ?? [];
  const onlyPet = pets.length === 1 && clientId !== appointment?.client_id ? pets[0].id : "";
  const petId = petChoice ?? onlyPet;
  const [typeId, setTypeId] = useState(""),
    [resourceId, setResourceId] = useState(""),
    [reviewNote, setReviewNote] = useState("");
  const [notice, setNotice] = useState(""),
    [done, setDone] = useState(false);
  const managed = useBookingAction(session?.user.id ?? "");
  const catalog = useQuery({
    queryKey: ["appointment-catalog", "booking"],
    queryFn: async () => {
      const [types, resources] = await Promise.all([
        catalogList("type"),
        catalogList("resource"),
      ]);
      return { types, resources };
    },
  });
  const binding = useQuery({
    queryKey: [
      "appointment-catalog-binding",
      appointment?.id,
      appointment?.version,
    ],
    queryFn: () => appointmentBinding(appointment!.id),
    enabled: Boolean(appointment),
  });
  const [replacing, setReplacing] = useState(false);
  const selectedType = catalog.data?.types.find(
    (entry) => entry.published?.id === typeId,
  )?.published;
  const definition = selectedType?.definition as TypeDefinition | undefined;
  // The person booking is usually the one seeing the visit, unless it needs a veterinarian and they are not one.
  const me = session?.user.id ?? "";
  const suggestMe = lookups.data?.staff.some((staff) => staff.id === me)
    && (definition?.staffing !== "dvm" || hasRole("DVM"));
  const clinician = clinicianChoice ?? (suggestMe ? me : "");
  const setupStaff = hasRole("DVM") || hasRole("ADMIN");
  const [planned, setPlanned] = useState<Pick<Procedure, "id" | "name" | "version">[]>([]);
  const procedures = useQuery({
    queryKey: ["procedures"],
    queryFn: listProcedures,
    enabled: Boolean(definition?.procedure_ids?.length),
  });
  const patientSpecies = lookups.data?.pets.find((pet) => pet.id === petId)?.species?.trim().toLowerCase();
  const eligibleProcedures = procedures.data?.filter((procedure) =>
    procedure.provided && definition?.procedure_ids?.includes(procedure.id)
      && (patientSpecies === "dog" || patientSpecies === "cat")
      && (procedure.species === "both" || procedure.species === patientSpecies),
  ) ?? [];
  const originalProcedures = binding.data?.planned_procedures ?? [];
  const staleProcedures = planned.some((selection) => !eligibleProcedures.some(
    (procedure) => procedure.id === selection.id && procedure.version === selection.version,
  ));
  const frozen = Boolean(binding.data && !replacing);
  const remote = visitType === "teleconsult";
  const additional = planned.some((p) => p.name === additionalPetExam);
  const reviewedReason = (selectedType || appointment?.appointment_type !== reason)
    ? reason.trim().toLowerCase() : "";
  const fixedRelatedId = frozen ? binding.data?.related_appointment_id : siblingVisit?.id;
  const relatedAppointments = useQuery({
    queryKey: ["related-pet-visits", session?.user.id, clientId, petId, appointment?.id, fixedRelatedId],
    enabled: Boolean(session?.user.id && petId && (additional || (frozen && binding.data?.related_appointment_id))),
    queryFn: async () => {
      const query = supabase.from("appointments")
        .select("id,pet_id,appointment_type,scheduled_at,status,version,visit_type")
        .eq("client_id", clientId).neq("pet_id", petId)
        .in("status", ["SCHEDULED", "CONFIRMED", "COMPLETED"])
        .order("scheduled_at", { ascending: false }).limit(100);
      const { data, error } = await (fixedRelatedId ? query.eq("id", fixedRelatedId) : query);
      if (error) throw error;
      return data.filter((row) => row.id !== appointment?.id && !!row.pet_id);
    },
  });
  const relatedVisit = relatedAppointments.data?.find((row) =>
    row.id === (frozen ? binding.data?.related_appointment_id : relatedId)
    && (!frozen || row.pet_id === binding.data?.related_pet_id));
  const serviceIssue = frozen ? null : serviceReviewIssue(planned, eligibleProcedures, remote)
    ?? ((siblingVisit || reviewedReason === additionalPetExam.toLowerCase()) && !additional
      ? "Add the Additional-Pet Exam service to this pet’s own reviewed booking." : null)
    ?? (!remote && reviewedReason === remoteService.toLowerCase()
      ? "Select Teleconsult as the location and choose a reviewed remote type." : null)
    ?? (additional && (!relatedVisit || relatedAppointments.isError || relatedAppointments.isFetching)
      ? "Select a separate visit for another pet in this household." : null)
    ?? (additional && siblingVisit && relatedVisit?.version !== siblingVisit.version
      ? "The other pet’s appointment changed. Reopen that appointment before booking this visit." : null);
  const staleResource = Boolean(
    resourceId &&
    !catalog.data?.resources.some(
      (entry) => entry.published?.id === resourceId,
    ),
  );
  function outcomeSaved(receipt: ReviewReceipt) {
    if (!("occurrence" in receipt)) return;
    setDone(true);
    refreshScheduleFacts(
      cache,
      session?.user.id ?? "",
      receipt.occurrence.pet_id,
      receipt.occurrence.client_id,
    );
    onOutcome?.(receipt);
    close();
  }
  const followupAction = useNextVisitReview(
    session?.user.id ?? "",
    "decide",
    outcomeSaved,
  );
  const completionAction = useNextVisitReview(
    session?.user.id ?? "",
    "editor",
    (receipt) => {
      const saved = editorCompletionReceiptSchema.parse(receipt);
      setDone(true);
      refreshScheduleFacts(
        cache,
        session?.user.id ?? "",
        saved.appointment.pet_id,
        saved.appointment.client_id,
      );
      close();
      if (saved.context) onCompleted?.(saved.context);
      else
        toast.success(
          "Visit saved.",
        );
    },
  );
  const completion = useCompletionCheck();
  const visitReview = useRef<HTMLDivElement>(null);
  const blocked =
    busy ||
    completion.checking ||
    managed.busy ||
    managed.unconfirmed ||
    followupAction.busy ||
    followupAction.pending ||
    completionAction.busy ||
    completionAction.pending;
  const fields = JSON.stringify({
    clientId,
    petChoice,
    clinicianChoice,
    visitType,
    address,
    local,
    duration,
    before,
    after,
    reason,
    status,
    room,
    notes,
    offsets,
    typeId,
    resourceId,
    reviewNote,
    replacing,
    relatedId,
    planned,
  });
  const baseline = useRef(fields);
  const changed = !done && (fields !== baseline.current || blocked);
  const dirty = changed || editingInstructions;
  const visit = appointment?.pet_id && session?.user.id ? {
    appointmentId: appointment.id, actor: session.user.id, petId: appointment.pet_id, version: appointment.version,
  } : null;
  const guard = (
    <NextVisitDraftGuard
      dirty={dirty}
      onDirtyChange={onDirtyChange}
      description="This appointment has unsaved or unconfirmed changes. Keep it open to save or check the action."
    />
  );
  function dismiss() {
    if (busy || managed.busy || followupAction.busy || completionAction.busy)
      return;
    if (
      !dirty ||
      window.confirm(
        managed.unconfirmed ||
          followupAction.pending ||
          completionAction.pending
          ? followupAction.pending || completionAction.pending
            ? "Leave this unconfirmed review? Its exact server action remains available on Home and Schedule."
            : "This save is unconfirmed. Leave and lose its recovery action?"
          : "Discard this unsaved appointment?",
      )
    )
      close();
  }
  function clearChoice() {
    setRelatedId(siblingVisit?.id ?? "");
    if (typeId) {
      setTypeId("");
      setResourceId("");
      setReason("");
      setRoom("");
      setReviewNote("");
      setPlanned([]);
      setNotice(
        "The patient or location changed. Your times are kept. Choose a visit type that fits.",
      );
    }
  }
  function chooseType(id: string) {
    const selected = catalog.data?.types.find(
      (entry) => entry.published?.id === id,
    )?.published;
    setTypeId(id);
    setReplacing(Boolean(id));
    setResourceId("");
    setReviewNote("");
    setPlanned([]);
    setNotice("");
    if (!selected) {
      if (binding.data) {
        const saved = binding.data.fields;
        setClientId(saved.client_id);
        setPetId(saved.pet_id);
        setVisitType(saved.visit_type);
        setAddress(appointment?.address_snapshot ?? baseAddress);
        setReason(saved.appointment_type);
        setRoom(saved.resource_name ?? "");
        setDuration(String(saved.duration_minutes));
        setBefore(String(saved.travel_before_minutes));
        setAfter(String(saved.travel_after_minutes));
      } else {
        setReason("");
        setRoom("");
      }
      return;
    }
    const proposal = selected.definition as TypeDefinition;
    setReason(proposal.name);
    setRoom("");
    setDuration(
      proposal.duration_minutes === null
        ? ""
        : String(proposal.duration_minutes),
    );
    setBefore(String(proposal.travel_before_minutes));
    setAfter(String(proposal.travel_after_minutes));
  }
  async function completeManaged(result: unknown) {
    if (!result) return;
    setDone(true);
    const saved = (result as BookingReceipt).appointment;
    refreshScheduleFacts(
      cache,
      session?.user.id ?? "",
      saved.pet_id,
      saved.client_id,
    );
    close();
    if (saved.status === "COMPLETED") {
      try {
        const context = await appointmentCompletion(saved.id, saved.version);
        if (context) onCompleted?.(context);
        else
          toast.success(
            "Visit saved.",
          );
      } catch {
        toast.error(
          "Visit saved, but the next-visit step could not load. Open it from Pending next visits.",
        );
      }
    } else announce(saved);
  }
  /** Say what was saved, and offer the day when it isn't the one on screen. */
  function announce(saved: BookingReceipt["appointment"]) {
    const day = local.slice(0, 10);
    const pet = pets.find((row) => row.id === petId)?.name ?? "Visit";
    const when = `${pet}, ${shortLocalLabel(local)}`;
    const text = !appointment
      ? `Booked: ${when}`
      : didNotHappen({ status })
        ? visitActions[status as "CANCELLED" | "NO_SHOW"].done
        : denverLocal(appointment.scheduled_at) !== local
          ? `Visit moved: ${when}`
          : "Visit updated";
    toast.success(text, shownDays?.includes(day) ? undefined : {
      duration: 10_000,
      action: { label: "View day", onClick: () => navigate(`/hub/schedule?date=${day}#appointment-${saved.id}`) },
    });
  }
  const alerts = usePatientAlertReview(petId);
  function reviewedBooking(nextStatus: Appointment["status"]) {
    const common = {
      client_id: clientId,
      pet_id: petId,
      scheduled_at: denverInstant(local),
      duration_minutes: Number(duration),
      assigned_dvm_id: clinician,
      visit_type: visitType as VisitMode,
      address_snapshot: visitType === "clinic" ? baseAddress : address,
      travel_before_minutes: Number(before),
      travel_after_minutes: Number(after),
      notes,
      reminder_offsets: reminderOffsets(offsets),
    };
    const booking: NonNullable<NextVisitOutcomeValues["booking"]> = selectedType
      ? {
          mode: "catalog",
          values: {
            ...common,
            type_version_id: selectedType.id,
            resource_version_id: resourceId || null,
            status: nextStatus,
            override_note: reviewNote.trim(),
            ...(additional && relatedVisit ? { related_appointment_id: relatedVisit.id,
              related_appointment_version: relatedVisit.version } : {}),
            ...(planned.length || originalProcedures.length
              ? { planned_procedures: planned.map(({ id, version }) => ({ id, version })) }
              : {}),
          },
        }
      : {
          mode: "custom",
          values: {
            ...common,
            appointment_type: reason,
            resource_name: room || null,
          },
        };
    return booking;
  }
  async function saveCompleted() {
    try {
      await completionAction.save({
        id: appointment?.id ?? null,
        expected_version: appointment?.version ?? null,
        booking: reviewedBooking("COMPLETED"),
      });
    } catch {
      completionAction.setError(
        "Review the completed appointment before saving.",
      );
    }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (
      lock.current ||
      editingInstructions ||
      !visitType ||
      serviceIssue ||
      blocked ||
      !session?.user.id ||
      staleResource ||
      staleProcedures ||
      ((typeId || replacing) && !selectedType)
    )
      return;
    // Open the hidden section when what needs fixing is inside it.
    try {
      reminderOffsets(offsets);
    } catch {
      setMoreOpen(true);
    }
    if (followup) {
      try {
        const booking = reviewedBooking("SCHEDULED");
        await followupAction.save(
          nextVisitOutcomeRequest(followup.occurrence.id, followup.version, {
            action: "book",
            note: "Follow-up time reviewed by staff",
            followup_on: null,
            booking,
            appointment_id: null,
            appointment_version: null,
          }),
        );
      } catch {
        followupAction.setError(
          "Review the patient, time, staff, resource and review note before saving.",
        );
      }
      return;
    }
    if (status === "COMPLETED") {
      if (appointment?.status === "COMPLETED") return saveCompleted();
      const planIds = (rows: { id: string }[]) => rows.map(({ id }) => id).sort().join();
      return completion.check({
        saved: visit && petId === visit.petId ? { id: visit.appointmentId, petId, clientId } : null,
        unsavedProcedures: Boolean(selectedType) && planIds(planned) !== planIds(originalProcedures),
        // The visit is not completed yet, so the form goes back to its saved status.
        onWarning: () => { if (appointment) setStatus(appointment.status); },
        reviewConsent: () => visitReview.current?.scrollIntoView({ block: "start" }),
        proceed: () => void saveCompleted(),
      });
    }
    if (selectedType) {
      try {
        const reviewed = reviewedBooking(status);
        if (reviewed.mode !== "catalog") throw new Error("Reviewed appointment type required");
        await completeManaged(
          await managed.save({
            id: appointment?.id ?? null,
            expectedVersion: appointment?.version ?? null,
            values: reviewed.values,
          }),
        );
      } catch {
        managed.setError(
          "Review the patient, time, staff, resource and review note before saving.",
        );
      }
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const { data, error } = await supabase.rpc("save_appointment", {
        p_actor_id: session.user.id,
        p_id: appointment?.id ?? null,
        p_expected_version: appointment?.version ?? null,
        p_client_id: clientId,
        p_pet_id: petId,
        p_scheduled_at: denverInstant(local),
        p_duration_minutes: Number(duration),
        p_appointment_type: reason,
        p_status: status,
        p_assigned_dvm_id: clinician,
        p_visit_type: visitType,
        p_address_snapshot: visitType === "clinic" ? baseAddress : address,
        p_travel_before_minutes: Number(before),
        p_travel_after_minutes: Number(after),
        p_resource_name: room,
        p_notes: notes,
        p_reminder_offsets: reminderOffsets(offsets),
      });
      if (error) throw error;
      await completeManaged({ appointment: data });
    } catch (cause) {
      setError(plainError(cause, { action: "save this appointment", check: "the schedule" }));
      if (outcomeUnknown(cause)) refreshScheduleFacts(cache, session.user.id, petId, clientId);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const needsTimeNote = Boolean(
    definition && requiresTimeReview(definition, Number(duration), Number(before), Number(after)),
  );
  // Never hide something this visit needs or already carries.
  const moreForced = Boolean(definition?.resource_kind) || staleResource
    || (visitType === "clinic" && (Number(before) > 0 || Number(after) > 0));
  const roomField = (
    visitType && !remote && <div>
    <Label htmlFor="booking-room">
      Room or equipment{definition?.resource_kind ? "" : " (optional)"}
    </Label>
    {selectedType ? (
      <select
        id="booking-room"
        className={selectClass}
        required={Boolean(definition?.resource_kind)}
        value={resourceId}
        onChange={(event) => {
          setResourceId(event.target.value);
          setRoom(
            catalog.data?.resources.find(
              (entry) =>
                entry.published?.id === event.target.value,
            )?.published?.definition.name ?? "",
          );
        }}
      >
        <option value="">
          {definition?.resource_kind
            ? "Choose one"
            : "None"}
        </option>
        {staleResource && (
          <option value={resourceId}>
            No longer available. Choose again
          </option>
        )}
        {catalog
          .data?.resources.filter((entry) => {
            const resource = entry.published?.definition as
              ResourceDefinition | undefined;
            return (
              resource &&
              resource.visit_types.some(
                (mode) => mode === visitType,
              ) &&
              (!definition?.resource_kind ||
                resource.resource_kind ===
                  definition.resource_kind)
            );
          })
          .map((entry) => (
            <option key={entry.id} value={entry.published!.id}>
              {entry.published!.definition.name}
            </option>
          ))}
      </select>
    ) : (
      <Input
        id="booking-room"
        readOnly={frozen}
        value={room}
        maxLength={150}
        onChange={(event) => setRoom(event.target.value)}
      />
    )}
  </div>
  );
  const travelFields = (
    <div className="grid gap-4 md:grid-cols-2">
      <div>
        <Label htmlFor="booking-before">
          Travel time before (minutes)
        </Label>
        <Input
          id="booking-before"
          readOnly={
            frozen ||
            Boolean(definition && !definition.allow_override)
          }
          type="number"
          min={0}
          max={240}
          required
          value={before}
          onChange={(event) => setBefore(event.target.value)}
        />
      </div>
      <div>
        <Label htmlFor="booking-after">
          Travel time after (minutes)
        </Label>
        <Input
          id="booking-after"
          readOnly={
            frozen ||
            Boolean(definition && !definition.allow_override)
          }
          type="number"
          min={0}
          max={240}
          required
          value={after}
          onChange={(event) => setAfter(event.target.value)}
        />
      </div>
    </div>
  );
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl [&_button]:min-h-11 [&_input]:min-h-11 [&>button]:min-w-11 [&>button]:right-1 [&>button]:top-1">
          <DialogHeader className="pr-10">
            <DialogTitle>
              {followup
                ? "Schedule next visit"
                : appointment
                  ? "Edit appointment"
                  : "Book appointment"}
            </DialogTitle>
          </DialogHeader>
          {lookups.isPending ||
          catalog.isPending ||
          Boolean(appointment && binding.isPending) ? (
            <p role="status">Loading booking details…</p>
          ) : lookups.isError ||
            catalog.isError ||
            Boolean(appointment && binding.isError) ? (
            <div role="alert">
              Booking details unavailable.{" "}
              <Button
                onClick={() => {
                  void lookups.refetch();
                  void catalog.refetch();
                  if (appointment) void binding.refetch();
                }}
              >
                Retry
              </Button>
            </div>
          ) : (
            <form onSubmit={save} className="space-y-4">
              {appointment && !followup && <NoReminderNote appointmentId={appointment.id} />}
              <fieldset disabled={blocked || editingInstructions} className="space-y-4">
                {siblingVisit && <p className="rounded-md border bg-muted p-3 text-sm">
                  Choose another pet, a visit type and a separate time. Each pet keeps its own chart, approvals and bill.
                </p>}
                {chooseLocation && <p className="text-sm text-muted-foreground">
                  {priorMode && `${siblingVisit ? "Other pet’s visit" : "Completed visit"} · ${visitTypeLabel(priorMode)}. `}
                  Choose the location for this new visit.
                </p>}
                <div className="grid gap-4 md:grid-cols-2">
                  <HouseholdPicker
                    household={household}
                    locked={frozen || Boolean(followup) || Boolean(siblingVisit)}
                    onChoose={(chosen) => {
                      clearChoice();
                      setPicked(chosen);
                      setClientId(chosen?.id ?? "");
                      setPetId(null);
                      if (visitType === "housecall")
                        setAddress(chosen?.housecall_address ?? "");
                    }}
                  />
                  <div>
                    <Label htmlFor="booking-pet">Patient</Label>
                    <select
                      id="booking-pet"
                      required
                      className={selectClass}
                      value={petId}
                      disabled={frozen || Boolean(followup)}
                      onChange={(event) => {
                        clearChoice();
                        setPetId(event.target.value);
                      }}
                    >
                      <option value="">Select patient</option>
                      {pets
                        .map((pet) => (
                          <option key={pet.id} value={pet.id}>
                            {pet.name}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
                {petId &&
                  alerts.data?.snapshot.legacy_allergies.text?.trim() && (
                    <div
                      role="note"
                      aria-label="Recorded patient allergies"
                      className="rounded-md border border-destructive bg-destructive/10 p-3 text-clinical-alert"
                    >
                      <p className="font-semibold">
                        Recorded patient allergies
                      </p>
                      <p>{alerts.data?.snapshot.legacy_allergies.text}</p>
                    </div>
                  )}
                {petId &&
                  (alerts.isPending ? (
                    <p role="status">Loading patient alerts…</p>
                  ) : alerts.isError ? (
                    <div role="alert">
                      Patient alerts unavailable.{" "}
                      <Button
                        type="button"
                        onClick={() => void alerts.refetch()}
                      >
                        Retry alerts
                      </Button>
                    </div>
                  ) : (
                    Boolean(
                      alerts.data?.snapshot.important_problems.length,
                    ) && (
                      <div
                        role="note"
                        className="rounded-md border border-destructive bg-destructive/10 p-3 text-clinical-alert"
                      >
                        <p className="font-semibold">
                          Important patient history
                        </p>
                        {alerts.data?.snapshot.important_problems.map(
                          (alert) => (
                            <p key={alert.id}>
                              {alert.title}
                              {alert.status === "resolved" ? " (resolved)" : ""}
                            </p>
                          ),
                        )}
                      </div>
                    )
                  ))}
                <div>
                  <Label htmlFor="booking-type">Location</Label>
                  <select
                    id="booking-type"
                    required
                    className={selectClass}
                    value={visitType}
                    onChange={(event) => {
                      clearChoice();
                      if (frozen) {
                        setReplacing(true);
                        setRoom("");
                        setReason("");
                        setNotice("Choose a visit type for the new location and confirm the planned services again.");
                      }
                      setVisitType(event.target.value);
                      if (event.target.value === "teleconsult") {
                        setAddress(remoteService);
                        setRoom("");
                        setResourceId("");
                        setBefore("0");
                        setAfter("0");
                        return;
                      }
                      setAddress(
                        event.target.value === "clinic"
                          ? baseAddress
                          : (household?.housecall_address ?? ""),
                      );
                    }}
                  >
                    {!visitType && <option value="">Choose a location</option>}
                    <option value="clinic">Clinic</option>
                    <option value="housecall">House call</option>
                    {!siblingVisit && <option value="teleconsult">Teleconsult</option>}
                  </select>
                </div>
                <div>
                  <Label htmlFor="booking-catalog-type">
                    Visit type
                  </Label>
                  <select
                    id="booking-catalog-type"
                    disabled={!visitType}
                    className={selectClass}
                    value={typeId}
                    onChange={(event) => chooseType(event.target.value)}
                  >
                    <option value="">
                      {binding.data && !replacing
                        ? `Keep: ${binding.data.type.definition.name}`
                        : "Other (type a reason)"}
                    </option>
                    {catalog
                      .data!.types.filter(
                        (entry) =>
                          entry.published &&
                          matchesType(
                            entry.published.definition as TypeDefinition,
                            lookups.data.pets.find((pet) => pet.id === petId)
                              ?.species ?? "",
                            visitType,
                          ),
                      )
                      .map((entry) => (
                        <option key={entry.id} value={entry.published!.id}>
                          {entry.published!.definition.name}
                        </option>
                      ))}
                  </select>
                  <p className="text-sm text-muted-foreground">
                    {definition
                      ? `${definition.staffing === "dvm" ? "Needs a veterinarian. " : ""}The usual time is filled in for you.`
                      : frozen
                        ? "The reason, length and travel time stay as booked. Choose a type to change them."
                        : "Only types for this pet’s species and location are listed."}
                  </p>
                  {setupStaff && (
                    <Link
                      to="/hub/tools/appointment-catalog"
                      className="inline-flex min-h-11 items-center text-sm text-primary underline"
                    >
                      {navItems.find((item) => item.path === "/hub/tools/appointment-catalog")?.label}
                    </Link>
                  )}
                </div>
                {binding.data && replacing && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => chooseType("")}
                  >
                    Keep the original visit type
                  </Button>
                )}
                {frozen && originalProcedures.length > 0 && (
                  <div className="space-y-1">
                    <h3 className="text-sm font-medium">Planned procedures</h3>
                    <ul className="list-disc pl-5 text-sm">
                      {originalProcedures.map((procedure) => (
                        <li key={procedure.id}>{procedure.name}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {selectedType && originalProcedures.length > 0 && (
                  <p className="text-sm text-muted-foreground">
                    Saving replaces the previous list of planned procedures. Add the procedures you want to keep.
                  </p>
                )}
                {definition?.procedure_ids?.length ? (
                  procedures.isPending ? (
                    <p role="status">Loading planned procedure options…</p>
                  ) : procedures.isError ? (
                    <div role="alert">
                      Planned procedure options unavailable.{' '}
                      <Button type="button" variant="outline" onClick={() => void procedures.refetch()}>Retry</Button>
                    </div>
                  ) : (
                    <ProcedureChoices
                      label="Planned procedures"
                      options={eligibleProcedures}
                      selected={planned}
                      limit={12}
                      onAdd={(id) => {
                        const procedure = eligibleProcedures.find((option) => option.id === id);
                        if (procedure) setPlanned([...planned, procedure]);
                      }}
                      onRemove={(id) => setPlanned(planned.filter((procedure) => procedure.id !== id))}
                    />
                  )
                ) : null}
                {staleProcedures && (
                  <p role="alert">A planned procedure changed. Remove the stale choice and select its current version before saving.</p>
                )}
                {serviceIssue && <p role="status" className="text-sm text-muted-foreground">{serviceIssue}</p>}
                {(frozen ? originalProcedures : planned).some((p) => p.name === "Second-Opinion Exam") && <p className="text-sm text-muted-foreground">
                  Review outside records with the clinician. File them under this patient’s documents.
                </p>}
                {(additional || (frozen && binding.data?.related_appointment_id)) && (
                  <div className="space-y-1">
                    <Label htmlFor="related-pet-appointment">Other pet’s appointment</Label>
                    <select className={selectClass} id="related-pet-appointment" disabled={frozen || Boolean(siblingVisit)}
                      value={frozen ? binding.data?.related_appointment_id : relatedId}
                      required onChange={(event) => setRelatedId(event.target.value)}>
                      <option value="">Choose a separate visit</option>
                      {relatedAppointments.data?.map((row) => (
                        <option key={row.id} value={row.id}>
                          {lookups.data.pets.find((pet) => pet.id === row.pet_id)?.name ?? "Other pet"}
                          {" · "}{denverLocal(row.scheduled_at).replace("T", " ")} · {visitTypeLabel(row.visit_type)} · {row.appointment_type}
                        </option>
                      ))}
                    </select>
                    {relatedAppointments.isFetching ? <p role="status">Checking this household’s visits…</p>
                      : relatedAppointments.isError || !relatedAppointments.data?.length || ((frozen || siblingVisit) && !relatedVisit)
                        ? <p role="alert">No matching visit available. Check the other pet’s schedule.</p>
                        : frozen && relatedVisit && relatedVisit.version !== binding.data?.related_appointment_version
                          ? <p role="alert">The other pet’s appointment changed. Verify both visits before proceeding.</p>
                        : <p className="text-sm text-muted-foreground">This booking has its own time, approvals, treatment record and bill.</p>}
                  </div>
                )}
                {staleResource && (
                  <p role="alert">
                    That room or equipment is no longer available. Clear it or
                    choose another before saving.
                  </p>
                )}
                {notice && (
                  <p role="status" className="text-sm text-muted-foreground">
                    {notice}
                  </p>
                )}
                {typeId && !selectedType && (
                  <p role="alert">
                    That visit type is no longer available. Choose another
                    before saving.
                  </p>
                )}
                {!selectedType && <div>
                  <Label htmlFor="booking-reason">Visit reason</Label>
                  <Input
                    id="booking-reason"
                    readOnly={frozen}
                    required
                    maxLength={150}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </div>}
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <Label htmlFor="booking-clinician">Assigned staff</Label>
                    <select
                      id="booking-clinician"
                      required
                      className={selectClass}
                      value={clinician}
                      onChange={(event) => setClinician(event.target.value)}
                    >
                      <option value="">Select assigned staff</option>
                      {appointment?.assigned_dvm_id &&
                        !lookups.data.staff.some(
                          (staff) => staff.id === appointment.assigned_dvm_id,
                        ) && (
                          <option value={appointment.assigned_dvm_id}>
                            Previously assigned staff (inactive)
                          </option>
                        )}
                      {lookups.data.staff.map((staff) => (
                        <option key={staff.id} value={staff.id}>
                          {staff.full_name?.trim() ||
                            `Staff ${staff.id.slice(0, 8)}`}
                        </option>
                      ))}
                    </select>
                  </div>
                  {appointment && <div>
                    <Label htmlFor="booking-status">Status</Label>
                    <select
                      id="booking-status"
                      className={selectClass}
                      value={status}
                      onChange={(event) =>
                        setStatus(event.target.value as Appointment["status"])
                      }
                    >
                      {Object.entries(visitStatuses).map(([value, { label }]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>}
                  <div>
                    <Label htmlFor="booking-time">
                      Date and time (America/Denver)
                    </Label>
                    <Input
                      id="booking-time"
                      type="datetime-local"
                      required
                      value={local}
                      onChange={(event) => setLocal(event.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="booking-duration">Duration (minutes)</Label>
                    <Input
                      id="booking-duration"
                      readOnly={
                        frozen ||
                        Boolean(
                          definition &&
                          definition.duration_minutes !== null &&
                          !definition.allow_override,
                        )
                      }
                      type="number"
                      min={15}
                      max={480}
                      required
                      value={duration}
                      onChange={(event) => setDuration(event.target.value)}
                    />
                  </div>
                </div>
                {remote ? <p className="rounded-md border bg-muted p-3 text-sm">
                  Choose a teleconsult visit type above. After saving, open the visit to add phone or video details.
                  Keep joining instructions out of the visit reason and notes.
                </p> : visitType === "housecall" && <>
                <div>
                  <Label htmlFor="booking-address">Visit address</Label>
                  <Input
                    id="booking-address"
                    required
                    maxLength={1000}
                    value={address}
                    onChange={(event) => setAddress(event.target.value)}
                  />
                  {address && (
                    <a
                      className="text-sm text-primary underline"
                      href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open directions in Google Maps
                    </a>
                  )}
                </div>
                {travelFields}
                </>}
                {(needsTimeNote || (selectedType && reviewNote)) && (
                  <div>
                    <Label htmlFor="booking-review">
                      Why is the time different?
                    </Label>
                    <Textarea
                      id="booking-review"
                      maxLength={2000}
                      required={needsTimeNote}
                      value={reviewNote}
                      onChange={(event) => setReviewNote(event.target.value)}
                    />
                    <p className="text-sm text-muted-foreground">
                      This visit type has a usual time. Say why this visit differs.
                    </p>
                  </div>
                )}
                {frozen && binding.data?.override_note && (
                  <p className="text-sm text-muted-foreground">
                    Why the time is different: {binding.data.override_note}
                  </p>
                )}
                <div>
                  <Label htmlFor="booking-notes">
                    Notes
                  </Label>
                  <Textarea
                    id="booking-notes"
                    maxLength={10000}
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                  />
                </div>
                {!moreForced && (
                  <Button type="button" variant="outline" className="w-full justify-between"
                    aria-expanded={moreOpen} aria-controls="booking-more" onClick={() => setMoreOpen(!moreOpen)}>
                    More options
                    <ChevronDown className={cn("transition-transform", moreOpen && "rotate-180")} aria-hidden="true" />
                  </Button>
                )}
                {/* Kept in the form while hidden, so a problem inside still stops the save and opens this. */}
                <div id="booking-more" hidden={!moreForced && !moreOpen} className="space-y-4"
                  onInvalidCapture={() => setMoreOpen(true)}>
                  {roomField}
                  {visitType === "clinic" && travelFields}
                  <div>
                    <Label htmlFor="booking-reminders">
                      Reminders (hours before the visit, separated by commas)
                    </Label>
                    <Input
                      id="booking-reminders"
                      value={offsets}
                      onChange={(event) => setOffsets(event.target.value)}
                    />
                    <BookingReminders local={local} offsets={offsets} onOffsets={setOffsets}
                      active={status === "SCHEDULED" || status === "CONFIRMED"} />
                  </div>
                </div>
              </fieldset>
              {/* Save, and anything that went wrong with it, stay in view on a long form. */}
              <div className="sticky -bottom-6 z-10 -mx-6 -mb-6 space-y-2 border-t bg-background px-6 py-3">
              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" disabled={blocked || editingInstructions} onClick={dismiss}>
                  Close
                </Button>
                <Button
                  type="submit"
                  disabled={
                    blocked ||
                    editingInstructions ||
                    !petId ||
                    !visitType ||
                    Boolean(serviceIssue) ||
                    alerts.isPending ||
                    alerts.isError ||
                    Boolean((typeId || replacing) && !selectedType) ||
                    staleResource || staleProcedures
                  }
                >
                  {busy || managed.busy || followupAction.busy
                    ? "Saving…"
                    : followup
                      ? "Book and record next visit"
                      : "Save appointment"}
                </Button>
              </div>
              {completionAction.error && (
                <p role="alert" className="text-destructive">
                  {completionAction.error}
                </p>
              )}
              {completionAction.pending && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    className="min-h-11"
                    disabled={completionAction.busy}
                    onClick={() => void completionAction.retry()}
                  >
                    Retry unchanged completion
                  </Button>
                  <Button
                    type="button"
                    className="min-h-11"
                    disabled={completionAction.busy}
                    onClick={() => void completionAction.checkSaved()}
                  >
                    Check saved completion
                  </Button>
                  <Button
                    type="button"
                    className="min-h-11"
                    variant="outline"
                    disabled={completionAction.busy}
                    onClick={() => void completionAction.release()}
                  >
                    Check and release review
                  </Button>
                </div>
              )}
              {followupAction.error && (
                <p role="alert" className="text-destructive">
                  {followupAction.error}
                </p>
              )}
              {followupAction.pending && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    className="min-h-11"
                    disabled={followupAction.busy}
                    onClick={() => void followupAction.retry()}
                  >
                    Retry unchanged follow-up
                  </Button>
                  <Button
                    type="button"
                    className="min-h-11"
                    disabled={followupAction.busy}
                    onClick={() => void followupAction.checkSaved()}
                  >
                    Check saved follow-up
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={followupAction.busy}
                    onClick={() => void followupAction.release()}
                  >
                    Check and release review
                  </Button>
                </div>
              )}
              {managed.error && (
                <p role="alert" className="text-destructive">
                  {managed.error}
                </p>
              )}
              {managed.error && !managed.unconfirmed && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={managed.busy}
                  onClick={() => void catalog.refetch()}
                >
                  Reload visit types
                </Button>
              )}
              {managed.unconfirmed && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    disabled={managed.busy}
                    onClick={() => void managed.retry().then(completeManaged)}
                  >
                    Retry unchanged review
                  </Button>
                  <Button
                    type="button"
                    disabled={managed.busy}
                    onClick={() =>
                      void managed.checkSaved().then(completeManaged)
                    }
                  >
                    Check saved action
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={managed.busy}
                    onClick={dismiss}
                  >
                    Close
                  </Button>
                </div>
              )}
              </div>
            </form>
          )}
          {visit && appointment && <>
            {onAddPet && appointment.status !== "CANCELLED" && appointment.status !== "NO_SHOW"
              && lookups.data?.pets.some((p) => p.id !== visit.petId && !p.archived_at && !p.deceased_at)
              && <Button type="button" variant="outline" disabled={dirty} onClick={() => onAddPet(appointment)}>
                Book another pet in this household
              </Button>}
            {appointment.visit_type === "teleconsult" && ["SCHEDULED", "CONFIRMED"].includes(appointment.status) && (
              <TeleconsultJoiningInstructions visit={visit} disabled={changed} onEditing={setEditingInstructions} />
            )}
            <SavedReminderPreview visit={visit} disabled={dirty} />
            <div ref={visitReview}>
              <ProcedureVisitPanel appointmentId={visit.appointmentId} petId={visit.petId}
                clientId={appointment.client_id} disabled={dirty || !binding.isSuccess || !lookups.isSuccess || !catalog.isSuccess} />
            </div>
          </>}
        </DialogContent>
      </Dialog>
      {completion.dialog}
      {guard}
    </>
  );
}
