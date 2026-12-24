import { PageTitle } from "@/hub/components/shared/PageTitle";
import { NativeReturnPolicySettings } from "@/hub/features/prescriptions/NativeReturnPolicySettings";
import { PharmacyPortalSettings } from "@/hub/features/pharmacy/PharmacyPortalSettings";
import { PracticeReminderSettings } from "@/hub/features/billing/reminders/PracticeReminderSettings";
import { useUnsavedChanges } from "@/hub/features/clinical/use-unsaved-changes";
import { Link } from "react-router-dom";
import { useState, useEffect } from "react";
import { Pen, Database, Clock, Syringe } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { useAuth } from "@/hub/contexts/auth-context";
import { usePageTitle } from "@/hooks/use-page-title";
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
  usePageTitle("Settings");
  const { session, hasRole } = useAuth();
  const isAdmin = hasRole("ADMIN");
  const [returnPolicyDirty, setReturnPolicyDirty] = useState(false);
  const [reminderDirty, setReminderDirty] = useState(false);
  const [portalDirty, setPortalDirty] = useState(false);
  const guard = useUnsavedChanges(returnPolicyDirty || reminderDirty || portalDirty,
    "Practice settings have unsaved or unconfirmed changes. Keep editing to save or recover them before leaving.");

  return (
    <div className="flex flex-col">
      {guard}
      <header className="sticky top-0 z-40 flex h-14 items-center border-b bg-card px-4">
        <PageTitle>Settings</PageTitle>
      </header>
      <div className="mx-auto w-full max-w-2xl space-y-4 p-4">
        <SignatureSection />
        {isAdmin && session && (
          <PharmacyPortalSettings key={session.user.id} actor={session.user.id} onDirtyChange={setPortalDirty} />
        )}
        <NativeReturnPolicySettings onDirtyChange={setReturnPolicyDirty} />
        <PracticeReminderSettings onDirtyChange={setReminderDirty} />
        {isAdmin ? (
          <ClinicSettings />
        ) : (
          <p className="px-1 text-xs text-muted-foreground">
            Clinic-wide settings are managed by administrators.
          </p>
        )}
      </div>
    </div>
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
          placeholder={"e.g.\nDr. Jane Smith, DVM\nLiving Room Vet Care"}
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

  // Local mirror of the editable numeric fields (booleans toggle immediately).
  const [archiveDays, setArchiveDays] = useState("365");
  const [purgeDays, setPurgeDays] = useState("730");
  const [dueSoonDays, setDueSoonDays] = useState(String(DEFAULT_DUE_SOON_DAYS));
  useEffect(() => {
    if (!settings) return;
    setDueSoonDays(String(dueSoonWindow(settings[DUE_SOON_SETTING_KEY]).days));
    if (settings.retention_archive_days)
      setArchiveDays(settings.retention_archive_days);
    if (settings.retention_purge_days)
      setPurgeDays(settings.retention_purge_days);
  }, [settings]);

  const isOn = (key: string) => settings?.[key] === "true";

  const toggle = (key: string, label: string) => (next: boolean) => {
    update.mutate(
      { key, value: String(next) },
      {
        onSuccess: () =>
          toast.success(`${label} ${next ? "enabled" : "disabled"}`),
        onError: () => toast.error(`Failed to update ${label.toLowerCase()}`),
      },
    );
  };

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
      {/* Data retention */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Database className="h-4 w-4 text-primary" /> Data retention
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium">Auto archive &amp; purge</p>
              <p className="text-xs text-muted-foreground">
                Archive inactive conversations, then purge old archived ones.
              </p>
            </div>
            <Switch
              checked={isOn("retention_enabled")}
              onCheckedChange={toggle("retention_enabled", "Data retention")}
              aria-label="Enable data retention"
            />
          </div>
          {isOn("retention_enabled") && (
            <div className="space-y-3 border-t pt-3">
              <div className="flex items-center justify-between gap-3">
                <Label className="text-sm text-muted-foreground">
                  Archive after
                </Label>
                <div className="flex items-center gap-1.5">
                  <Input
                    type="number"
                    min={30}
                    value={archiveDays}
                    onChange={(e) => setArchiveDays(e.target.value)}
                    className="h-8 w-20 text-right text-sm"
                  />
                  <span className="text-xs text-muted-foreground">days</span>
                </div>
              </div>
              <div className="flex items-center justify-between gap-3">
                <Label className="text-sm text-muted-foreground">
                  Purge after
                </Label>
                <div className="flex items-center gap-1.5">
                  <Input
                    type="number"
                    min={30}
                    value={purgeDays}
                    onChange={(e) => setPurgeDays(e.target.value)}
                    className="h-8 w-20 text-right text-sm"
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
                  saveValue(
                    "retention_archive_days",
                    archiveDays,
                    "Archive period",
                  );
                  saveValue("retention_purge_days", purgeDays, "Purge period");
                }}
              >
                Save retention periods
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Clock className="h-4 w-4 text-primary" /> Care reminders
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Review vaccine and lab due plans, message wording and delivery
            policies in Care reminders. Provider delivery requires separate
            commissioning.
          </p>
          <Button asChild variant="outline">
            <Link to="/hub/tools/care-reminders">Open Care reminders</Link>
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
                className="h-8 w-20 text-right text-sm"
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

      {/* NOTE: AI triage and after-hours toggles are intentionally omitted until
          their backend handlers are ported from vet-connect-hub — a persisted
          toggle with no consumer would mislead admins into thinking it does
          something. They return with those features. */}
    </>
  );
}
