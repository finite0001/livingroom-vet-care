import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";
import { usePageTitle } from "@/hooks/use-page-title";
import { PageShell } from "@/hub/components/shared/PageShell";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { SectionCard } from "@/hub/components/shared/SectionCard";
import { functionErrorMessage } from "@/hub/lib/function-error";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";
import { isAdministrator, roleLabels, staffRoles, type StaffRole } from "@/hub/lib/roles";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { PricePermissionList } from "@/hub/features/clinic-settings/PricePermissionList";
import { StaffDepartureChecklist } from "@/hub/features/clinic-settings/StaffDepartureChecklist";
import { StoppedReminders } from "@/hub/features/clinic-settings/StoppedReminders";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface StaffRow {
  id: string;
  first_name: string;
  last_name: string;
  full_name: string;
  role: StaffRole;
  is_active: boolean;
  phone: string | null;
}

/** A change that waits for a yes: turning access off, or giving or removing administrator rights. */
interface PendingChange {
  row: StaffRow;
  /** The new role, or null when access is being turned off. */
  role: StaffRole | null;
}

const staffName = (row: StaffRow) => row.full_name || "This person";

function confirmationText({ row, role }: PendingChange, ownAccount: boolean) {
  const name = staffName(row);
  const own = ownAccount ? " This is your own account." : "";
  if (role === null)
    return {
      title: `Turn off ${name}'s access?`,
      detail: `They will be signed out and can't use the hub until you turn it back on.${own}`,
      action: "Turn off access",
    };
  if (role === "ADMIN")
    return {
      title: `Make ${name} an administrator?`,
      detail: `They will be able to change clinic settings, staff accounts and other people's access.${own}`,
      action: "Make administrator",
    };
  return {
    title: `Change ${name} to ${roleLabels[role]}?`,
    detail: `They will no longer be an administrator, so they lose clinic settings, staff accounts and reports.${own}`,
    action: "Change role",
  };
}

export default function AdminStaffPage() {
  usePageTitle("Staff Management");
  const { hasRole, session, refreshProfile } = useAuth();
  const isAdmin = isAdministrator(hasRole);
  const qc = useQueryClient();
  const [invite, setInvite] = useState({ email: "", first_name: "", last_name: "" });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [turnedOffAt, setTurnedOffAt] = useState(0);
  // Shown on that person's row, so it is in view on a phone.
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const afterChange = (row: StaffRow) => {
    void refreshStaffFacts(qc);
    // Your own rights come from the signed-in profile, not from these lists.
    if (row.id === session?.user.id) void refreshProfile();
  };

  const { data: staff, isLoading, error } = useQuery({
    queryKey: ["admin-staff"],
    queryFn: async (): Promise<StaffRow[]> => {
      const { data, error } = await supabase
        .from("profiles")
        .select("id, first_name, last_name, full_name, role, is_active, phone")
        .order("is_active", { ascending: false })
        .order("last_name");
      if (error) throw error;
      return data as StaffRow[];
    },
    enabled: isAdmin,
  });

  const inviteStaff = useMutation({
    mutationFn: async () => {
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session?.user.id) throw new Error("Sign in again to invite staff.");
      const { data, error } = await supabase.functions.invoke("invite-staff", { body: invite });
      if (error) throw new Error(await functionErrorMessage(error, "The invitation could not be sent. Check your connection and try again."));
      if (!data?.success) throw new Error(data?.error || "Invitation failed");
    },
    onSuccess: () => {
      setInvite({ email: "", first_name: "", last_name: "" });
      void refreshStaffFacts(qc);
    },
  });

  const toggleActive = useMutation({
    mutationFn: async (row: StaffRow) => {
      setBusyId(row.id);
      setRowError(null);
      const { error } = await supabase.rpc("admin_set_staff_active", {
        _target_user: row.id,
        _is_active: !row.is_active,
      });
      if (error) throw error;
    },
    onSuccess: (_d, row) => {
      toast.success(`${staffName(row)}'s access is ${row.is_active ? "off" : "on"}`);
      if (row.is_active) setTurnedOffAt(Date.now());
      afterChange(row);
    },
    onError: (e: Error, row) => setRowError({ id: row.id, message: e.message || "Access was not changed. Try again." }),
    onSettled: () => setBusyId(null),
  });

  const changeRole = useMutation({
    mutationFn: async ({ row, role }: { row: StaffRow; role: StaffRole }) => {
      setBusyId(row.id);
      setRowError(null);
      const { error } = await supabase.rpc("admin_update_staff_role", {
        _target_user: row.id,
        _new_role: role,
      });
      if (error) throw error;
    },
    onSuccess: (_d, { row, role }) => {
      toast.success(`${staffName(row)} is now ${roleLabels[role]}`);
      afterChange(row);
    },
    onError: (e: Error, { row }) => setRowError({ id: row.id, message: e.message || "The role was not changed. Try again." }),
    onSettled: () => setBusyId(null),
  });

  const pickRole = (row: StaffRow, role: StaffRole) => {
    if (role === row.role) return;
    if (role === "ADMIN" || row.role === "ADMIN") setPending({ row, role });
    else changeRole.mutate({ row, role });
  };
  const confirmation = pending && confirmationText(pending, pending.row.id === session?.user.id);

  if (!isAdmin) {
    return (
      <div className="p-4 md:p-6">
        <Alert variant="destructive">
          <AlertTitle>Access denied</AlertTitle>
          <AlertDescription>You must be an admin to view this page.</AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Staff Management"
        description="Invite people, choose what they can do, and turn access on or off."
      />

      <StoppedReminders askAfter={turnedOffAt} />

      <SectionCard title="Invite a staff member">
        <p className="mb-4 text-sm text-muted-foreground">An email invitation lets staff set their own password. New accounts start as {roleLabels.STAFF}; choose another role below afterward.</p>
        <form className="grid gap-4 md:grid-cols-3" onSubmit={(event) => { event.preventDefault(); inviteStaff.mutate(); }}>
          <div className="space-y-2"><Label htmlFor="invite-first">First name</Label><Input id="invite-first" required maxLength={100} value={invite.first_name} onChange={(event) => setInvite({ ...invite, first_name: event.target.value })} /></div>
          <div className="space-y-2"><Label htmlFor="invite-last">Last name</Label><Input id="invite-last" required maxLength={100} value={invite.last_name} onChange={(event) => setInvite({ ...invite, last_name: event.target.value })} /></div>
          <div className="space-y-2"><Label htmlFor="invite-email">Email</Label><Input id="invite-email" type="email" required maxLength={254} value={invite.email} onChange={(event) => setInvite({ ...invite, email: event.target.value })} /></div>
          <Button type="submit" disabled={inviteStaff.isPending}>{inviteStaff.isPending ? "Sending invitation…" : "Send invitation"}</Button>
          <div className="md:col-span-3">
            {inviteStaff.isError && <p role="alert" className="text-sm text-destructive">{inviteStaff.error.message}</p>}
            {inviteStaff.isSuccess && <p role="status" className="text-sm font-medium text-success">Invitation sent.</p>}
          </div>
        </form>
      </SectionCard>

      <SectionCard title="Staff accounts" contentClassName="p-0">
        {isLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : error ? (
            <div className="p-6 text-sm text-destructive">
              {(error as Error).message}
            </div>
          ) : (
            <ul className="divide-y">
              {(staff ?? []).map((row) => {
                const busy = busyId === row.id;
                return (
                  <li key={row.id} className="grid gap-3 p-4 md:grid-cols-[minmax(0,1fr)_13rem_5rem_9.5rem] md:items-center">
                    <div className="min-w-0">
                      <p className="break-words font-medium">{row.full_name || "—"}</p>
                      <p className="text-sm text-muted-foreground">{row.phone || "No phone number"}</p>
                    </div>
                    <Select value={row.role} disabled={busy} onValueChange={(v) => pickRole(row, v as StaffRole)}>
                      <SelectTrigger className="h-11 w-full" aria-label={`Role for ${staffName(row)}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {staffRoles.map((r) => (
                          <SelectItem key={r} value={r}>{roleLabels[r]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div>
                      <Badge variant={row.is_active ? "default" : "secondary"}>{row.is_active ? "Active" : "Off"}</Badge>
                    </div>
                    <Button
                      className="min-h-11"
                      variant={row.is_active ? "outline" : "default"}
                      disabled={busy}
                      aria-label={`Turn ${row.is_active ? "off" : "on"} access for ${staffName(row)}`}
                      onClick={() => (row.is_active ? setPending({ row, role: null }) : toggleActive.mutate(row))}
                    >
                      {busy && <Loader2 className="h-3 w-3 animate-spin" />}
                      {row.is_active ? "Turn off access" : "Turn on access"}
                    </Button>
                    {rowError?.id === row.id && (
                      <p role="alert" className="text-sm text-destructive md:col-span-4">{rowError.message}</p>
                    )}
                  </li>
                );
              })}
              {(staff ?? []).length === 0 && (
                <li className="py-8 text-center text-muted-foreground">No staff accounts found.</li>
              )}
            </ul>
          )}
      </SectionCard>

      {session && <PricePermissionList actor={session.user.id} />}

      <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open) setPending(null); }}>
        <AlertDialogContent className="w-[94vw] rounded-xl">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.detail}</AlertDialogDescription>
          </AlertDialogHeader>
          {pending?.role === null && session && <StaffDepartureChecklist actor={session.user.id} staffId={pending.row.id} />}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!pending) return;
                if (pending.role === null) toggleActive.mutate(pending.row);
                else changeRole.mutate({ row: pending.row, role: pending.role });
              }}
            >
              {confirmation?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
