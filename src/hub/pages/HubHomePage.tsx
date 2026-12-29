import { displayPhone } from "@/lib/phone";
import { messageProblemsPath } from "@/hub/features/message-problems/model";
import { useMessageProblems } from "@/hub/features/message-problems/use-message-problems";
import { systemItems } from "@/hub/features/operations/attention";
import { neverQueuedReminders, overview, schedulerJobs } from "@/hub/features/operations/OperationsApi";
import { RestockAlerts } from "@/hub/features/inventory/restocking/RestockAlerts";
import {DailyTasksPanel} from "@/hub/features/daily-tasks/DailyTasksPanel";
import {OperationalRecovery} from "@/hub/features/daily-tasks/OperationalRecovery";
import {useState} from "react";
import {NextVisitWorkspace} from "@/hub/features/scheduling/NextVisitWorkspace";
import type {NextVisitContext} from "@/hub/features/scheduling/next-visit-model";
import { Link } from "react-router-dom";
import {
  Activity,
  BellRing,
  Check,
  ClipboardList,
  FileText,
  Mail,
  MailWarning,
  MessageSquare,
  PawPrint,
  PhoneCall,
  Pill,
  type LucideIcon,
} from "lucide-react";
import { useAuth } from "@/hub/contexts/auth-context";
import { PageShell } from "@/hub/components/shared/PageShell";
import { areaClass, navItems, pageName } from "@/hub/components/layout/nav-items";
import { useGuidedMode } from "@/hub/components/layout/guided-mode";
import {
  StatusChip,
  statusToneClass,
  type StatusTone,
} from "@/hub/components/shared/StatusChip";
import { useUnreadCount } from "@/hub/hooks/use-conversations";
import {
  useClockIn,
  clockError,
  useCurrentShift,
} from "@/hub/hooks/use-time-clock";
import { usePageTitle } from "@/hooks/use-page-title";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { SwapLabel } from "@/components/ui/swap-label";
import { formatDenverDayLabel, formatDenverTime, denverLocal } from "@/hub/features/scheduling/time";
import {
  drivingDirections,
  practiceBaseAddress,
  visitAddress,
} from "@/hub/features/scheduling/housecall-route";
import { useScheduleDay } from "@/hub/features/scheduling/use-schedule-day";
import { useAppointmentStatus } from "@/hub/features/scheduling/use-appointment-status";
import { ClientConfirmedMark } from "@/hub/features/scheduling/ClientConfirmation";
import { useClientConfirmations } from "@/hub/features/scheduling/use-client-confirmations";
import { useCompletionCheck } from "@/hub/features/scheduling/use-completion-check";
import { cn } from "@/lib/utils";
import { BeforeYouHeadHome } from "@/hub/features/clinic-day/BeforeYouHeadHome";
import { noReminderReason } from "@/hub/features/clinic-day/end-of-day-lines";
import { useVisitsWithoutReminder } from "@/hub/features/clinic-day/use-visits-without-reminder";
import { notInstalled } from "@/shared/clinic-settings-api";
import { householdHref, patientHref } from "@/hub/features/patient-360/model";
import { VisitNextStep } from "@/hub/features/scheduling/VisitNextStep";
import { isOpenVisit, todaySummary } from "@/hub/features/scheduling/visit-status";
import { visitTypeLabel } from "@/hub/features/scheduling/visit-mode";

const client = supabase;

function getGreeting() {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

function useCount(
  key: string,
  enabled: boolean,
  queryFn: () => Promise<number>,
) {
  return useQuery({
    queryKey: ["today", key],
    enabled,
    staleTime: 15_000,
    refetchInterval: 30_000,
    queryFn,
  });
}

const quickActions = [
  "/hub/chats",
  "/hub/schedule",
  "/hub/tools/care-reminders",
  "/hub/clients",
  "/hub/patients",
  "/hub/inventory",
  "/hub/tools/templates",
  "/hub/inquiries",
].flatMap((path) => navItems.filter((item) => item.path === path));

interface AttentionItem {
  key: string;
  accessibleLabel: string;
  title: string;
  detail: string;
  actionLabel: string;
  path: string;
  tone: StatusTone;
  icon: LucideIcon;
  /** Direct links to the specific records behind the count, when known. */
  links?: { key: string; label: string; path: string }[];
  /** Positive phrasing used in the "All caught up" card when count is zero. */
  clearLabel: string;
  query: {
    data: number | undefined;
    isPending: boolean;
    isError: boolean;
    refetch: () => unknown;
  };
}

function AttentionRow({ item }: { item: AttentionItem }) {
  const Icon = item.icon;
  return (
    <li className="flex gap-3 py-3 first:pt-0 last:pb-0">
      <span
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
          statusToneClass[item.tone],
        )}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
      </span>
      <div className="min-w-0" role="region" aria-label={item.accessibleLabel}>
        <p className="text-sm font-semibold text-foreground">{item.title}</p>
        <p className="text-xs text-muted-foreground">{item.detail}</p>
        <Link
          to={item.path}
          className="mt-1 inline-block text-sm font-semibold text-terracotta-dark underline-offset-2 hover:underline"
        >
          {item.actionLabel} →
        </Link>
        {item.links && item.links.length > 1 && (
          <ul className="mt-1 space-y-0.5">
            {item.links.map((link) => (
              <li key={link.key}>
                <Link
                  to={link.path}
                  className="text-xs text-muted-foreground underline-offset-2 hover:text-terracotta-dark hover:underline"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function CaughtUpRow({ item }: { item: AttentionItem }) {
  return (
    <li className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
      <span className="tone-success flex h-7 w-7 shrink-0 items-center justify-center rounded-full">
        <Check className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
      <p className="text-sm text-foreground" role="region" aria-label={item.accessibleLabel}>{item.clearLabel}</p>
    </li>
  );
}

function CountStateRow({ item }: { item: AttentionItem }) {
  return (
    <li className="py-2.5">
      <div role="region" aria-label={item.accessibleLabel}>
        <p className="text-sm font-semibold text-foreground">{item.accessibleLabel}</p>
        {item.query.isError ? (
          <div role="alert">
            <p className="text-xs text-muted-foreground">Unavailable. This count could not be checked.</p>
            <Button size="sm" variant="outline" className="mt-2" onClick={() => void item.query.refetch()}>
              Retry {item.accessibleLabel.toLowerCase()}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground" role="status">Loading…</p>
        )}
      </div>
    </li>
  );
}

/** Direction C's morning checklist, styled with Direction A's warm tokens. */
function StartYourDayChecklist({
  steps,
}: {
  steps: { key: string; title: string; detail: string; done: boolean; action?: { label: string; onClick?: () => void; path?: string } }[];
}) {
  const firstOpen = steps.findIndex((step) => !step.done);
  return (
    <section
      aria-labelledby="start-your-day"
      className="rounded-2xl border-2 border-dashed border-gold/60 bg-card p-5 shadow-card"
    >
      <h2 id="start-your-day" className="font-display text-lg">
        Start your day
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        A few small things, then you're ready for the first visit.
      </p>
      <ol className="mt-3 space-y-3">
        {steps.map((step, index) => {
          const state = step.done ? "done" : index === firstOpen ? "now" : "todo";
          return (
            <li
              key={step.key}
              className={cn(
                "flex items-center gap-3 rounded-2xl bg-muted/50 p-3",
                step.done && "opacity-75",
              )}
            >
              <span
                className={cn(
                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold transition-colors duration-fast",
                  state === "done" && "tone-success",
                  state === "now" && "bg-primary text-primary-foreground",
                  state === "todo" && "tone-warning",
                )}
              >
                <SwapLabel
                  current={step.done ? "done" : "number"}
                  labels={{ number: index + 1, done: <Check className="h-4 w-4" aria-hidden="true" /> }}
                />
              </span>
              <div className="min-w-0 flex-1">
                <p
                  className={cn(
                    "text-sm font-semibold text-foreground",
                    step.done && "line-through",
                  )}
                >
                  {step.title}
                </p>
                <p className="text-xs text-muted-foreground">{step.detail}</p>
              </div>
              {step.action && !step.done && (
                step.action.path ? (
                  <Button size="sm" className="guided-touch shrink-0" asChild>
                    <Link to={step.action.path}>{step.action.label}</Link>
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    className="guided-touch shrink-0"
                    onClick={step.action.onClick}
                  >
                    {step.action.label}
                  </Button>
                )
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export default function HubHomePage() {
  const { profile, session, hasRole } = useAuth();
  const actor = session?.user.id;
  const isAdmin = hasRole("ADMIN");
  const guided = useGuidedMode().guided;
  usePageTitle("Today");

  const today = denverLocal(new Date()).slice(0, 10);
  const schedule = useScheduleDay(today, 1);
  const [nextVisit,setNextVisit]=useState<NextVisitContext|null>(null);
  const updateStatus = useAppointmentStatus({onCompleted:setNextVisit});
  const completion = useCompletionCheck();

  const visits = schedule.data?.appointments ?? [];
  const confirmations = useClientConfirmations(visits);
  const liveVisits = visits.filter(isOpenVisit);
  const nowMs = Date.now();
  const hero =
    liveVisits.find((visit) => visit.status === "CONFIRMED") ??
    liveVisits.find((visit) => {
      const start = Date.parse(visit.scheduled_at);
      return start <= nowMs && nowMs <= start + visit.duration_minutes * 60_000;
    }) ??
    liveVisits.find(
      (visit) =>
        Date.parse(visit.scheduled_at) + visit.duration_minutes * 60_000 >=
        nowMs,
    ) ??
    liveVisits[0] ??
    null;
  const restOfDay = visits.filter((visit) => visit.id !== hero?.id);

  // --- Attention counts (same queries the old count cards used) ---
  const unread = useUnreadCount();

  const refills = useCount("refills", !!actor, async () => {
    const { data, error } = await client.rpc("list_native_refills", {
      p_pet_id: null,
      p_before_at: null,
      p_before_id: null,
      p_limit: 100,
    });
    if (error) throw error;
    const page = data as { refills?: { refill?: { state?: string } }[] };
    const open = (page?.refills ?? []).filter(
      (r) => r.refill?.state === "open",
    ).length;
    return open;
  });

  const reminders = useCount("reminders", !!actor, async () => {
    const day = today;
    const [vaccines, labs] = await Promise.all([
      supabase
        .from("patient_vaccine_due_plans")
        .select("id", { count: "exact", head: true })
        .eq("status", "current")
        .eq("reminders_enabled", true)
        .lte("current_due_on", day),
      supabase
        .from("patient_lab_orders")
        .select("id", { count: "exact", head: true })
        .in("status", ["planned", "ordered"])
        .not("due_date", "is", null)
        .lte("due_date", day),
    ]);
    if (vaccines.error) throw vaccines.error;
    if (labs.error) throw labs.error;
    if (vaccines.count === null || labs.count === null)
      throw new Error("Reminder count unavailable");
    return vaccines.count + labs.count;
  });

  const unsigned = useCount("unsigned", !!actor, async () => {
    const { count, error } = await supabase
      .from("clinical_encounters")
      .select("id", { count: "exact", head: true })
      .eq("status", "draft");
    if (error) throw error;
    if (count === null) throw new Error("Unsigned note count unavailable");
    return count;
  });

  // The oldest few drafts, so "Review notes" lands on an actual note (the
  // patient's SOAP section) instead of the unfiltered patient list.
  const unsignedNotes = useQuery({
    queryKey: ["today", "unsigned-notes"],
    enabled: !!actor && (unsigned.data ?? 0) > 0,
    staleTime: 15_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clinical_encounters")
        .select("id,pet_id,visit_at,pets(name)")
        .eq("status", "draft")
        .order("visit_at", { ascending: true })
        .limit(3);
      if (error) throw error;
      return data ?? [];
    },
  });
  const unsignedLinks = (unsignedNotes.data ?? []).map((note) => ({
    key: note.id,
    label: `${note.pets?.name ?? "Patient"} · ${formatDenverDayLabel(denverLocal(note.visit_at).slice(0, 10))}`,
    path: patientHref(note.pet_id, "medical", "soap"),
  }));

  // Messages a person must act on. The link opens exactly these.
  const problemMessages = useMessageProblems(actor);
  const outbox = { ...problemMessages, data: problemMessages.data?.length };

  // The rest of the Operations list: background jobs, payments and reminders.
  const system = useCount("system", !!actor && isAdmin, async () => {
    const [counts, blocked, jobs] = await Promise.all([overview(), neverQueuedReminders(), schedulerJobs()]);
    return systemItems(counts, blocked, jobs.items).length;
  });

  const inquiries = useCount("inquiries", !!actor, async () => {
    const { data, error } = await supabase.rpc("website_inquiry_open_count");
    if (error) throw error;
    const count = Number(data);
    if (data === null || !Number.isSafeInteger(count) || count < 0)
      throw new Error("New inquiry count unavailable");
    return count;
  });

  const noReminder = useVisitsWithoutReminder();
  const noReminderVisits = noReminder.data?.visits.slice(0, 3) ?? [];
  const noReminderCount = noReminder.data?.count ?? 0;
  const byEmail = noReminder.data?.by_email ?? { count: 0, visits: [] };
  const visitLink = (visit: { id: string; scheduled_at: string }) =>
    `/hub/schedule?date=${denverLocal(visit.scheduled_at).slice(0, 10)}&visit=${visit.id}`;

  // For information only, so it is never counted as something that needs attention.
  const emailReminders: AttentionItem = {
    key: "email-reminder",
    accessibleLabel: "Reminders going by email instead of text",
    title: byEmail.count === 1 ? "1 visit reminder will go by email, not text" : `${byEmail.count} visit reminders will go by email, not text`,
    detail: byEmail.count === 1 ? `${byEmail.visits[0].client_name} stopped texts. Nothing to do.` : "These clients stopped texts. Nothing to do.",
    actionLabel: byEmail.count > 1 ? "Open the next visit" : "Open the visit",
    path: byEmail.visits[0] ? visitLink(byEmail.visits[0]) : "/hub/schedule",
    tone: "success" as const,
    icon: Mail,
    clearLabel: "No reminder changed from text to email.",
    query: { data: noReminder.data?.by_email.count, isPending: noReminder.isPending, isError: noReminder.isError, refetch: noReminder.refetch },
  };
  const attentionItems: AttentionItem[] = [
    {
      key: "outbox",
      accessibleLabel: "Messages not delivered",
      title:
        (outbox.data ?? 0) === 1
          ? "1 message may not have reached its client"
          : `${outbox.data ?? 0} messages may not have reached their clients`,
      detail: "Failed, unconfirmed, or still waiting to send.",
      actionLabel: "Check messages",
      path: messageProblemsPath,
      tone: "destructive",
      icon: MailWarning,
      clearLabel: "No failed or stuck messages.",
      query: outbox,
    },
    ...(isAdmin
      ? [
          {
            key: "system",
            accessibleLabel: "Background work",
            title:
              (system.data ?? 0) === 1
                ? "1 background check needs a look"
                : `${system.data ?? 0} background checks need a look`,
            detail: "Something that runs by itself is late, on hold or not set up.",
            actionLabel: `Open ${pageName("/hub/admin/operations")}`,
            path: "/hub/admin/operations",
            tone: "warning" as const,
            icon: Activity,
            clearLabel: "Background work is running.",
            query: system,
          },
        ]
      : []),
    {
      key: "unread",
      accessibleLabel: "Unread conversations for you",
      title:
        (unread.data ?? 0) === 1
          ? "1 conversation is waiting for a reply"
          : `${unread.data ?? 0} conversations are waiting for a reply`,
      detail: "Clients are waiting to hear back from the practice.",
      actionLabel: `Open ${pageName("/hub/chats")}`,
      path: "/hub/chats",
      tone: "info",
      icon: MessageSquare,
      clearLabel: "Your inbox is clear.",
      query: unread,
    },
    {
      key: "inquiries",
      accessibleLabel: pageName("/hub/inquiries"),
      title:
        (inquiries.data ?? 0) === 1
          ? "1 new inquiry to look at"
          : `${inquiries.data ?? 0} new inquiries to look at`,
      detail: "Someone wrote in through the website.",
      actionLabel: "Review inquiries",
      path: "/hub/inquiries",
      tone: "warning",
      icon: ClipboardList,
      clearLabel: "No new inquiries waiting.",
      query: inquiries,
    },
    ...(notInstalled(noReminder.error) ? [] : [{
      key: "no-reminder",
      accessibleLabel: "Visits with no reminder",
      title: `No reminder will go out for ${noReminderCount === 1 ? "1 coming visit" : `${noReminderCount} coming visits`}`,
      detail: noReminderVisits.length === 1
        ? `${noReminderReason(noReminderVisits[0])} ${noReminderVisits[0].phone ? `Call ${noReminderVisits[0].client_name} at ${displayPhone(noReminderVisits[0].phone)}` : `Contact ${noReminderVisits[0].client_name}`} to confirm.`
        : `These clients can't be sent one. Call each client to confirm.${noReminder.data?.visits.some((visit) => visit.email_blocker === "no_wording") ? " Some could go by email once an administrator approves email wording in Care reminders." : ""}`,
      actionLabel: noReminderCount > 1 ? "Open the next visit" : "Open the visit",
      path: noReminderVisits[0] ? visitLink(noReminderVisits[0]) : "/hub/schedule",
      links: noReminderVisits.map((visit) => ({
        key: visit.id,
        label: `${visit.client_name}${visit.phone ? ` · ${displayPhone(visit.phone)}` : ""} · ${formatDenverDayLabel(denverLocal(visit.scheduled_at).slice(0, 10))}`,
        path: visitLink(visit),
      })),
      tone: "warning" as const,
      icon: PhoneCall,
      clearLabel: "No coming visit has its reminder blocked.",
      query: { data: noReminder.data?.count, isPending: noReminder.isPending, isError: noReminder.isError, refetch: noReminder.refetch },
    }]),
    {
      key: "refills",
      accessibleLabel: "Open refill requests",
      title:
        (refills.data ?? 0) === 1
          ? "1 refill request is waiting"
          : `${refills.data ?? 0} refill requests are waiting`,
      detail: "A veterinarian approves a refill by signing a prescription.",
      actionLabel: "Review refill requests",
      path: "/hub/tools/refills",
      tone: "success",
      icon: Pill,
      clearLabel: "No refill requests are waiting.",
      query: refills,
    },
    {
      key: "reminders",
      accessibleLabel: "Reminders due",
      title:
        (reminders.data ?? 0) === 1
          ? "1 vaccine or lab reminder is due"
          : `${reminders.data ?? 0} vaccine and lab reminders are due`,
      detail: "Clients with care due today need a nudge.",
      actionLabel: "Review reminders",
      path: "/hub/tools/care-reminders",
      tone: "warning",
      icon: BellRing,
      clearLabel: "No reminders are due today.",
      query: reminders,
    },
    {
      key: "unsigned",
      accessibleLabel: "Unsigned notes",
      title:
        (unsigned.data ?? 0) === 1
          ? "1 note is still unsigned"
          : `${unsigned.data ?? 0} notes are still unsigned`,
      detail: "Signed notes keep every patient record complete.",
      actionLabel: unsignedLinks.length
        ? `Open ${unsignedLinks.length > 1 ? "oldest " : ""}unsigned note`
        : "Review notes",
      path: unsignedLinks[0]?.path ?? "/hub/patients",
      links: unsignedLinks,
      tone: "warning",
      icon: FileText,
      clearLabel: "Every note is signed.",
      query: unsigned,
    },
  ];

  // Guided steps never say "nothing to do" for a count that is not known yet.
  const uncheckedStep = (count: { isError: boolean; data: number | undefined }, what: string) =>
    count.isError
      ? { title: `Couldn't check ${what}`, detail: "Open the page to check, or try again in a moment." }
      : Number.isFinite(count.data)
        ? {}
        : { title: `Checking ${what}…`, detail: "One moment." };
  const countReady = (key: string) =>
    attentionItems.some((item) => item.key === key && !item.query.isError && Number.isFinite(item.query.data));
  const problems = attentionItems.filter(
    (item) => !item.query.isError && Number.isFinite(item.query.data) && item.query.data! > 0,
  );
  const caughtUp = attentionItems.filter(
    (item) => !item.query.isError && item.query.data === 0,
  );
  const unchecked = attentionItems.filter(
    (item) => item.query.isError || !Number.isFinite(item.query.data),
  );
  const allCounted = attentionItems.every((item) => countReady(item.key));

  // --- Guided checklist data ---
  const shift = useCurrentShift();
  const clockIn = useClockIn();
  const shiftEntry = shift.data;
  const onDuty = !!shiftEntry;
  const checklistSteps = [
    {
      key: "clock-in",
      title: "Clock in for your shift",
      detail: onDuty
        ? `On duty since ${formatDenverTime(shiftEntry.clock_in_at)}.`
        : shift.isError
          ? "Couldn't check whether you're clocked in."
          : "Tap the button so the team knows you're here.",
      done: onDuty,
      action: onDuty
        ? undefined
        : {
            label: clockIn.isPending ? "Clocking in…" : "Clock in",
            onClick: () =>
              clockIn.mutate(undefined, {
                onError: (error) => toast.error(clockError(error, "clock you in")),
              }),
          },
    },
    ...(isAdmin
      ? [
          {
            key: "outbox",
            title:
              (outbox.data ?? 0) > 0
                ? `Check ${outbox.data} ${(outbox.data ?? 0) === 1 ? "message" : "messages"} that may not have sent`
                : "No messages to fix",
            detail:
              (outbox.data ?? 0) > 0
                ? "Failed, unconfirmed, or still waiting to send."
                : "Nothing failed and nothing is stuck.",
            done: (outbox.data ?? 0) === 0 && countReady("outbox"),
            ...uncheckedStep(outbox, "messages"),
            action: { label: "Open", path: messageProblemsPath },
          },
        ]
      : []),
    {
      key: "inquiries",
      title:
        (inquiries.data ?? 0) > 0
          ? `Say hello to ${inquiries.data} new ${(inquiries.data ?? 0) === 1 ? "inquiry" : "inquiries"}`
          : "No new inquiries to match",
      detail:
        (inquiries.data ?? 0) > 0
          ? "Someone asked about appointments and isn't matched to a household yet."
          : "The website inbox is handled.",
      done: (inquiries.data ?? 0) === 0 && countReady("inquiries"),
      ...uncheckedStep(inquiries, "new inquiries"),
      action: { label: countReady("inquiries") ? "Match inquiry" : "Open", path: "/hub/inquiries" },
    },
    {
      key: "refills",
      title:
        (refills.data ?? 0) > 0
          ? `Review ${refills.data} refill ${(refills.data ?? 0) === 1 ? "request" : "requests"}`
          : "No refill requests are waiting",
      detail:
        (refills.data ?? 0) > 0
          ? "A veterinarian approves each one by signing a prescription."
          : "Every refill request is handled.",
      done: (refills.data ?? 0) === 0 && countReady("refills"),
      ...uncheckedStep(refills, "refill requests"),
      action: { label: countReady("refills") ? "Review requests" : "Open", path: "/hub/tools/refills" },
    },
  ];

  const consentLink = (visitId: string) => `/hub/schedule?date=${today}&visit=${visitId}`;

  // --- Right now hero ---
  const heroAddress = hero && hero.visit_type !== "teleconsult" ? visitAddress(hero.address_snapshot) : null;
  const heroDirections = heroAddress
    ? drivingDirections(practiceBaseAddress, heroAddress)
    : null;
  const heroTime = hero ? formatDenverTime(hero.scheduled_at) : null;
  const heroHappening = hero?.status === "CONFIRMED";
  const heroLate = !!hero && nowMs - Date.parse(hero.scheduled_at) >= 60_000;

  const firstName = profile?.first_name || "there";
  // Never "no visits" while the schedule is still loading or could not load.
  const visitLine = schedule.data ? todaySummary(visits) : "Today's visits aren't loaded yet";

  return (
    <PageShell className="max-w-6xl space-y-6">
      <header>
        <h1 className="font-display text-3xl md:text-4xl">
          {getGreeting()}, {firstName}.
        </h1>
        <p className="mt-2 text-[15px] text-muted-foreground">
          {formatDenverDayLabel(today)} ·{" "}
          {guided ? (
            "Here's your day, step by step."
          ) : (
            <>
              {visitLine}
              {problems.length > 0 && (
                <>
                  {", and "}
                  <strong className="font-semibold text-terracotta-dark">
                    {problems.length} small{" "}
                    {problems.length === 1 ? "thing needs" : "things need"} your
                    attention
                  </strong>
                  .
                </>
              )}
              {problems.length === 0 &&
                (allCounted ? " — everything is in hand." : "")}
            </>
          )}
        </p>
      </header>

      {completion.dialog}
      {confirmations.isError && (
        <p role="alert" className="text-sm">
          Client confirmations couldn't load. Refresh to try again.
        </p>
      )}
      {guided && <StartYourDayChecklist steps={checklistSteps} />}

      <div className="grid items-start gap-5 lg:grid-cols-[1.9fr_1fr]">
        <div className="min-w-0 space-y-5">
          {/* Right now */}
          <section
            aria-label="Right now"
            className="rounded-2xl bg-area-soft p-5 md:p-6"
          >
            {schedule.isPending ? (
              <p className="text-sm text-foreground/80" role="status">
                Loading today's visits…
              </p>
            ) : schedule.isError ? (
              <div role="alert">
                <p className="text-sm text-foreground/80">
                  Today's visits are unavailable.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  onClick={() => void schedule.refetch()}
                >
                  Retry
                </Button>
              </div>
            ) : hero ? (
              <>
                <p className="text-sm font-semibold text-area">
                  {heroHappening ? "Right now" : heroLate ? "Not checked in yet" : "Up next"} · {heroTime}
                </p>
                <h2 className="mt-1 font-display text-2xl md:text-3xl">
                  {hero.pets?.name ?? "Patient"} — {hero.appointment_type}
                </h2>
                <p className="mt-1 text-sm text-foreground/80">
                  {[
                    hero.pets?.species,
                    visitTypeLabel(hero.visit_type),
                    `${hero.duration_minutes} min`,
                    hero.clients?.full_name
                      ? `with ${hero.clients.full_name}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <ClientConfirmedMark className="mt-2 text-sm" confirmation={confirmations.data?.get(hero.id)} />
                {heroAddress && (
                  <p className="mt-3 text-sm">
                    <span className="mr-2 inline-grid h-7 w-7 place-items-center rounded-lg bg-card align-middle text-area">
                      <PawPrint className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    {heroAddress}
                    {heroDirections && (
                      <>
                        {" · "}
                        <a
                          className="font-medium text-terracotta-dark underline-offset-2 hover:underline"
                          href={heroDirections}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Get directions
                        </a>
                      </>
                    )}
                  </p>
                )}
                <div className="mt-4 flex flex-wrap gap-3">
                  <VisitNextStep full visit={hero} update={updateStatus} completion={completion}
                    reviewConsent={consentLink(hero.id)} />
                  {hero.pet_id ? (
                    <Button variant="outline" asChild>
                      <Link to={patientHref(hero.pet_id)}>
                        Open {hero.pets?.name ?? "patient"}'s record
                      </Link>
                    </Button>
                  ) : (
                    <Button variant="outline" asChild>
                      <Link to="/hub/schedule">Open schedule</Link>
                    </Button>
                  )}
                </div>
              </>
            ) : visits.length > 0 ? (
              <>
                <p className="text-sm font-semibold text-area">
                  All done
                </p>
                <h2 className="mt-1 font-display text-2xl md:text-3xl">
                  All done for today
                </h2>
                <p className="mt-1 text-sm text-foreground/80">
                  Every visit today is finished — {visits.filter((v) => v.status === "COMPLETED").length} completed in
                  total.
                </p>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold text-area">
                  Today
                </p>
                <h2 className="mt-1 font-display text-2xl md:text-3xl">
                  Nothing on the books today
                </h2>
                <p className="mt-1 text-sm text-foreground/80">
                  No visits are scheduled. Enjoy the quiet, or book the next
                  one from the schedule.
                </p>
                <div className="mt-4">
                  <Button variant="outline" asChild>
                    <Link to="/hub/schedule">Open schedule</Link>
                  </Button>
                </div>
              </>
            )}
          </section>

          {schedule.data && !hero && <BeforeYouHeadHome />}

          {/* The rest of your day */}
          <section
            aria-label="The rest of your day"
            className="rounded-2xl border border-border bg-card py-3 shadow-card"
          >
            <h2 className="px-5 pt-2 text-base font-semibold text-foreground">
              The rest of your day
            </h2>
            {schedule.isPending ? (
              <p className="px-5 py-3 text-sm text-muted-foreground" role="status">
                Loading…
              </p>
            ) : schedule.isError ? (
              <p className="px-5 py-3 text-sm text-muted-foreground">
                Today's visits are unavailable. Retry in Right now.
              </p>
            ) : restOfDay.length === 0 ? (
              <p className="px-5 py-3 text-sm text-muted-foreground">
                {hero
                  ? "That's the only visit today."
                  : "No visits scheduled for today."}
              </p>
            ) : (
              <ul className="mt-1 divide-y divide-border/70">
                {restOfDay.map((visit) => {
                  const address = visit.visit_type === "teleconsult" ? null : visitAddress(visit.address_snapshot);
                  const clientName = visit.clients?.full_name;
                  const clientLink = clientName ? (
                    <Link
                      to={householdHref(visit.client_id)}
                      className="underline-offset-2 hover:text-foreground hover:underline"
                    >
                      {clientName}
                    </Link>
                  ) : null;
                  const subtitle = guided ? (
                    <>
                      {visit.appointment_type} with {clientLink ?? "the client"}
                      {address ? ` at ${address}` : ""}, starting at{" "}
                      {formatDenverTime(visit.scheduled_at)}.
                    </>
                  ) : (
                    [visit.appointment_type, clientLink, address]
                      .filter(Boolean)
                      .map((part, index) => (
                        <span key={index}>
                          {index > 0 && " · "}
                          {part}
                        </span>
                      ))
                  );
                  return (
                    <li
                      key={visit.id}
                      className="grid grid-cols-[76px_1fr_auto] items-center gap-3 px-5 py-3"
                    >
                      <div className="tabular-nums">
                        <p className="text-[15px] font-bold leading-tight text-foreground">
                          {formatDenverTime(visit.scheduled_at)}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {visitTypeLabel(visit.visit_type)}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {visit.pet_id ? (
                            <Link
                              to={patientHref(visit.pet_id)}
                              className="underline-offset-2 hover:underline"
                            >
                              {visit.pets?.name ?? "Patient"}
                            </Link>
                          ) : (
                            (visit.pets?.name ?? "Patient")
                          )}{" "}
                          — {visit.appointment_type}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {subtitle}
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <StatusChip status={visit.status} />
                        <ClientConfirmedMark confirmation={confirmations.data?.get(visit.id)} />
                        <VisitNextStep visit={visit} petName={visit.pets?.name ?? "this visit"} update={updateStatus}
                          completion={completion} reviewConsent={consentLink(visit.id)} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        {/* Right rail */}
        <aside className="min-w-0 space-y-4">
          {unchecked.length > 0 && (
            <section aria-label="Counts to check" className="rounded-2xl border border-border bg-card p-5 shadow-card">
              <h2 className="text-sm font-bold text-foreground">Counts to check</h2>
              <ul className="mt-2 divide-y divide-border/60">
                {unchecked.map((item) => <CountStateRow key={item.key} item={item} />)}
              </ul>
            </section>
          )}
          {problems.length > 0 && (
            <section
              aria-label="Needs a little care"
              className="rounded-2xl border border-border bg-card p-5 shadow-card"
            >
              <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                Needs a little care
                <span className="ml-auto rounded-full bg-warning px-2 py-0.5 text-xs font-bold text-warning-foreground">
                  {problems.length}
                </span>
              </h2>
              <ul className="mt-2 divide-y divide-border/60">
                {problems.map((item) => (
                  <AttentionRow key={item.key} item={item} />
                ))}
              </ul>
            </section>
          )}
          {byEmail.count > 0 && (
            <section aria-label="Good to know" className="rounded-2xl border border-border bg-card p-5 shadow-card">
              <h2 className="text-base font-semibold text-foreground">Good to know</h2>
              <ul className="mt-2"><AttentionRow item={emailReminders} /></ul>
            </section>
          )}
          {caughtUp.length > 0 && (
            <section
              aria-label="All caught up"
              className="rounded-2xl border border-border bg-card p-5 shadow-card"
            >
              <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                All caught up
                <span className="tone-success ml-auto flex h-5 w-5 items-center justify-center rounded-full">
                  <Check className="h-3 w-3" aria-hidden="true" />
                </span>
              </h2>
              <ul className="mt-2 divide-y divide-border/60">
                {caughtUp.map((item) => (
                  <CaughtUpRow key={item.key} item={item} />
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>

      {/* Quick actions, demoted to a compact secondary row */}
      <section aria-labelledby="home-actions">
        <h2
          id="home-actions"
          className="text-base font-semibold text-foreground"
        >
          Jump to
        </h2>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {quickActions.map((action) => (
            <Link
              key={action.path}
              to={action.path}
              className={cn("flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card p-2.5 text-sm font-semibold text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", areaClass[action.area])}
            >
              <span className="area-tile h-9 w-9 rounded-lg" aria-hidden="true">
                <action.icon className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0">{action.label}</span>
            </Link>
          ))}
        </div>
      </section>
      <OperationalRecovery/>
      <RestockAlerts compact />
      <DailyTasksPanel day={denverLocal(new Date()).slice(0,10)}/>
      <NextVisitWorkspace context={nextVisit} onContext={setNextVisit}/>
    </PageShell>
  );
}
