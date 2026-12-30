import { pageName } from "@/hub/components/layout/nav-items";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { NativeReturnPolicySettings } from "@/hub/features/prescriptions/NativeReturnPolicySettings";
import { PharmacyPortalSettings } from "@/hub/features/pharmacy/PharmacyPortalSettings";
import { PracticeReminderSettings } from "@/hub/features/billing/reminders/PracticeReminderSettings";
import { useUnsavedChanges } from "@/hub/features/clinical/use-unsaved-changes";
import { Link } from "react-router-dom";
import { useState, useEffect } from "react";
import { Pen, Clock, Syringe } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { canManageSetup } from "@/hub/lib/roles";
import { twoStepHelp } from "@/hub/features/account/two-step";
import { useAuth } from "@/hub/contexts/auth-context";
import { useSignature, useUpdateSignature } from "@/hub/hooks/use-signature";
import {
  useAppSettings,
  useUpdateAppSetting,
} from "@/hub/hooks/use-app-settings";
import {
  DEFAULT_DUE_SOON_DAYS,
  DUE_SOON_DEFAULT_REVIEW_NOTE,
  DUE_SOON_SETTING_KEY,
  dueSoonWindow,
  validateDueSoonDays,
} from "@/hub/features/vaccines/vaccine-status";

export default function SettingsPage() {
  const { session, hasRole } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const [returnPolicyDirty, setReturnPolicyDirty] = useState(false);
  const [reminderDirty, setReminderDirty] = useState(false);
  const [portalDirty, setPortalDirty] = useState(false);
  const guard = useUnsavedChanges(returnPolicyDirty || reminderDirty || portalDirty,
    "Practice settings have unsaved or unconfirmed changes. Keep editing to save or recover them before leaving.");

  return (
    <PageShell>
      {guard}
      <PageHeader path="/hub/settings" />
      <div className="max-w-2xl space-y-4">
        <SignatureSection />
        <p className="px-1 text-sm">
          <Link className="underline" to={twoStepHelp.path}>Two-step sign-in</Link>
        </p>
        {isAdmin && session && (
          <PharmacyPortalSettings key={session.user.id} actor={session.user.id} onDirtyChange={setPortalDirty} />
        )}
        {canManageSetup(hasRole) && (
          <NativeReturnPolicySettings onDirtyChange={setReturnPolicyDirty} />
        )}
        <PracticeReminderSettings onDirtyChange={setReminderDirty} />
        {isAdmin ? (
          <ClinicSettings />
        ) : (
          <p className="px-1 text-xs text-muted-foreground">
            Clinic-wide settings are managed by administrators.
          </p>
        )}
        <p className="px-1 text-sm"><Link className="font-medium text-primary underline underline-offset-4" to="/hub/clinic-settings">Clinic name, contact details and opening dates</Link></p>
      </div>
    </PageShell>
  );
}

function SignatureSection() {
  const { data: signature, isLoading } = useSignature();
  const update = useUpdateSignature();
  const [value, setValue] = useState("");
  useEffect(() => {
    if (signature !== undefined && signature !== null) setValue(signature);
  }, [signature]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Pen className="h-4 w-4 text-primary" /> Email signature
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Appended to your outgoing emails (used once email sending is enabled).
        </p>
        <Textarea
          aria-label="Email signature"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={"e.g.\nDr. Jane Smith, DVM\nThe Living Room Vet"}
          rows={4}
          className="text-sm"
          disabled={isLoading}
        />
        <Button
          size="sm"
          variant="outline"
          className="w-full"
          disabled={update.isPending}
          onClick={() =>
            update.mutate(value, {
              onSuccess: () => toast.success("Signature saved"),
              onError: () => toast.error("Failed to save signature"),
            })
          }
        >
          {update.isPending ? "Saving…" : "Save signature"}
        </Button>
      </CardContent>
    </Card>
  );
}

function ClinicSettings() {
  const { data: settings, isLoading } = useAppSettings();
  const update = useUpdateAppSetting();

  const [dueSoonDays, setDueSoonDays] = useState(String(DEFAULT_DUE_SOON_DAYS));
  useEffect(() => {
    if (!settings) return;
    setDueSoonDays(String(dueSoonWindow(settings[DUE_SOON_SETTING_KEY]).days));
  }, [settings]);

  const saveValue = (key: string, value: string, label: string) => {
    update.mutate(
      { key, value },
      {
        onSuccess: () => toast.success(`${label} saved`),
        onError: () => toast.error(`Failed to save ${label.toLowerCase()}`),
      },
    );
  };

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">
          Loading clinic settings…
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Clock className="h-4 w-4 text-primary" /> {pageName("/hub/tools/care-reminders")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Review vaccine and lab due plans, message wording and delivery
            policies in {pageName("/hub/tools/care-reminders")}. Provider delivery requires separate
            commissioning.
          </p>
          <Button asChild variant="outline">
            <Link to="/hub/tools/care-reminders">Open {pageName("/hub/tools/care-reminders")}</Link>
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Syringe className="h-4 w-4 text-primary" /> Vaccine status display
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Vaccines due within this many days show as “Due soon” on the
            patient summary. Display only — it does not change any due date or
            reminder.{" "}
            {dueSoonWindow(settings?.[DUE_SOON_SETTING_KEY]).configured
              ? "Practice value saved."
              : `Using the ${DEFAULT_DUE_SOON_DAYS}-day ${DUE_SOON_DEFAULT_REVIEW_NOTE.toLowerCase()}`}
          </p>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="vaccine-due-soon-days" className="text-sm text-muted-foreground">
              Due soon window
            </Label>
            <div className="flex items-center gap-1.5">
              <Input
                id="vaccine-due-soon-days"
                type="number"
                min={1}
                max={365}
                value={dueSoonDays}
                onChange={(e) => setDueSoonDays(e.target.value)}
                className="w-20 text-right"
              />
              <span className="text-xs text-muted-foreground">days</span>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="w-full"
            disabled={update.isPending}
            onClick={() => {
              try {
                saveValue(
                  DUE_SOON_SETTING_KEY,
                  validateDueSoonDays(dueSoonDays),
                  "Due soon window",
                );
              } catch (error) {
                toast.error(error instanceof Error ? error.message : "Invalid window");
              }
            }}
          >
            Save due soon window
          </Button>
        </CardContent>
      </Card>

      {/* NOTE: The automatic archive and purge switch was removed because nothing runs it.
          Stored retention values and functions are untouched. */}
      {/* NOTE: AI triage and after-hours toggles are intentionally omitted until
          their backend handlers are ported from vet-connect-hub — a persisted
          toggle with no consumer would mislead admins into thinking it does
          something. They return with those features. */}
    </>
  );
}
