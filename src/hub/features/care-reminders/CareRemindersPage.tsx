import { NativeSelect } from "@/components/ui/native-select";
import { pageName } from "@/hub/components/layout/nav-items";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { useEffect, useState } from "react";
import { Link, useBlocker } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/hub/contexts/auth-context";
import { deliveryLabel, deliveryStatusUnavailable } from "@/hub/features/communications/delivery-status";
import { careDb } from "./model";
import { RecurringCareTemplates } from "@/hub/features/care-plans/RecurringCareTemplates";
import { RecurringCareDashboard } from "@/hub/features/care-plans/RecurringCareDashboard";
import { RecurringCareDeliverySettings } from "@/hub/features/care-plans/RecurringCareDeliverySettings";
import { ReminderDeliverySettings } from "./ReminderDeliverySettings";
import { StoppedReminders } from "@/hub/features/clinic-settings/StoppedReminders";
import { CareReminderSettings } from "./CareReminderSettings";
import { denverCalendarDay, addCareDays } from "./date-tools";
import { patientHref } from "@/hub/features/patient-360/model";
import { formatDenverTime } from "../scheduling/time";
import { visitTypeLabel } from "../scheduling/visit-mode";

// `QUEUED` (handed to the outbound delivery worker) is newer than the
// generated enum types, so statuses are matched as plain strings.
const APPOINTMENT_REMINDER_LABELS: Record<string, string> = {
  PENDING: "Pending",
  QUEUED: "Queued",
};
interface DueItem {
  id: string;
  kind: string;
  petId: string | null;
  name: string;
  due: string;
  detail: string;
}
const reminderKind = (kind: string) =>
  kind === "lab" ? "Lab work" : kind === "vaccine" ? "Vaccine" : "Care plan";

export function CareRemindersPage() {
  const { hasRole } = useAuth();
  // Veterinarians set the care intervals; administrators set wording and delivery.
  const canSetUp = hasRole("ADMIN") || hasRole("DVM");
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [deliveryDirty, setDeliveryDirty] = useState(false);
  const [recurrenceDirty, setRecurrenceDirty] = useState(false);
  const [recurringDeliveryDirty, setRecurringDeliveryDirty] = useState(false);
  const dirty = settingsDirty || deliveryDirty || recurrenceDirty || recurringDeliveryDirty;
  const blocker = useBlocker(dirty);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [dirty]);
  const guard = (
    <AlertDialog open={blocker.state === "blocked"}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Leave with unsaved settings?</AlertDialogTitle>
          <AlertDialogDescription>
            Your unsaved practice settings will be lost. Save your review before
            leaving to keep it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            onClick={() => blocker.state === "blocked" && blocker.reset()}
          >
            Keep editing
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={() => blocker.state === "blocked" && blocker.proceed()}
          >
            Discard and leave
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  const [filter, setFilter] = useState("upcoming");
  const [page, setPage] = useState(0);
  const today = denverCalendarDay();
  const data = useQuery({
    queryKey: ["care-due-dashboard", filter, page, today],
    queryFn: async () => {
      let vaccines = careDb
        .from("patient_vaccine_due_plans")
        .select("*")
        .eq("status", "current")
        .order("current_due_on")
        .order("id");
      let labs = supabase
        .from("patient_lab_orders")
        .select("id,pet_id,test_name,due_date,status")
        .in("status", ["planned", "ordered"])
        .not("due_date", "is", null)
        .order("due_date")
        .order("id");
      if (filter === "overdue") {
        vaccines = vaccines.lt("current_due_on", today);
        labs = labs.lt("due_date", today);
      } else if (filter === "upcoming") {
        vaccines = vaccines
          .gte("current_due_on", today)
          .lte("current_due_on", addCareDays(today, 30));
        labs = labs
          .gte("due_date", today)
          .lte("due_date", addCareDays(today, 30));
      }
      const results = await Promise.all([
        vaccines.range(page * 20, page * 20 + 20),
        labs.range(page * 20, page * 20 + 20),
      ]);
      for (const result of results) {
        if (result.error) throw result.error;
      }
      const vaccineRows = results[0].data;
      const labRows = results[1].data;
      const rows: DueItem[] = [
        ...(vaccineRows ?? []).slice(0, 20).map((v) => ({
          id: v.id,
          kind: "Vaccine",
          petId: v.pet_id,
          name: v.group_key,
          due: v.current_due_on,
          detail: v.reminders_enabled ? "Reminders on" : "Reminders off",
        })),
        ...(labRows ?? []).slice(0, 20).map((l) => ({
          id: l.id,
          kind: "Lab",
          petId: l.pet_id,
          name: l.test_name,
          due: l.due_date!,
          detail: `Lab order ${l.status}`,
        })),
      ];
      const petIds = [
        ...new Set(
          rows
            .map((row) => row.petId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      if (petIds.length) {
        const { data: pets, error } = await supabase
          .from("pets")
          .select("id,name,archived_at,deceased_at")
          .in("id", petIds);
        if (error) throw error;
        return {
          rows: rows
            .filter((row) =>
              pets.some(
                (p) => p.id === row.petId && !p.archived_at && !p.deceased_at,
              ),
            )
            .map((row) => ({
              ...row,
              detail: `${pets.find((p) => p.id === row.petId)?.name} · ${row.detail}`,
            })),
          more: (vaccineRows?.length ?? 0) > 20 || (labRows?.length ?? 0) > 20,
        };
      }
      return {
        rows,
        more: (vaccineRows?.length ?? 0) > 20 || (labRows?.length ?? 0) > 20,
      };
    },
  });
  const jobs = useQuery({
    queryKey: ["care-reminder-jobs"],
    queryFn: async () => {
      const { data, error } = await careDb
        .from("care_reminder_jobs")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(30);
      if (error) throw error;
      return data;
    },
  });
  const appointments = useQuery({
    queryKey: ["care-appointment-reminders"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("appointment_reminders")
        .select(
          "id,appointment_id,appointment_version,remind_at,channel,status,appointments!inner(version,scheduled_at,visit_type,pets!appointments_pet_id_fkey(name))",
        )
        .filter("status", "in", "(PENDING,QUEUED)")
        .in("appointments.status", ["SCHEDULED", "CONFIRMED"])
        .gt("appointments.scheduled_at", new Date().toISOString())
        .order("remind_at")
        .limit(30);
      if (error) throw error;
      return data.filter((row) => row.appointments?.version === row.appointment_version);
    },
  });
  const jobIds = [
    ...(jobs.data?.map((job) => job.id) ?? []),
    ...(appointments.data?.map((job) => job.id) ?? []),
  ];
  const links = useQuery({
    queryKey: ["reminder-outbox-links", jobIds],
    enabled: jobIds.length > 0,
    queryFn: async () => {
      const { data, error } = await careDb
        .from("reminder_outbox_links")
        .select("job_kind,job_id,outbox_id,state,reason,invalidated_at")
        .in("job_id", jobIds);
      if (error) throw error;
      return data;
    },
  });
  const outboxIds =
    links.data
      ?.map((link) => link.outbox_id)
      .filter((id): id is string => Boolean(id)) ?? [];
  const outcomes = useQuery({
    queryKey: ["reminder-outbox-outcomes", outboxIds],
    enabled: outboxIds.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("communication_outbox")
        .select("id,state,last_error")
        .in("id", outboxIds);
      if (error) throw error;
      return data;
    },
  });
  function deliveryState(kind: string, id: string) {
    if (links.isError || outcomes.isError) return deliveryStatusUnavailable;
    if (links.isLoading) return "Loading delivery status…";
    const link = links.data?.find(
      (item) => item.job_kind === kind && item.job_id === id,
    );
    if (!link) return "Not sent yet";
    if (link.state === "blocked") return deliveryLabel(link.state);
    if (outcomes.isLoading) return "Loading delivery status…";
    const outcome = outcomes.data?.find((item) => item.id === link.outbox_id);
    return deliveryLabel(outcome?.state);
  }
  return (
    <section className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
        {guard}
        <PageHeader path="/hub/tools/care-reminders" description="Pets due for care, and the reminders going out." />
        <StoppedReminders />
        <RecurringCareDashboard />
        <section aria-labelledby="vaccines-labs-due" className="space-y-3">
        <h2 id="vaccines-labs-due" className="font-display text-xl">Vaccines and lab work due</h2>
        <div className="max-w-sm">
          <Label htmlFor="care-filter">Show</Label>
          <NativeSelect
            id="care-filter"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setPage(0);
            }}
          >
            <option value="upcoming">Next 30 days</option>
            <option value="overdue">Overdue</option>
            <option value="all">All due dates</option>
          </NativeSelect>
        </div>
        {data.isLoading && <LoadingState label="Loading current due dates…" />}
        {data.isError && (
          <LoadErrorState compact label="Due dates" onRetry={() => void data.refetch()} />
        )}
        <ul className="space-y-2">
          {data.data?.rows.map((row) => (
            <li key={`${row.kind}-${row.id}`} className="rounded-md border p-3">
              <p className="font-medium">
                {row.kind}: {row.name} · due {row.due}
              </p>
              <p className="text-sm">{row.detail}</p>
              {row.petId ? (
                <Link
                  className="text-sm text-primary underline"
                  to={patientHref(
                    row.petId,
                    "medical",
                    row.kind === "Lab" ? "labs" : "vaccine-plans",
                  )}
                >
                  {row.kind === "Lab" ? "Open patient lab orders" : "Open patient due plan"}
                </Link>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No patient is linked to this record.
                </p>
              )}
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={!page}
            onClick={() => setPage(page - 1)}
          >
            Previous due dates
          </Button>
          <Button
            variant="outline"
            disabled={!data.data?.more}
            onClick={() => setPage(page + 1)}
          >
            Next due dates
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Up to 20 vaccines and 20 lab orders at a time. Archived and deceased
          pets are left out.
        </p>
        </section>
        <section className="space-y-3">
          <h2 className="font-display text-xl">Reminders for due care</h2>
          <p className="text-sm text-muted-foreground">
            The latest 30 vaccine, lab and care reminders, and what happened to
            each one. Sent does not mean delivered until it says so.
          </p>
          {jobs.isError && (
            <p role="alert">
              Reminder jobs could not load.{" "}
              <Button onClick={() => void jobs.refetch()}>
                Retry care jobs
              </Button>
            </p>
          )}
          {(links.isError || outcomes.isError) && (
            <p role="alert">
              Delivery status could not load.{" "}
              <Button
                onClick={() =>
                  void Promise.all([
                    links.refetch(),
                    ...(outboxIds.length ? [outcomes.refetch()] : []),
                  ])
                }
              >
                Retry reminder delivery status
              </Button>
            </p>
          )}
          {jobs.isSuccess && !jobs.data.length && <p className="text-sm">No care reminders yet.</p>}
          {jobs.data?.map((job) => (
            <div key={job.id} className="rounded-md border p-3">
              <p>
                {reminderKind(job.source_kind)} · {job.channel === "sms" ? "Text" : "Email"} · sends{" "}
                {job.scheduled_on} · due {job.due_on}
                {job.status === "pending" ? "" : ` · ${job.status}`}
              </p>
              <p className="text-sm">{deliveryState("care", job.id)}</p>
              <p className="whitespace-pre-wrap text-sm">{job.rendered_body}</p>
              {job.invalidation_reason && (
                <p className="text-sm">{job.invalidation_reason}</p>
              )}
            </div>
          ))}
        </section>
        <section className="space-y-3">
          <h2 className="font-display text-xl">
            Appointment reminders
          </h2>
          <p className="text-sm text-muted-foreground">
            Up to 30 reminders for upcoming visits. Open an appointment to review its wording,
            adjust the lead times or turn off reminders. Times are in Denver.
          </p>
          {appointments.isError && (
            <p role="alert">
              Appointment reminders could not load.{" "}
              <Button onClick={() => void appointments.refetch()}>
                Retry appointment queue
              </Button>
            </p>
          )}
          {appointments.isSuccess && !appointments.data.length && <p className="text-sm">No upcoming appointment reminders.</p>}
          {appointments.data?.map((a) => {
            const day = denverCalendarDay(a.appointments.scheduled_at);
            return <div key={a.id} className="space-y-1 rounded-md border p-3 text-sm">
              <Link className="inline-flex min-h-11 items-center font-medium text-primary underline"
                to={`/hub/schedule?date=${day}#appointment-${a.appointment_id}`}>
                {a.appointments.pets?.name ?? "Patient"} · {visitTypeLabel(a.appointments.visit_type)}
                {" · "}{day} at {formatDenverTime(a.appointments.scheduled_at)}
              </Link>
              <p>{denverCalendarDay(a.remind_at)} at {formatDenverTime(a.remind_at)} · {a.channel} ·{" "}
                {APPOINTMENT_REMINDER_LABELS[a.status] ?? a.status} · {deliveryState("appointment", a.id)}
              </p>
            </div>;
          })}
          <Link className="text-primary underline" to="/hub/schedule">
            Open {pageName("/hub/schedule")}
          </Link>
        </section>
        {canSetUp && (
          <details className="rounded-md border p-4">
            <summary className="min-h-11 cursor-pointer content-center font-display text-xl">Reminder setup</summary>
            <p className="mb-6 text-sm text-muted-foreground">
              Care intervals, message wording and when reminders may go out.
            </p>
            {/* Stays mounted while closed, so the unsaved-changes warning still works. */}
            <div className="space-y-6">
              <RecurringCareTemplates onDirtyChange={setRecurrenceDirty} />
              <CareReminderSettings onDirtyChange={setSettingsDirty} />
              <ReminderDeliverySettings onDirtyChange={setDeliveryDirty} />
              <RecurringCareDeliverySettings onDirtyChange={setRecurringDeliveryDirty} />
            </div>
          </details>
        )}
      </div>
    </section>
  );
}
