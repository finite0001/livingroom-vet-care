import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { careDb, selectClass, messageError } from "./model";
interface Policy {
  id: string;
  source_kind: string;
  channel: string;
  message_template_id: string;
  message_template_version: number;
  subject: string;
  enabled: boolean;
  review_note: string;
  version: number;
  approved_by: string;
  approved_at: string;
}
interface PolicyForm {
  id: string;
  existing: Policy | null;
  source: string;
  channel: string;
  templateId: string;
  subject: string;
  enabled: boolean;
  review: string;
  reviewedVersion: number | null;
}
interface ReminderDeliverySettingsProps {
  onDirtyChange: (dirty: boolean) => void;
}
const db = supabase;
const sources = [
  { value: "appointment", label: "Clinic appointments", mode: "clinic visit" },
  { value: "housecall", label: "House calls", mode: "house call" },
  { value: "teleconsult", label: "Teleconsults", mode: "teleconsult" },
  { value: "vaccine", label: "Vaccines" },
  { value: "lab", label: "Lab work" },
];
export function ReminderDeliverySettings({
  onDirtyChange,
}: ReminderDeliverySettingsProps) {
  const { session, hasRole } = useAuth();
  const admin = hasRole("ADMIN");
  const cache = useQueryClient();
  const [form, setForm] = useState<PolicyForm | null>(null);
  const [baseline, setBaseline] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const dirty = busy || (!!form && JSON.stringify(form) !== baseline);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  const policies = useQuery({
    queryKey: ["reminder-delivery-policies", session?.user.id],
    enabled: admin,
    queryFn: async () => {
      const { data, error } = await db
        .from("reminder_automation_policies")
        .select("*")
        .order("source_kind")
        .order("channel")
        .limit(13);
      if (error) throw error;
      if (!Array.isArray(data) || data.length > 12)
        throw new Error("Unexpected policy response");
      return data;
    },
  });
  const wording = useQuery({
    queryKey: ["care-message-templates"],
    enabled: admin,
    queryFn: async () => {
      const { data, error } = await careDb
        .from("care_message_templates")
        .select("*")
        .order("name");
      if (error) throw error;
      return data;
    },
  });
  function open(source: string, channel: string, row: Policy | null) {
    if (
      lock.current ||
      (dirty && !window.confirm("Discard unsaved delivery policy?"))
    )
      return;
    const next = {
      id: row?.id ?? crypto.randomUUID(),
      existing: row,
      source,
      channel,
      templateId: row?.message_template_id ?? "",
      subject: row?.subject ?? "",
      enabled: row?.enabled ?? false,
      review: "",
      reviewedVersion: null,
    };
    setForm(next);
    setBaseline(JSON.stringify(next));
    setError("");
    setNotice("");
  }
  const template = wording.data?.find((t) => t.id === form?.templateId);
  const source = sources.find((item) => item.value === form?.source);
  const location = source?.mode;
  const usedElsewhere = (id: string) => Boolean(location && policies.data?.some((policy) =>
    policy.enabled && policy.source_kind !== form?.source && policy.message_template_id === id
    && sources.some((item) => item.mode && item.value === policy.source_kind)));
  const locationReview = location && form?.enabled
    ? `I verified the wording for a ${location}.` : "";
  const stopping = !!form?.existing && !form.enabled;
  async function save() {
    if (!form || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (!session?.user.id || !admin)
        throw new Error("Active administrator required");
      if (!form.review.trim())
        throw new Error("Enter the reason for this policy review");
      if (stopping && form.existing) {
        const { error } = await db.rpc("disable_reminder_automation_policy", {
          p_id: form.id,
          p_expected_version: form.existing.version,
          p_review_note: form.review,
        });
        if (error) throw error;
      } else {
        if (
          !template?.active ||
          template.channel.toUpperCase() !== form.channel
        )
          throw new Error("Select current active wording for this channel");
        if (form.channel === "EMAIL" && !form.subject.trim())
          throw new Error("Enter an email subject");
        if (locationReview) {
          if (!template.body.includes("{{care_name}}"))
            throw new Error(`Include {{care_name}} to show the ${location} and scheduled time`);
          if (usedElsewhere(template.id))
            throw new Error("Choose separate wording for each visit location");
          if (form.reviewedVersion !== template.version)
            throw new Error(`Confirm this wording is appropriate for a ${location}`);
        }
        const reviewNote = [locationReview, form.review.trim()].filter(Boolean).join(" ");
        if (reviewNote.length > 2000) throw new Error("Shorten the review reason");
        const { error } = await db.rpc("save_reminder_automation_policy", {
          p_id: form.id,
          p_expected_version: form.existing?.version ?? null,
          p_source_kind: form.source,
          p_channel: form.channel,
          p_message_template_id: template.id,
          p_message_template_version: template.version,
          p_subject: form.channel === "EMAIL" ? form.subject : "",
          p_enabled: form.enabled,
          p_review_note: reviewNote,
        });
        if (error) throw error;
      }
      setForm(null);
      setBaseline("");
      setNotice(
        "Delivery policy saved. Provider delivery is configured separately.",
      );
      await cache.invalidateQueries({
        queryKey: ["reminder-delivery-policies"],
      });
    } catch (e) {
      setError(
        `${messageError(e)}. Your policy draft is retained. Retry unchanged after an unconfirmed response, or reload the saved policy before revising it.`,
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function reload() {
    if (
      !form ||
      lock.current ||
      !window.confirm("Replace this draft with the currently saved policy?")
    )
      return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await policies.refetch();
      if (result.error) throw result.error;
      const row =
        result.data?.find(
          (p) => p.source_kind === form.source && p.channel === form.channel,
        ) ?? null;
      const next = {
        ...form,
        id: row?.id ?? form.id,
        existing: row,
        templateId: row?.message_template_id ?? "",
        subject: row?.subject ?? "",
        enabled: row?.enabled ?? false,
        review: "",
        reviewedVersion: null,
      };
      setForm(next);
      setBaseline(JSON.stringify(next));
      setNotice(
        "Loaded the currently saved policy. Review it before making another change.",
      );
    } catch (e) {
      setError(messageError(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  if (!admin) return null;
  return (
    <section
      aria-label="Reminder delivery policies"
      className="space-y-4 rounded-md border p-4"
    >
      <h2 className="text-lg font-semibold">Reminder delivery policies</h2>
      <p className="text-sm text-muted-foreground">
        Existing appointment policies cover clinic visits only. House calls and
        teleconsults start off. Review each location and channel separately.
        Saving here sends no messages. Delivery requires a configured scheduler and provider.
      </p>
      {policies.isLoading && <LoadingState compact label="Loading delivery policies…" />}
      {(policies.isError || wording.isError) && (
        <LoadErrorState
          compact
          label="Delivery settings"
          onRetry={() => void Promise.all([policies.refetch(), wording.refetch()])}
        />
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <ul className="grid gap-3 md:grid-cols-2">
        {sources.flatMap((source) =>
          ["EMAIL", "SMS"].map((channel) => {
            const row = policies.data?.find(
              (p) => p.source_kind === source.value && p.channel === channel,
            );
            const current = wording.data?.find(
              (t) => t.id === row?.message_template_id,
            );
            return (
              <li
                key={`${source.value}-${channel}`}
                className="space-y-2 rounded-md border p-3"
              >
                <h3 className="font-medium">
                  {source.label} · {channel === "EMAIL" ? "Email" : "Text"}
                </h3>
                <p className="text-sm">
                  {policies.isLoading
                    ? "Loading policy…"
                    : policies.isError
                      ? "Policy status unavailable"
                      : row
                        ? `${row.enabled ? "Enabled policy" : "Off"} · revision ${row.version}`
                        : "Off · not configured"}
                </p>
                {row && (
                  <p className="text-sm text-muted-foreground">
                    {current?.name ?? "Wording unavailable"} · reviewed wording
                    revision {row.message_template_version}
                    {!current?.active || (source.mode && !current.body.includes("{{care_name}}")) ||
                    current.version !== row.message_template_version
                      ? " · needs a new wording review before delivery"
                      : ""}
                  </p>
                )}
                <Button
                  variant="outline"
                  disabled={busy || policies.isLoading || policies.isError}
                  onClick={() => open(source.value, channel, row ?? null)}
                >
                  Review {source.label.toLowerCase()} {channel.toLowerCase()}{" "}
                  policy
                </Button>
              </li>
            );
          }),
        )}
      </ul>
      {form && (
        <form
          className="space-y-4 rounded-md border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h3 className="font-semibold">
            Review {source?.label.toLowerCase()} {form.channel.toLowerCase()} delivery
          </h3>
          <fieldset disabled={busy} className="space-y-4">
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) =>
                  setForm({ ...form, enabled: e.target.checked, reviewedVersion: null })
                }
              />
              <span>Enable this reviewed delivery policy</span>
            </label>
            {stopping && (
              <p className="text-sm">
                Saving turns this policy off and keeps its previously reviewed
                wording. Messages already accepted by a provider cannot be
                recalled.
              </p>
            )}
            <div>
              <Label htmlFor="delivery-wording">Reviewed message wording</Label>
              <select
                id="delivery-wording"
                className={selectClass}
                value={form.templateId}
                disabled={stopping || wording.isLoading || wording.isError}
                onChange={(e) =>
                  setForm({ ...form, templateId: e.target.value, reviewedVersion: null })
                }
              >
                <option value="">Choose reviewed wording</option>
                {wording.data
                  ?.filter(
                    (t) =>
                      t.channel.toUpperCase() === form.channel &&
                      (t.active || t.id === form.templateId),
                  )
                  .map((t) => (
                    <option key={t.id} value={t.id} disabled={!t.active || usedElsewhere(t.id)}>
                      {t.name} · revision {t.version}
                      {!t.active ? " · retired" : usedElsewhere(t.id) ? " · used at another location" : ""}
                    </option>
                  ))}
              </select>
            </div>
            {template && (
              <div className="space-y-2 rounded-md border p-3">
                <p className="whitespace-pre-wrap text-sm">{template.body}</p>
                <p className="text-xs text-muted-foreground">
                  {form.source === "teleconsult"
                    ? "Use {{care_name}} for the teleconsult and scheduled Denver time. Leave out travel directions and private joining instructions."
                    : form.source === "housecall"
                    ? "Use {{care_name}} for the house call and scheduled Denver time. Leave out the home address and instructions to travel."
                    : form.source === "appointment"
                    ? "Use {{care_name}} for the clinic visit and scheduled Denver time. The wording offset is not applied again."
                    : `${template.days_before} days before the due date. Patient-specific due plans and consent are rechecked before delivery.`}
                </p>
              </div>
            )}
            {form.channel === "EMAIL" && (
              <div>
                <Label htmlFor="delivery-subject">Reminder email subject</Label>
                <Input
                  id="delivery-subject"
                  value={form.subject}
                  disabled={stopping}
                  maxLength={500}
                  required={!stopping}
                  onChange={(e) =>
                    setForm({ ...form, subject: e.target.value, reviewedVersion: null })
                  }
                />
              </div>
            )}
            {locationReview && template && (
              <label className="flex min-h-11 items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={form.reviewedVersion === template.version}
                  onChange={(event) => setForm({ ...form,
                    reviewedVersion: event.target.checked ? template.version : null })}
                />
                <span>{locationReview} I checked the visit location and removed any conflicting directions.</span>
              </label>
            )}
            <div>
              <Label htmlFor="delivery-review">Policy review reason</Label>
              <Textarea
                id="delivery-review"
                value={form.review}
                maxLength={locationReview ? 1999 - locationReview.length : 2000}
                required
                onChange={(e) => setForm({ ...form, review: e.target.value })}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit">Save reviewed delivery policy</Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void reload()}
              >
                Reload saved delivery policy
              </Button>
            </div>
          </fieldset>
        </form>
      )}
    </section>
  );
}
