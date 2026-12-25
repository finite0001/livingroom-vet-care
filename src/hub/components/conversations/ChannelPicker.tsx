import { displayPhone } from "@/lib/phone";
import { Mail, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { ContactChannels } from "@/hub/features/communications/contact-channels";

interface ChannelPickerProps {
  channels: ContactChannels;
  value: "SMS" | "EMAIL" | null;
  disabled: boolean;
  onChange: (channel: "SMS" | "EMAIL") => void;
}

/** Text or Email, with the reason whenever one is not available. */
export function ChannelPicker({ channels, value, disabled, onChange }: ChannelPickerProps) {
  const { SMS: sms, EMAIL: email } = channels;
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">Channel</Label>
      <div className="flex gap-2">
        <Button type="button" size="sm" variant={value === "SMS" ? "default" : "outline"} aria-pressed={value === "SMS"}
          disabled={!sms.allowed || disabled} onClick={() => onChange("SMS")} className="flex-1 gap-1.5">
          <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" /> Text{sms.to ? ` ${displayPhone(sms.to)}` : ""}
        </Button>
        <Button type="button" size="sm" variant={value === "EMAIL" ? "default" : "outline"} aria-pressed={value === "EMAIL"}
          disabled={!email.allowed || disabled} onClick={() => onChange("EMAIL")} className="flex-1 gap-1.5">
          <Mail className="h-3.5 w-3.5" aria-hidden="true" /> Email
        </Button>
      </div>
      {sms.reason && <p className="text-xs text-muted-foreground">SMS unavailable: {sms.reason}.</p>}
      {email.reason && <p className="text-xs text-muted-foreground">Email unavailable: {email.reason}.</p>}
      {sms.reason && email.reason && (
        <p className="text-xs text-destructive">
          This client can't be messaged yet — add a phone number with SMS consent or an email address on their profile.
        </p>
      )}
    </div>
  );
}
