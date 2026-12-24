import { PageTitle } from "@/hub/components/shared/PageTitle";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { roleLabels, staffRoles, type StaffRole } from "@/hub/lib/roles";
import { useAuth } from "@/hub/contexts/auth-context";
import { usePageTitle } from "@/hooks/use-page-title";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { navItems } from "@/hub/components/layout/nav-items";
import { StatusChip } from "@/hub/components/shared/StatusChip";
import { denverLocal, denverInstant, formatDenverDayLabel, formatDenverTime, shiftDay } from "../scheduling/time";
import { catalogList } from "../scheduling/catalog-api";
import {
  operationalTasksPage,
  operationalGenerationPolicy,
  readOperationalTask,
} from "./task-api";
import { type OperationalTask } from "./task-model";
import { TaskDetailDialog } from "./TaskDetailDialog";
import { OperationalRecovery } from "./OperationalRecovery";
import { operationalSelectClass, operationalTimeLabel } from "./task-ui";
interface DailyTasksProps {
  day: string;
  full?: boolean;
}
interface ActorTasksProps extends DailyTasksProps {
  actor: string;
}
const compactLimit = 5;
/** "Due 9:00 AM · overdue"; the date too when it isn't today. */
function dueLabel(task: OperationalTask, now: number) {
  const due = task.current.due_at;
  if (!due) return "Due time needs review";
  const sameDay = denverLocal(due).slice(0, 10) === denverLocal(new Date(now)).slice(0, 10);
  return `Due ${sameDay ? formatDenverTime(due) : operationalTimeLabel(due)}${Date.parse(due) < now ? " · overdue" : ""}`;
}
const openStates = ["pending", "started", "blocked", "needs_review"];
function ActorTasks({ actor, day, full = false }: ActorTasksProps) {
  const { hasRole } = useAuth(),
    setupStaff = hasRole("DVM") || hasRole("ADMIN");
  const [filter, setFilter] = useState("open"),
    [role, setRole] = useState(""),
    [resource, setResource] = useState(""),
    [selected, setSelected] = useState<OperationalTask | null>(null),
    [nonce, setNonce] = useState(0),
    [closedLink, setClosedLink] = useState(""),
    [params] = useSearchParams();
  const range = useMemo(() => {
    try {
      return {
        from: denverInstant(day + "T00:00"),
        until: denverInstant(shiftDay(day, 1) + "T00:00"),
      };
    } catch {
      return null;
    }
  }, [day]);
  const query = useInfiniteQuery({
    queryKey: ["operational", actor, "tasks", day, resource],
    enabled: !!range,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      operationalTasksPage(
        range!.from,
        range!.until,
        resource || null,
        pageParam,
      ),
    getNextPageParam: (last) => last.next ?? undefined,
    refetchOnWindowFocus: !selected,
  });
  const policy = useQuery({
    queryKey: ["operational", actor, "policy"],
    enabled: full && setupStaff,
    queryFn: operationalGenerationPolicy,
    refetchOnWindowFocus: !selected,
  });
  const catalog = useQuery({
    queryKey: ["operational", actor, "resource-catalog"],
    enabled: full,
    queryFn: () => catalogList("resource"),
    refetchOnWindowFocus: !selected,
  });
  const link = full ? params.get("task") : null;
  const linked = useQuery({
    queryKey: ["operational", actor, "task", link],
    enabled: !!link && link !== closedLink,
    queryFn: () => readOperationalTask(link!),
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (linked.data && link && link !== closedLink && !selected)
      setSelected(linked.data);
  }, [linked.data, link, closedLink, selected]);
  const title = day === denverLocal(new Date()).slice(0, 10)
    ? "Today's tasks"
    : range
      ? `Tasks for ${formatDenverDayLabel(day)}`
      : "Tasks";
  const rows = query.data?.pages.flatMap((page) => page.items) ?? [],
    now = Date.now();
  const visible = rows
    .filter(
      (task) =>
        (!role ||
          task.enrollment.definition.eligible_roles.includes(
            role as StaffRole,
          )) &&
        (filter === "all" ||
          (filter === "open" && openStates.includes(task.current.state)) ||
          (filter === "mine" &&
            task.current.assignee_id === actor &&
            openStates.includes(task.current.state)) ||
          (filter === "unassigned" &&
            task.current.assignee_id === null &&
            openStates.includes(task.current.state)) ||
          (filter === "overdue" &&
            task.current.due_at !== null &&
            Date.parse(task.current.due_at) < now &&
            openStates.includes(task.current.state)) ||
          (filter === "needs_review" &&
            task.current.state === "needs_review") ||
          (filter === "completed" && task.current.state === "completed")),
    )
    .sort(
      (a, b) =>
        (a.current.due_at ? Date.parse(a.current.due_at) : 0) -
          (b.current.due_at ? Date.parse(b.current.due_at) : 0) ||
        a.id.localeCompare(b.id),
    );
  return (
    <section
      aria-label={title}
      className="space-y-4 rounded-2xl border bg-card p-4 shadow-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl">{title}</h2>
          {full && (
            <p className="text-xs text-muted-foreground">
              Includes unfinished tasks from earlier days.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {full && (
            <Button
              className="min-h-11 h-auto max-w-full whitespace-normal break-words"
              variant="outline"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Refresh tasks
            </Button>
          )}
          {!full && (
            <Button
              className="min-h-11 h-auto max-w-full whitespace-normal break-words"
              variant="outline"
              asChild
            >
              <Link to={`/hub/tasks?date=${day}`}>See all tasks</Link>
            </Button>
          )}
        </div>
      </div>
      {full && setupStaff && (policy.isError ? (
        <p role="alert">Couldn't check whether new tasks are being made.</p>
      ) : policy.isPending ? (
        <p role="status">Checking task setup…</p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {policy.data?.enabled
            ? "New tasks are being made from the checklists."
            : "New tasks are not being made. Tasks already here still need finishing."}{" "}
          <Link className="underline" to="/hub/tools/task-templates">
            {navItems.find((item) => item.path === "/hub/tools/task-templates")?.label}
          </Link>
        </p>
      ))}
      {full && <div className="grid gap-3 md:grid-cols-3">
        <div>
          <Label htmlFor={`task-view-${full ? "full" : "panel"}`}>
            Task view
          </Label>
          <select
            className={operationalSelectClass}
            id={`task-view-${full ? "full" : "panel"}`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="open">Open work</option>
            <option value="mine">My tasks</option>
            <option value="unassigned">Unassigned</option>
            <option value="needs_review">Needs review</option>
            <option value="overdue">Overdue</option>
            <option value="completed">Completed</option>
            <option value="all">All tasks</option>
          </select>
        </div>
        <div>
          <Label htmlFor={`task-role-${full ? "full" : "panel"}`}>
            Who can do it
          </Label>
          <select
            className={operationalSelectClass}
            id={`task-role-${full ? "full" : "panel"}`}
            value={role}
            onChange={(e) => setRole(e.target.value)}
          >
            <option value="">Anyone</option>
            {staffRoles.map((value) => (
              <option key={value} value={value}>
                {roleLabels[value]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor={`task-resource-${full ? "full" : "panel"}`}>
            Room or equipment
          </Label>
          <select
            className={operationalSelectClass}
            id={`task-resource-${full ? "full" : "panel"}`}
            value={resource}
            onChange={(e) => setResource(e.target.value)}
          >
            <option value="">All rooms and equipment</option>
            {catalog.data?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.published?.definition.name ??
                  item.current.definition.name}
                {item.published ? "" : " · no longer in use"}
              </option>
            ))}
          </select>
          {catalog.isError && (
            <p role="alert" className="text-xs">
              Room and equipment list unavailable.{" "}
              <Button
                className="min-h-11 h-auto max-w-full whitespace-normal break-words"
                variant="outline"
                onClick={() => void catalog.refetch()}
              >
                Try again
              </Button>
            </p>
          )}
        </div>
      </div>}
      {link && linked.isError && <p role="alert">Linked task unavailable.</p>}
      {!range ? (
        <p role="alert">Choose a valid calendar day.</p>
      ) : query.isPending ? (
        <p role="status">Loading tasks…</p>
      ) : query.isError ? (
        <p role="alert">
          Tasks unavailable.{" "}
          <Button
            className="min-h-11 h-auto max-w-full whitespace-normal break-words"
            variant="outline"
            onClick={() => void query.refetch()}
          >
            Retry task list
          </Button>
        </p>
      ) : visible.length === 0 ? (
        <p className="text-sm">
          {query.hasNextPage ? "No matching tasks found so far." : full ? "No matching tasks." : "No tasks left to finish."}
        </p>
      ) : !full ? (
        <ul className="divide-y">
          {visible.slice(0, compactLimit).map((task) => (
            <li key={task.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold break-words">{task.enrollment.definition.name}</h3>
                <p className="text-sm text-muted-foreground">{dueLabel(task, now)}</p>
              </div>
              <Button className="min-h-11 shrink-0" variant="outline" aria-label={`Open ${task.enrollment.definition.name}`}
                onClick={() => setSelected(task)}>
                Open
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="space-y-3">
          {visible.map((task) => (
            <li key={task.id} className="space-y-2 rounded-xl border p-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold break-words">
                    {task.enrollment.definition.name}
                  </h3>
                  <p className="text-sm break-words">
                    {task.resource_name || "Room or equipment no longer listed"} ·{" "}
                    {task.assignee_name || "Unassigned"}
                  </p>
                  <p className="text-sm">
                    Due{" "}
                    {task.current.due_at
                      ? operationalTimeLabel(task.current.due_at)
                      : "time needs review"}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <StatusChip status={`task:${task.current.state}`} />
                  {task.current.due_at &&
                    Date.parse(task.current.due_at) < now &&
                    openStates.includes(task.current.state) && (
                      <StatusChip status="task:overdue" />
                    )}
                </div>
              </div>
              {task.assignee_eligible === false && (
                <p className="text-sm text-destructive">
                  Assignment needs review.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {task.actor_name || "Added automatically"} ·{" "}
                {operationalTimeLabel(task.current.recorded_at)}
              </p>
              <Button
                className="min-h-11 h-auto max-w-full whitespace-normal break-words"
                variant="outline"
                aria-label={`Open checklist: ${task.enrollment.definition.name}`}
                onClick={() => setSelected(task)}
              >
                Open checklist
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!full && (visible.length > compactLimit || query.hasNextPage) && (
        <p className="text-sm text-muted-foreground">More tasks are in the full list.</p>
      )}
      {full && query.hasNextPage && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            There are more tasks. The filters only cover the ones loaded so far.
          </p>
          <Button
            className="min-h-11 h-auto max-w-full whitespace-normal break-words"
            variant="outline"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            Load more tasks
          </Button>
        </div>
      )}
      {selected && (
        <TaskDetailDialog
          key={`${selected.id}:${nonce}`}
          task={selected}
          close={() => {
            setSelected(null);
            if (link) setClosedLink(link);
          }}
          reloaded={(task) => {
            setSelected(task);
            setNonce((value) => value + 1);
          }}
        />
      )}
    </section>
  );
}
export function DailyTasksPanel(props: DailyTasksProps) {
  const { session } = useAuth();
  return session ? (
    <ActorTasks key={session.user.id} actor={session.user.id} {...props} />
  ) : null;
}
export default function DailyTasksPage() {
  usePageTitle("Daily tasks");
  const [params, setParams] = useSearchParams(),
    today = denverLocal(new Date()).slice(0, 10),
    day = params.get("date") || today;
  return (
    <main className="space-y-5 p-4 md:p-6">
      <div>
        <PageTitle>Daily tasks</PageTitle>
        <p className="text-sm text-muted-foreground">
          Checklists to finish today
        </p>
      </div>
      <div className="max-w-xs">
        <Label htmlFor="operational-task-day">Day</Label>
        <Input
          className="min-h-11 h-auto max-w-full whitespace-normal break-words"
          id="operational-task-day"
          type="date"
          value={day}
          onChange={(e) => {
            setParams(
              (previous) => {
                const next = new URLSearchParams(previous);
                next.set("date", e.target.value);
                return next;
              },
              { replace: true },
            );
          }}
        />
      </div>
      <OperationalRecovery />
      <DailyTasksPanel day={day} full />
    </main>
  );
}
