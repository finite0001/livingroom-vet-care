import { MessageRecoveryPanel } from "@/hub/components/conversations/MessageRecoveryPanel";
import { useAuth } from "@/hub/contexts/auth-context";
import type { MessageIntent } from "@/hub/features/communications/queue-intent";
import { useMessageQueue } from "@/hub/hooks/use-message-queue";
import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { useContactChannels } from "@/hub/hooks/use-contact-channels";
import { ChannelPicker } from "@/hub/components/conversations/ChannelPicker";
import { defaultChannel } from "@/hub/features/communications/contact-channels";
import { queuedToast } from "@/hub/features/communications/delivery-status";
import { blanksMessage } from "@/hub/features/communications/message-template";

interface SendToClientDialogProps {
  clientId: string;
  defaultSubject?: string;
  defaultBody?: string;
  /** Uncontrolled usage: render this element as the dialog trigger. */
  trigger?: React.ReactNode;
  /** Controlled usage: manage open state from the parent. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Find the client's most recent ACTIVE conversation or create one, so the
 * message lands in the inbox thread. Mirrors NewMessageSheet's find-or-create.
 */
async function findOrCreateActiveConversation(
  clientId: string,
): Promise<string> {
  const { data, error } = await supabase.rpc("ensure_active_conversation", {
    p_client_id: clientId,
  });
  if (error) throw error;
  return data.id;
}

export function SendToClientDialog(props: SendToClientDialogProps) {
  const { session } = useAuth();
  return (
    <SendToClientContent
      key={`${session?.user.id}:${props.clientId}`}
      {...props}
    />
  );
}
function SendToClientContent({
  clientId,
  defaultSubject = "",
  defaultBody = "",
  trigger,
  open,
  onOpenChange,
}: SendToClientDialogProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;

  const queue = useMessageQueue(`client-dialog:${clientId}`, isOpen);
  const { client, channels } = useContactChannels(clientId);

  const [channel, setChannel] = useState<"SMS" | "EMAIL" | null>(null);
  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState(defaultBody);
  const [restored, setRestored] = useState<MessageIntent>();
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  const recoveryBlocksSend =
    !!queue.recovery && (queue.recovery.status !== "prepared" || !restored);
  const busy = sending || queue.pending;
  const blanks = blanksMessage(channel === "EMAIL" ? subject : "", body);

  const previouslyOpen = useRef(false);
  // Defaults populate only on opening, never when a parent rerenders mid-draft.
  useEffect(() => {
    const opening = isOpen && !previouslyOpen.current;
    previouslyOpen.current = isOpen;
    if (!opening || sendingRef.current) return;
    setSubject(defaultSubject);
    setBody(defaultBody);
    setChannel(null);
    setRestored(undefined);
  }, [isOpen, defaultSubject, defaultBody]);

  // Pick a default channel once we know what's actually allowed.
  useEffect(() => {
    if (!isOpen || channel !== null || !channels.loaded) return;
    const first = defaultChannel(channels, "SMS");
    if (first !== "NOTE") setChannel(first);
  }, [isOpen, channel, channels]);

  const handleSend = async () => {
    if (!channel || !body.trim() || blanks || sendingRef.current || recoveryBlocksSend)
      return;
    if (!restored && !channels[channel].allowed) {
      toast.error("No permitted recipient is available for this channel");
      return;
    }
    if (channel === "EMAIL" && !subject.trim()) {
      toast.error("Please enter a subject");
      return;
    }
    sendingRef.current = true;
    setSending(true);
    try {
      const conversationId =
        restored && queue.recovery
          ? restored.conversation_id
          : await findOrCreateActiveConversation(clientId);
      const to =
        restored && queue.recovery
          ? restored.to
          : channels[channel].to;
      if (!to) throw new Error("Client has no recipient for this channel");
      const result = await queue.send({
        conversation_id: conversationId,
        channel,
        to,
        subject: channel === "EMAIL" ? subject : "",
        body,
        attachment_ids: [],
      });
      toast.success(queuedToast(result.state, channel));
      setOpen(false);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : "Queue confirmation unavailable; retry the unchanged draft.",
      );
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!sendingRef.current && !queue.pending) setOpen(nextOpen);
      }}
    >
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send to client</DialogTitle>
          <DialogDescription>
            {client
              ? `Message ${client.full_name} — it will appear in their inbox thread.`
              : "Message this client via SMS or email."}
          </DialogDescription>
        </DialogHeader>

        <MessageRecoveryPanel
          queue={queue}
          hasDraft={!!body || !!subject}
          onRestore={async (saved) => {
            const { data, error } = await supabase
              .from("conversations")
              .select("client_id")
              .eq("id", saved.conversation_id)
              .single();
            if (error) throw error;
            if (data.client_id !== clientId)
              throw new Error("Saved draft belongs to another household.");
            setChannel(saved.channel);
            setSubject(saved.subject);
            setBody(saved.body);
            setRestored(saved);
          }}
          onAcknowledged={(saved) => {
            if (
              saved &&
              saved.body === body &&
              saved.subject === (channel === "EMAIL" ? subject : "") &&
              saved.channel === channel &&
              saved.to ===
                (restored?.to ?? channels[saved.channel].to)
            ) {
              setBody("");
              setSubject("");
              setRestored(undefined);
            }
          }}
        />
        {restored && queue.recovery && (
          <p className="text-sm break-all">Saved recipient: {restored.to}</p>
        )}
        {!channels.loaded ? (
          <div className="space-y-3">
            <Skeleton className="h-9 w-full rounded-md" />
            <Skeleton className="h-24 w-full rounded-md" />
          </div>
        ) : (
          <div className="space-y-4">
            <ChannelPicker
              channels={channels}
              value={channel}
              disabled={busy}
              onChange={(next) => {
                setChannel(next);
                setRestored(undefined);
              }}
            />

            {channel === "EMAIL" && (
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Subject</Label>
                <Input
                  disabled={busy}
                  value={subject}
                  onChange={(e) => {
                    setSubject(e.target.value);
                    setRestored(undefined);
                  }}
                  placeholder="Subject"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Message</Label>
              <Textarea
                disabled={busy}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  setRestored(undefined);
                }}
                rows={6}
                placeholder="Type message…"
              />
            </div>

            {blanks && <p role="status" className="text-sm font-medium text-destructive">{blanks}</p>}
            <Button
              className="w-full"
              onClick={handleSend}
              disabled={
                !channel ||
                !body.trim() ||
                !!blanks ||
                busy ||
                recoveryBlocksSend ||
                (channel === "EMAIL" && !subject.trim())
              }
            >
              {sending
                ? "Queueing…"
                : channel === "EMAIL"
                  ? "Send email"
                  : "Send text"}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
