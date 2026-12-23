import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Clock, Play, Square, Users } from "lucide-react";
import { format } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { useAuth } from "@/hub/contexts/auth-context";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { MyTimeTabs } from "@/hub/features/time-clock/MyTimeTabs";
import { fixTimeHref, isLikelyForgotten } from "@/hub/features/time-clock/my-time";
import { BreakControls } from "@/hub/features/workforce/BreakControls";
import { useShiftBreaks } from "@/hub/features/workforce/BreakState";
import { timeClockTotals } from "@/hub/features/time-clock/time-totals";
import {
  useCurrentShift, useClockIn, useClockOut, clockError, useMyShifts, useOnDutyStaff,
  durationSeconds, type TimeEntry,
} from "@/hub/hooks/use-time-clock";

function fmtClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function fmtHm(totalSeconds: number): string {
  const m = Math.round(totalSeconds / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export default function TimeClockPage() {
  const navigate = useNavigate();
  const { hasRole } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const { data: current, isLoading, isError: currentFailed, refetch: refetchCurrent } = useCurrentShift();
  const { data: shifts = [], isError: shiftsFailed, refetch: refetchShifts } = useMyShifts(30);
  const { data: onDuty = [], isError: onDutyFailed, refetch: refetchOnDuty } = useOnDutyStaff(isAdmin);
  const clockIn = useClockIn();
  const clockOut = useClockOut();
  const shiftBreaks = useShiftBreaks();

  // Keep elapsed totals current, including the Denver day changing while off duty.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const elapsed = current ? durationSeconds(current, now) : 0;
  const forgotten = current && isLikelyForgotten(elapsed) ? current : null;
  const isOpen = (s: TimeEntry) => !s.clock_out_at;
  const { today: todaySeconds, week: weekSeconds } = timeClockTotals(shifts, now);

  const handleClockIn = () => clockIn.mutate(undefined, {
    onSuccess: () => { toast.success("Clocked in"); void shiftBreaks.query.refetch(); },
    onError: (e) => toast.error(clockError(e, "clock you in")),
  });
  const handleClockOut = async () => {
    // Close an open meal first. If that fails, still clock out: the meal stays open and can be ended below.
    if (shiftBreaks.openMeal) {
      try {
        await shiftBreaks.send("end_meal", {}, shiftBreaks.openMeal.id);
      } catch {
        toast.error("Your meal is still open. Tap End meal after you clock out.");
      }
    }
    clockOut.mutate(undefined, {
      onSuccess: () => {
        toast.success("Clocked out");
        void shiftBreaks.query.refetch();
        if (forgotten) navigate(fixTimeHref(forgotten.id));
      },
      onError: (e) => toast.error(clockError(e, "clock you out")),
    });
  };

  return (
    <PageShell>
      <PageHeader path="/hub/time" />
      <MyTimeTabs />
      <div className="max-w-2xl space-y-4">
        {/* Clock in/out */}
        <Card>
          <CardContent className="flex flex-col items-center gap-4 p-6">
            {isLoading ? (
              <Skeleton className="h-12 w-48" />
            ) : currentFailed ? (
              // Without this the card would say "Not clocked in" and offer a Clock in
              // button to somebody who may already be on the clock.
              <LoadErrorState
                label="Your time clock"
                className="py-2"
                detail="We could not check whether you are clocked in. Do not clock in again until this loads — ask an admin to check the timesheet."
                onRetry={() => void refetchCurrent()}
              />
            ) : (
              <>
                <div className="text-center">
                  <p className="text-xs uppercase tracking-wider text-muted-foreground">
                    {current ? "On the clock" : "Not clocked in"}
                  </p>
                  <p className={current ? "mt-1 font-mono text-4xl font-bold tabular-nums text-success" : "mt-1 font-mono text-4xl font-bold tabular-nums text-muted-foreground"}>
                    {fmtClock(elapsed)}
                  </p>
                  {current && (
                    <p className="mt-1 text-xs text-muted-foreground">Since {format(new Date(current.clock_in_at), "h:mm a")}</p>
                  )}
                </div>
                {forgotten && (
                  <p role="status" className="w-full rounded-lg border border-warning p-3 text-sm">
                    Still clocked in from {format(new Date(forgotten.clock_in_at), "EEE h:mm a")}. Forgot to clock out? Clock out now, then send the correct time.
                  </p>
                )}
                {current ? (
                  <Button size="lg" variant="destructive" className="h-14 w-full max-w-xs gap-2" disabled={clockOut.isPending || shiftBreaks.pending} onClick={() => void handleClockOut()}>
                    <Square className="h-4 w-4" /> {clockOut.isPending ? "Clocking out…" : "Clock out"}
                  </Button>
                ) : (
                  <Button size="lg" className="h-14 w-full max-w-xs gap-2 bg-success text-success-foreground hover:bg-success/90" disabled={clockIn.isPending} onClick={handleClockIn}>
                    <Play className="h-4 w-4" /> {clockIn.isPending ? "Clocking in…" : "Clock in"}
                  </Button>
                )}
                <BreakControls shiftBreaks={shiftBreaks} now={now} />
              </>
            )}
          </CardContent>
        </Card>

        {/* Totals. A dash, not 0m, when the shifts could not be read — a false
            zero would say "you have worked nothing today". */}
        <div className="grid grid-cols-2 gap-3">
          <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Today (Denver)</p><p className="mt-1 text-2xl font-bold tabular-nums">{shiftsFailed ? "—" : fmtHm(todaySeconds)}</p></CardContent></Card>
          <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Past 7 days</p><p className="mt-1 text-2xl font-bold tabular-nums">{shiftsFailed ? "—" : fmtHm(weekSeconds)}</p></CardContent></Card>
        </div>

        <p className="text-xs text-muted-foreground">Time on the clock, before unpaid meals are taken out. Time &amp; leave shows paid hours.</p>

        {/* Admin: on duty now */}
        {isAdmin && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Users className="h-4 w-4 text-primary" /> On duty now</CardTitle></CardHeader>
            <CardContent>
              {onDutyFailed ? (
                <LoadErrorState label="Who is on duty" className="py-4" onRetry={() => void refetchOnDuty()} />
              ) : onDuty.length === 0 ? (
                <p className="py-2 text-sm text-muted-foreground">No staff clocked in.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {onDuty.map((s) => (
                    <Badge key={s.id} variant="secondary" className="gap-1.5">
                      <span className="inline-block h-2 w-2 rounded-full bg-success" />{s.full_name || "Staff"}
                    </Badge>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* Recent shifts */}
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Clock className="h-4 w-4 text-primary" /> Recent shifts</CardTitle></CardHeader>
          <CardContent className="p-0">
            {shiftsFailed ? (
              <LoadErrorState label="Your recent shifts" className="py-4" onRetry={() => void refetchShifts()} />
            ) : shifts.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">No shifts in the last 30 days.</p>
            ) : (
              <div className="divide-y">
                {shifts.map((s) => (
                  <div key={s.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                    <div>
                      <p className="font-medium">{format(new Date(s.clock_in_at), "EEE, MMM d")}</p>
                      <p className="text-xs text-muted-foreground">
                        {format(new Date(s.clock_in_at), "h:mm a")} – {s.clock_out_at ? format(new Date(s.clock_out_at), "h:mm a") : "now"}
                      </p>
                    </div>
                    {isOpen(s)
                      ? <Badge variant="secondary" className="gap-1.5"><span className="inline-block h-2 w-2 rounded-full bg-success animate-pulse" />Active</Badge>
                      : (
                        <div className="flex items-center gap-3">
                          <span className="tabular-nums text-muted-foreground">{fmtHm(durationSeconds(s, now))}</span>
                          <Link className="inline-flex min-h-11 items-center text-primary underline" to={fixTimeHref(s.id)} aria-label={`Fix a time for ${format(new Date(s.clock_in_at), "EEE, MMM d, h:mm a")}`}>Fix a time</Link>
                        </div>
                      )}
                  </div>
                ))}
              </div>
            )}
            <p className="border-t px-4 py-2 text-sm text-muted-foreground">
              Forgot to clock in?{" "}
              <Link className="inline-flex min-h-11 items-center text-primary underline" to={fixTimeHref()}>Add a missed shift</Link>
            </p>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
