import { displayPhone } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";
import { PageShell } from "@/hub/components/shared/PageShell";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { SectionCard } from "@/hub/components/shared/SectionCard";
import { functionErrorMessage } from "@/hub/lib/function-error";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";
import {
  administratorVeterinarian, isAdministrator, roleChoiceLabel, roleLabels, rolesInChoice, staffRoles,
  type StaffRole, type StaffRoleChoice,
} from "@/hub/lib/roles";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { PricePermissionList } from "@/hub/features/clinic-settings/PricePermissionList";
import { StaffDepartureChecklist } from "@/hub/features/clinic-settings/StaffDepartureChecklist";
import { StoppedReminders } from "@/hub/features/clinic-settings/StoppedReminders";
import { notInstalled, readStaffRoleMismatches } from "@/shared/clinic-settings-api";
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
  role: StaffRoleChoice | null;
  /** They are an administrator and a veterinarian now. */
  both: boolean;
}

const staffName = (row: StaffRow) => row.full_name || "This person";

function confirmationText({ row, role, both }: PendingChange, ownAccount: boolean) {
  const name = staffName(row);
  const own = ownAccount ? " This is your own account." : "";
  if (role === null)
    return {
      title: `Turn off ${name}'s access?`,
      detail: `They will be signed out and can't use the hub until you turn it back on.${own}`,
      action: "Turn off access",
    };
  if (role === administratorVeterinarian)
    return {
      title: `Make ${name} a veterinarian too?`,
      detail: `They stay an administrator. They will also be able to do what only a veterinarian can, such as sign prescriptions and certificates.${own}`,
      action: "Add veterinarian",
    };
  if (both) {
    const lost = {
      ADMIN: "They will no longer be a veterinarian, so they can't sign prescriptions or certificates. They stay an administrator.",
      DVM: "They will no longer be an administrator, so they lose clinic settings, staff accounts and reports. They stay a veterinarian.",
    };
    return {
      title: `Change ${name} to ${roleLabels[role]} only?`,
      detail: `${role === "ADMIN" || role === "DVM" ? lost[role] : "They will no longer be an administrator or a veterinarian, so they lose clinic settings, staff accounts and reports, and can't sign prescriptions or certificates."}${own}`,
      action: role === "ADMIN" ? "Remove veterinarian" : role === "DVM" ? "Remove administrator" : "Remove both roles",
    };
  }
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

interface RoleMismatchProps { row: StaffRow; saved: StaffRole[]; busy: boolean; onKeep: () => void }

/** The role on screen is not the access saved for them. An administrator chooses; nothing is guessed. */
function RoleMismatch({ row, saved, busy, onKeep }: RoleMismatchProps) {
  const shown = roleLabels[row.role];
  return (
    <div role="group" aria-label={`Check the role for ${staffName(row)}`} className="space-y-2 rounded-md border border-warning bg-warning/10 p-3 text-sm md:col-span-4">
      <p>
        {saved.length === 0
          ? `${staffName(row)} can't use the hub yet, because no role was saved for them.`
          : `This page shows ${shown}, but the access saved for ${staffName(row)} is ${saved.map((role) => roleLabels[role]).join(" and ")}.`}
        {" "}Choose the right role above, or keep {shown}.
      </p>
      <Button variant="outline" className="min-h-11" disabled={busy} onClick={onKeep}>
        {saved.length === 0 ? `Save as ${shown}` : `Keep only ${shown}`}
      </Button>
    </div>
  );
}

export default function AdminStaffPage() {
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

  const mismatches = useQuery({
    // Under "admin-staff", so the shared staff refresh reaches it.
    queryKey: ["admin-staff", "role-mismatches", session?.user.id],
    enabled: isAdmin && !!session,
    queryFn: () => readStaffRoleMismatches(session!.user.id),
    retry: (failures, failure) => !notInstalled(failure) && failures < 1,
  });

  const pairs = useQuery({
    queryKey: ["admin-staff", "veterinarian-administrators"],
    enabled: isAdmin,
    queryFn: async (): Promise<string[]> => {
      const { data, error } = await supabase.from("user_roles").select("user_id, role").in("role", rolesInChoice(administratorVeterinarian));
      if (error) throw error;
      const holds = (role: StaffRole) => new Set(data.filter((item) => item.role === role).map((item) => item.user_id));
      const veterinarians = holds("DVM");
      return [...holds("ADMIN")].filter((id) => veterinarians.has(id));
    },
  });

  // Without both lists the page can't say what somebody would lose, so nothing can be chosen.
  const unreadRoles = [pairs, mismatches].filter((query) => query.isError && !notInstalled(query.error));
  const rolesReady = pairs.isSuccess && !mismatches.isPending && unreadRoles.length === 0;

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
    mutationFn: async ({ row, role, both }: { row: StaffRow; role: StaffRoleChoice; both: boolean }) => {
      setBusyId(row.id);
      setRowError(null);
      const { error } = both || role === administratorVeterinarian
        ? await supabase.rpc("admin_set_staff_roles", { _target_user: row.id, _roles: rolesInChoice(role) })
        : await supabase.rpc("admin_update_staff_role", { _target_user: row.id, _new_role: role });
      if (error) throw error;
    },
    onSuccess: (_d, { row, role }) => {
      toast.success(`${staffName(row)} is now ${roleChoiceLabel(role)}`);
      afterChange(row);
    },
    onError: (e: Error, { row }) => setRowError({ id: row.id, message: e.message || "The role was not changed. Try again." }),
    onSettled: () => setBusyId(null),
  });

  const pickRole = (row: StaffRow, role: StaffRoleChoice, both: boolean) => {
    const saved = mismatches.data?.find((item) => item.id === row.id)?.saved_roles;
    // Choosing the role already shown still matters when a different one is saved.
    if (role === row.role && !saved && !both) return;
    if (both || rolesInChoice(role).includes("ADMIN") || row.role === "ADMIN" || saved?.includes("ADMIN")) setPending({ row, role, both });
    else changeRole.mutate({ row, role, both });
  };
  const confirmation = pending && confirmationText(pending, pending.row.id === session?.user.id);

  if (!isAdmin) {
    return (
      <PageShell>
        <PageHeader path="/hub/admin/staff" />
        <Alert variant="destructive">
          <AlertTitle>Access denied</AlertTitle>
          <AlertDescription>You must be an admin to view this page.</AlertDescription>
        </Alert>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        path="/hub/admin/staff"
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

      <SectionCard title="People with accounts" contentClassName="p-0">
        {unreadRoles.length > 0 && (
          <div role="alert" className="flex flex-wrap items-center gap-3 border-b p-4 text-sm text-destructive">
            Roles can't be changed right now, because the saved roles could not be loaded.
            <Button variant="outline" className="min-h-11" onClick={() => unreadRoles.forEach((query) => void query.refetch())}>Try again</Button>
          </div>
        )}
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
                const mismatch = mismatches.data?.find((item) => item.id === row.id);
                // The database decides what counts as a mismatch, so a longer list of roles never shows as the pair.
                const both = !mismatch && !!pairs.data?.includes(row.id);
                const lockedOut = row.is_active && mismatch?.saved_roles.length === 0;
                return (
                  <li key={row.id} className="grid gap-3 p-4 md:grid-cols-[minmax(0,1fr)_13rem_5rem_9.5rem] md:items-center">
                    <div className="min-w-0">
                      <p className="break-words font-medium">{row.full_name || "—"}</p>
                      <p className="text-sm text-muted-foreground">{displayPhone(row.phone) || "No phone number"}</p>
                    </div>
                    <Select value={both ? administratorVeterinarian : row.role} disabled={busy || !rolesReady} onValueChange={(v) => pickRole(row, v as StaffRoleChoice, both)}>
                      <SelectTrigger className="h-auto min-h-11 w-full text-left [&>span]:line-clamp-none" aria-label={`Role for ${staffName(row)}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[...staffRoles, ...(both || (row.role === "ADMIN" && !mismatch) ? [administratorVeterinarian] as const : [])].map((r) => (
                          <SelectItem key={r} value={r}>{roleChoiceLabel(r)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div>
                      <span className={cn("status-chip", lockedOut ? "tone-warning" : row.is_active ? "tone-success" : "tone-neutral")}>{lockedOut ? "No role" : row.is_active ? "Active" : "Off"}</span>
                    </div>
                    <Button
                      className="min-h-11"
                      variant={row.is_active ? "outline" : "default"}
                      disabled={busy}
                      aria-label={`Turn ${row.is_active ? "off" : "on"} access for ${staffName(row)}`}
                      onClick={() => (row.is_active ? setPending({ row, role: null, both }) : toggleActive.mutate(row))}
                    >
                      {busy && <Loader2 className="h-3 w-3 animate-spin" />}
                      {row.is_active ? "Turn off access" : "Turn on access"}
                    </Button>
                    {mismatch && (
                      <RoleMismatch row={row} saved={mismatch.saved_roles} busy={busy} onKeep={() => pickRole(row, row.role, false)} />
                    )}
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
                else changeRole.mutate({ row: pending.row, role: pending.role, both: pending.both });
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
