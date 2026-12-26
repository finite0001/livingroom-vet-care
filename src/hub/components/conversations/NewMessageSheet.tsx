import { displayPhone } from "@/lib/phone";
import { useMessageQueue } from "@/hub/hooks/use-message-queue";
import { useAuth } from "@/hub/contexts/auth-context";
import { useEffect, useRef, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { MessageRecoveryPanel } from "./MessageRecoveryPanel";
import type { MessageIntent } from "@/hub/features/communications/queue-intent";
import { ChannelPicker } from "./ChannelPicker";
import { useContactChannels } from "@/hub/hooks/use-contact-channels";
import { useMessageDraft } from "@/hub/hooks/use-message-draft";
import { clearDraft, hasDraftText } from "@/hub/features/communications/message-drafts";
import { defaultChannel } from "@/hub/features/communications/contact-channels";
import { queuedToast } from "@/hub/features/communications/delivery-status";
import { blanksMessage } from "@/hub/features/communications/message-template";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface NewMessageSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}
export function NewMessageSheet(props: NewMessageSheetProps) {
  const { session } = useAuth();
  return <NewMessageContent key={session?.user.id} {...props} />;
}
function NewMessageContent({ open, onOpenChange }: NewMessageSheetProps) {
  const { session } = useAuth();
  const { key: draftId, draft, update } = useMessageDraft("new-message");
  const { content: body, subject, household } = draft;
  const selected = household?.id ?? null;
  const [search, setSearch] = useState(household?.name ?? "");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [restored, setRestored] = useState<MessageIntent>();
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const queue = useMessageQueue("new-message", open);
  const { client, channels, failed: contactFailed } = useContactChannels(open && selected ? selected : undefined);
  const lookup = useQuery({
    queryKey: ["message-households", session?.user.id, search],
    enabled: open && search.trim().length >= 2 && !selected,
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase
        .rpc("search_clients", { p_search: search.trim(), p_limit: 8 })
        .abortSignal(signal);
      if (error) throw error;
      return data;
    },
  });
  const busy = sending || queue.pending;
  const blocked =
    !!queue.recovery && (queue.recovery.status !== "prepared" || !restored);
  // Once contact details and consent are known, start on a channel that works.
  const firstChannel = selected && channels.loaded
    ? defaultChannel(channels, client?.preferred_channel === "EMAIL" ? "EMAIL" : "SMS")
    : "NOTE";
  useEffect(() => {
    if (open && !draft.channel && firstChannel !== "NOTE") update({ channel: firstChannel });
  }, [open, draft.channel, firstChannel, update]);
  const channel = draft.channel === "NOTE" ? null : draft.channel;
  const recipient = (restored ? restored.to : channel && channels[channel].to) ?? "";
  const blanks = blanksMessage(channel === "EMAIL" ? subject : "", body);
  // The server keeps an unconfirmed message, so closing loses nothing then.
  const savedOnServer = queue.recovery?.payload?.body === body && queue.recovery.payload.subject === (channel === "EMAIL" ? subject : "");
  const reset = () => {
    clearDraft(draftId);
    setSearch("");
    setRestored(undefined);
  };
  const close = () => {
    setConfirmDiscard(false);
    onOpenChange(false);
    reset();
  };
  const restore = async (saved: MessageIntent) => {
    const { data: thread, error } = await supabase
      .from("conversations")
      .select("client_id")
      .eq("id", saved.conversation_id)
      .single();
    if (error) throw error;
    const { data: household, error: householdError } = await supabase
      .from("clients")
      .select("id,full_name")
      .eq("id", thread.client_id)
      .single();
    if (householdError) throw householdError;
    setSearch(household.full_name);
    update({
      household: { id: household.id, name: household.full_name },
      channel: saved.channel,
      subject: saved.subject,
      content: saved.body,
    });
    setRestored(saved);
  };
  const send = async () => {
    if (
      sendingRef.current ||
      blocked ||
      !selected ||
      !channel ||
      !recipient ||
      !body.trim() ||
      blanks
    )
      return;
    if (!restored && !channels[channel].allowed) {
      toast.error("Not sent. This client cannot be reached this way.");
      return;
    }
    sendingRef.current = true;
    setSending(true);
    try {
      let payload: MessageIntent;
      if (restored && queue.recovery) payload = restored;
      else {
        const { data, error } = await supabase.rpc(
          "ensure_active_conversation",
          { p_client_id: selected },
        );
        if (error) throw error;
        payload = {
          conversation_id: data.id,
          channel,
          to: recipient,
          subject: channel === "EMAIL" ? subject : "",
          body,
          attachment_ids: [],
        };
      }
      const result = await queue.send(payload);
      toast.success(queuedToast(result.state, channel));
      close();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Queue confirmation unavailable. Recover the saved request.",
      );
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(v) => {
        if (busy) return;
        if (v) onOpenChange(true);
        else if (hasDraftText(draft) && !savedOnServer) setConfirmDiscard(true);
        else close();
      }}
    >
      <SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto">
        <SheetHeader>
          <SheetTitle>New message</SheetTitle>
          <SheetDescription>
            Choose a family, then how to reach them.
          </SheetDescription>
        </SheetHeader>
        <div className="mx-auto mt-4 max-w-xl space-y-4">
          <MessageRecoveryPanel
            queue={queue}
            hasDraft={!!body || !!subject}
            onRestore={restore}
            onAcknowledged={(saved) => {
              if (
                saved &&
                saved.body === body &&
                saved.subject === subject &&
                saved.channel === channel &&
                saved.to === recipient
              )
                reset();
            }}
          />
          <Label htmlFor="new-message-household">Household</Label>
          <Input
            id="new-message-household"
            disabled={busy}
            value={search}
            placeholder="Search existing client..."
            onChange={(e) => {
              setSearch(e.target.value);
              update({ household: null, channel: null });
              setRestored(undefined);
            }}
          />
          {!selected &&
            lookup.data?.map((h) => (
              <Button
                key={h.id}
                variant="outline"
                className="h-auto w-full justify-start whitespace-normal text-left"
                disabled={busy}
                onClick={() => {
                  setSearch(h.full_name);
                  update({ household: { id: h.id, name: h.full_name }, channel: null });
                  setRestored(undefined);
                }}
              >
                {h.full_name} · {displayPhone(h.primary_phone) ?? h.primary_email ?? "No contact details"}
              </Button>
            ))}
          {lookup.isError && (
            <p role="alert" className="text-sm text-destructive">
              Household search unavailable. Try again.
            </p>
          )}
          {selected && contactFailed ? (
            <p role="alert" className="text-sm text-destructive">Contact details could not be loaded. Choose the family again.</p>
          ) : selected && !channels.loaded ? (
            <p role="status" className="text-sm text-muted-foreground">Checking how to reach them…</p>
          ) : selected && (
            <ChannelPicker
              channels={channels}
              value={channel}
              disabled={busy}
              onChange={(next) => {
                update({ channel: next });
                setRestored(undefined);
              }}
            />
          )}
          {channel && (
            <div>
              <Label htmlFor="new-message-recipient">Recipient ({channel})</Label>
              <Input id="new-message-recipient" value={displayPhone(recipient)} readOnly />
            </div>
          )}
          {channel === "EMAIL" && (
            <div>
              <Label htmlFor="new-message-subject">Subject</Label>
              <Input
                id="new-message-subject"
                value={subject}
                disabled={busy}
                onChange={(e) => {
                  update({ subject: e.target.value });
                  setRestored(undefined);
                }}
              />
            </div>
          )}
          <Label htmlFor="new-message-body">Message</Label>
          <Textarea
            id="new-message-body"
            placeholder="Type message..."
            disabled={busy}
            value={body}
            rows={4}
            onChange={(e) => {
              update({ content: e.target.value });
              setRestored(undefined);
            }}
          />
          {blanks && <p role="status" className="text-sm font-medium text-destructive">{blanks}</p>}
          <Button
            className="w-full"
            disabled={
              busy ||
              blocked ||
              !selected ||
              !recipient ||
              !body.trim() ||
              !!blanks ||
              (channel === "EMAIL" && !subject.trim())
            }
            onClick={() => void send()}
          >
            {sending ? "Queueing…" : channel === "EMAIL" ? "Send email" : channel === "SMS" ? "Send text" : "Send"}
          </Button>
        </div>
        <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Discard this message?</AlertDialogTitle>
              <AlertDialogDescription>It has not been sent. What you typed will be lost.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep writing</AlertDialogCancel>
              <AlertDialogAction onClick={close}>Discard message</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}
