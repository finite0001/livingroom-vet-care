import { addConversationAttachments, type SelectedConversationAttachment } from "@/hub/features/communications/attachment-selection";
import { MessageRecoveryPanel } from "./MessageRecoveryPanel";
import type { MessageIntent } from "@/hub/features/communications/queue-intent";
import type { useMessageQueue } from "@/hub/hooks/use-message-queue";
import { useState, useRef, useEffect, useCallback } from "react";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Send, MessageSquare, StickyNote, Mail, Paperclip, X, Lock } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TemplateSelector } from "./TemplateSelector";
import { cn } from "@/lib/utils";
import { useMessageDraft } from "@/hub/hooks/use-message-draft";
import { clearSentDraft, dropEmptyDraft, hasDraftText, type DraftChannel } from "@/hub/features/communications/message-drafts";
import { defaultChannel, type ContactChannels } from "@/hub/features/communications/contact-channels";
import { appendToDraft, blanksMessage, fillTemplate } from "@/hub/features/communications/message-template";

/** Text to add to the reply. A new object is a new request. */
export interface ReplyInsert {
  text: string;
  channel: "SMS" | "EMAIL";
}

interface ReplyComposerProps {
  onSend: (
    content: string,
    channel: DraftChannel,
    subject?: string,
    restored?: MessageIntent,
    attachments?: SelectedConversationAttachment[],
  ) => Promise<boolean>;
  preferredChannel: "SMS" | "EMAIL";
  /** Text to copy into the reply, e.g. from a message that was not delivered. */
  insert?: ReplyInsert | null;
  /** Fills {{client_name}} in templates. */
  clientFirstName?: string | null;
  disabled?: boolean;
  queue: ReturnType<typeof useMessageQueue>;
  conversationId: string;
  channels: ContactChannels;
}

const SMS_SEGMENT_LENGTH = 160;

export function ReplyComposer({
  onSend,
  preferredChannel,
  insert,
  clientFirstName,
  disabled,
  queue,
  conversationId,
  channels,
}: ReplyComposerProps) {
  const { key: draftId, draft, update } = useMessageDraft(`conversation:${conversationId}`);
  const { content, subject, attachments } = draft;
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [restored, setRestored] = useState<MessageIntent | undefined>();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const busy = pending || disabled || queue.pending;
  const recoveryBlocksSend =
    !!queue.recovery &&
    (queue.recovery.status !== "prepared" ||
      !restored ||
      restored.body !== content);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Blocked only once the consent answer is in; the send handler needs a yes.
  const smsBlocked = !!channels.SMS.reason;
  // Until staff pick a channel or type, use the first one that reaches the client.
  // Consent loads after first paint, so this can still move off SMS while the box
  // is empty. Typing pins the channel: a half-typed client message is never
  // re-labelled, and a typed SMS to an opted-out client is blocked on send.
  const smsBlockedWhileEmpty = draft.channel === "SMS" && smsBlocked && !content;
  const channel: DraftChannel = draft.channel && !smsBlockedWhileEmpty
    ? draft.channel
    : defaultChannel(channels, preferredChannel);
  const isNote = channel === "NOTE";

  useEffect(() => () => dropEmptyDraft(draftId), [draftId]);

  const handledInsert = useRef<ReplyInsert | null>(null);
  useEffect(() => {
    if (!insert || handledInsert.current === insert || pendingRef.current) return;
    handledInsert.current = insert;
    // Keep the channel of anything already typed, so a private note cannot turn into an email.
    const target = content.trim() ? channel : insert.channel === "SMS" && smsBlocked ? channel : insert.channel;
    update({ channel: target, content: appendToDraft(content, insert.text) });
    setRestored(undefined);
    textareaRef.current?.focus();
  }, [insert, content, channel, smsBlocked, update]);

  const autoResize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, []);

  useEffect(() => {
    autoResize();
  }, [channel, content, autoResize]);

  const smsSegments =
    channel === "SMS" ? Math.ceil(content.length / SMS_SEGMENT_LENGTH) : 0;

  const emailMissingSubject = channel === "EMAIL" && !subject.trim();
  const blanks = isNote ? null : blanksMessage(channel === "EMAIL" ? subject : "", content);

  const handleSubmit = async () => {
    if (
      pendingRef.current ||
      disabled ||
      recoveryBlocksSend ||
      !content.trim() ||
      emailMissingSubject ||
      blanks
    )
      return;
    pendingRef.current = true;
    setPending(true);
    try {
      const completed = await onSend(
        content,
        channel,
        channel === "EMAIL" ? subject : undefined,
        restored,
        channel === "EMAIL" ? attachments : [],
      );
      if (completed) {
        clearSentDraft(draftId, { content, subject });
        setRestored(undefined);
      }
    } catch {
      // The parent reports delivery errors. Keep the draft if a callback rejects.
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <div className={cn("border-t p-3 space-y-2", isNote ? "border-warning bg-warning/15" : "bg-muted/30")}>
      <MessageRecoveryPanel
        queue={queue}
        hasDraft={hasDraftText(draft)}
        onRestore={(saved) => {
          if (saved.conversation_id !== conversationId)
            throw new Error(
              "This saved draft belongs to another conversation.",
            );
          update({ content: saved.body, subject: saved.subject, channel: saved.channel, attachments: [] });
          setRestored(saved);
          setAttachmentError(null);
        }}
        onAcknowledged={(saved) => {
          if (
            saved &&
            saved.body === content &&
            saved.subject === (channel === "EMAIL" ? subject : "") &&
            saved.channel === channel &&
            saved.to ===
              (restored && queue.recovery ? restored.to : channels[saved.channel].to)
          ) {
            clearSentDraft(draftId, { content, subject });
            setRestored(undefined);
          }
        }}
      />
      {restored && queue.recovery && (
        <p className="text-xs text-muted-foreground">
          Saved recipient: {restored.to}. Retry keeps this exact recipient.
        </p>
      )}
      {isNote && (
        <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
          Private note. Only staff will see this.
        </p>
      )}
      {!restored && !isNote && (
        <p className="text-xs text-muted-foreground break-all">
          Recipient: {channels[channel].to ?? "No current recipient"}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Tabs
          value={channel}
          onValueChange={(v) => {
            update({ channel: v as DraftChannel });
            setRestored(undefined);
          }}
        >
          <TabsList className="h-8">
            <TabsTrigger
              value="SMS"
              className="text-xs gap-1 h-6"
              disabled={smsBlocked || busy}
            >
              <MessageSquare className="h-3 w-3" /> SMS
            </TabsTrigger>
            <TabsTrigger
              value="EMAIL"
              disabled={busy}
              className="text-xs gap-1 h-6"
            >
              <Mail className="h-3 w-3" /> Email
            </TabsTrigger>
            <TabsTrigger
              value="NOTE"
              disabled={busy}
              className="text-xs gap-1 h-6"
            >
              <StickyNote className="h-3 w-3" /> Note
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      {channels.SMS.reason && (
        <p className="text-xs text-muted-foreground">SMS unavailable: {channels.SMS.reason}.</p>
      )}
      {channel === "EMAIL" && (
        <Input
          disabled={busy}
          value={subject}
          onChange={(e) => {
            update({ channel, subject: e.target.value });
            setRestored(undefined);
          }}
          placeholder="Subject"
          className="h-8 bg-background/60 text-[13px]"
        />
      )}
      {channel === "EMAIL" && (
        <div className="space-y-2">
          <input ref={fileInput} type="file" multiple accept="application/pdf,image/png,image/jpeg" className="sr-only" aria-label="Choose email attachments" disabled={busy || !!queue.recovery} onChange={event => {
            try {
              update({ channel, attachments: addConversationAttachments(attachments, Array.from(event.target.files ?? [])) });
              setAttachmentError(null);
            } catch (error) { setAttachmentError(error instanceof Error ? error.message : "Unable to select files."); }
            event.target.value = "";
          }} />
          <Button type="button" variant="ghost" size="sm" disabled={busy || !!queue.recovery || attachments.length >= 5} onClick={() => fileInput.current?.click()}>
            <Paperclip className="mr-1 h-4 w-4" aria-hidden="true" /> Attach files
          </Button>
          {attachments.length > 0 && <ul aria-label="Selected attachments" className="space-y-1">
            {attachments.map(item => <li key={item.id} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 break-words">{item.file.name}</span>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={`Remove ${item.file.name}`} disabled={busy || !!queue.recovery} onClick={() => update({ attachments: attachments.filter(file => file.id !== item.id) })}><X className="h-3 w-3" aria-hidden="true" /></Button>
            </li>)}
          </ul>}
          {restored?.attachment_ids.length ? <p className="text-xs text-muted-foreground">{restored.attachment_ids.length} saved attachment(s). Sending opens a review first.</p> : null}
          {attachmentError && <p role="alert" className="text-sm text-destructive">{attachmentError}</p>}
          {attachments.length > 0 && <p className="text-xs text-muted-foreground">You’ll review the email and files before queueing.</p>}
        </div>
      )}
      <div className="flex gap-2">
        <Textarea
          ref={textareaRef}
          disabled={busy}
          value={content}
          onChange={(e) => {
            update({ channel, content: e.target.value });
            setRestored(undefined);
            autoResize();
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            isNote
              ? "Private note. The client will not see this."
              : `Send ${channel}...`
          }
          className={cn("min-h-[44px] max-h-[120px] text-[14px] flex-1 resize-none overflow-y-auto", isNote ? "border-warning bg-background" : "bg-background/60")}
          rows={1}
        />
        <div className="flex flex-col gap-1 shrink-0">
          <Button
            onClick={handleSubmit}
            disabled={
              !content.trim() ||
              emailMissingSubject ||
              !!blanks ||
              busy ||
              recoveryBlocksSend
            }
            className="h-[44px] gap-1.5 px-3"
            aria-label={isNote ? undefined : pending ? "Sending message" : "Send message"}
            aria-busy={pending}
          >
            {isNote ? (
              <><Lock className="h-4 w-4" aria-hidden="true" />{pending ? "Saving…" : "Save note"}</>
            ) : (
              <><Send className="h-4 w-4" aria-hidden="true" />Send</>
            )}
          </Button>
          {!isNote && !busy && (
            <TemplateSelector
              onSelect={(text) => {
                if (pendingRef.current) return;
                update({ channel, content: appendToDraft(content, fillTemplate(text, { clientFirstName })) });
                setRestored(undefined);
              }}
            />
          )}
        </div>
      </div>
      {blanks ? (
        <p role="status" className="text-sm font-medium text-destructive">{blanks}</p>
      ) : emailMissingSubject && !!content.trim() && (
        <p role="status" className="text-sm text-muted-foreground">Add a subject before sending.</p>
      )}
      {channel === "SMS" && content.length > 0 && (
        <p
          className={cn(
            "text-xs text-right",
            content.length > SMS_SEGMENT_LENGTH
              ? "text-muted-foreground"
              : "text-muted-foreground",
          )}
        >
          {content.length}/{SMS_SEGMENT_LENGTH} chars
          {smsSegments > 1 && ` · ${smsSegments} segments`}
        </p>
      )}
    </div>
  );
}
