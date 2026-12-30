import { useIncomingAttachments } from "@/hub/hooks/use-incoming-attachments";
import { IncomingAttachments } from "./IncomingAttachments";
import { useMessageAttachments } from "@/hub/hooks/use-message-attachments";
import { MessageAttachments } from "./MessageAttachments";
import { SelfHarmAlert } from "@/hub/components/shared/SelfHarmAlert";
import { Button } from "@/components/ui/button";
import { deliveryAdvice, deliveryLabel, deliveryStatusUnavailable, stoppedBeforeSending } from "@/hub/features/communications/delivery-status";
import { useOutboxStatus } from "@/hub/hooks/use-outbox-status";
import React, { useMemo } from "react";
import { format, isToday, isYesterday } from "date-fns";
import { MessageSquare, Mail, PhoneIncoming, PhoneOutgoing, AudioWaveform, StickyNote, Info, AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";
import { cloudtalkCallIds, cloudtalkEntryLabel, cloudtalkRef } from "@/hub/features/cloudtalk/thread-entry";
import { useThreadCalls } from "@/hub/features/cloudtalk/use-cloudtalk-thread";
import { CloudTalkCallEntry } from "@/hub/features/cloudtalk/CloudTalkCallEntry";

interface Message {
  id: string;
  conversation_id: string;
  type: string;
  sender_type: string;
  content: string | null;
  audio_url: string | null;
  transcription: string | null;
  is_internal: boolean;
  ivr_path: string | null;
  created_at: string;
  triage_priority?: string | null;
  triage_confidence?: number | null;
  triage_reason?: string | null;
  provider?: string | null;
  provider_message_id?: string | null;
}

interface ConversationBoundary {
  conversationId: string;
  createdAt: string;
  status: string;
}

interface MessageTimelineProps {
  messages: Message[];
  conversationBoundaries?: ConversationBoundary[];
  /** Offered on a message that was not delivered. */
  onCopyToReply?: (text: string, channel: "SMS" | "EMAIL") => void;
}

interface NotDeliveredProps {
  channel: "SMS" | "EMAIL";
  reason: string;
  /** Set when the hub stopped it before sending, so nothing was tried. */
  stopped: string | null;
  onCopy?: () => void;
}

function NotDelivered({ channel, reason, stopped, onCopy }: NotDeliveredProps) {
  return (
    <div className="mt-2 space-y-2 text-sm">
      <p role="status" className="flex items-start gap-1.5 font-medium text-destructive">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        {stopped ?? `${deliveryLabel("failed")}. ${deliveryAdvice("failed", channel)}`}
      </p>
      {onCopy && <Button type="button" variant="outline" size="sm" onClick={onCopy}>Copy to new reply</Button>}
      {reason && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Details</summary>
          <p className="mt-1 break-words">{reason}</p>
        </details>
      )}
    </div>
  );
}

const channelConfig: Record<string, { icon: React.ElementType; iconColor: string }> = {
  SMS: { icon: MessageSquare, iconColor: "text-primary" },
  EMAIL: { icon: Mail, iconColor: "text-info" },
  CALL_INBOUND: { icon: PhoneIncoming, iconColor: "text-success" },
  CALL_OUTBOUND: { icon: PhoneOutgoing, iconColor: "text-success" },
  VOICEMAIL: { icon: AudioWaveform, iconColor: "text-warning" },
  NOTE: { icon: StickyNote, iconColor: "text-warning" },
  SYSTEM: { icon: Info, iconColor: "text-muted-foreground" },
};

function DateDivider({ date }: { date: Date }) {
  let label: string;
  if (isToday(date)) label = "Today";
  else if (isYesterday(date)) label = "Yesterday";
  else label = format(date, "MMM d, yyyy");
  return (
    <div className="flex items-center gap-3 my-3">
      <div className="flex-1 h-px bg-border" />
      <span className="text-[12px] font-medium text-muted-foreground">{label}</span>
      <div className="flex-1 h-px bg-border" />
    </div>
  );
}

function SessionDivider({ date }: { date: Date }) {
  return (
    <div className="flex items-center gap-3 my-4">
      <div className="flex-1 h-px bg-primary/40" />
      <span className="text-[12px] font-semibold text-primary bg-primary/10 rounded-full px-3 py-1">New conversation · {format(date, "MMM d, yyyy")}</span>
      <div className="flex-1 h-px bg-primary/40" />
    </div>
  );
}

export function MessageTimeline({ messages, conversationBoundaries, onCopyToReply }: MessageTimelineProps) {
  // CloudTalk Phone activity has no app outbox record; its status line is shown separately.
  const outgoingIds = messages.filter((message) => message.sender_type !== "CLIENT" && !message.is_internal && ["SMS", "EMAIL"].includes(message.type) && !cloudtalkRef(message.provider, message.provider_message_id)).map((message) => message.id);
  const threadCalls = useThreadCalls(useMemo(() => cloudtalkCallIds(messages), [messages]));
  const outbox = useOutboxStatus(outgoingIds);
  const attachments = useMessageAttachments(messages.filter(message => message.sender_type === "STAFF" && !message.is_internal && message.type === "EMAIL").map(message => message.id));
  const incoming = useIncomingAttachments(messages.filter(message => message.sender_type === "CLIENT" && !message.is_internal && message.type === "EMAIL").map(message => message.id));
  const dividerInfo = useMemo(() => {
    const boundaryConvIds = new Set<string>();
    const boundaryDateMap = new Map<string, string>();
    if (conversationBoundaries && conversationBoundaries.length > 1) {
      for (let i = 1; i < conversationBoundaries.length; i++) {
        boundaryConvIds.add(conversationBoundaries[i].conversationId);
        boundaryDateMap.set(conversationBoundaries[i].conversationId, conversationBoundaries[i].createdAt);
      }
    }
    const sessionDividerAt = new Map<number, string>();
    const dateDividerAt = new Map<number, Date>();
    const renderedSessions = new Set<string>();
    let lastDateStr: string | null = null;
    for (let idx = 0; idx < messages.length; idx++) {
      const msg = messages[idx];
      if (boundaryConvIds.has(msg.conversation_id) && !renderedSessions.has(msg.conversation_id)) {
        const isFirstMsgInConv = idx === 0 || messages[idx - 1].conversation_id !== msg.conversation_id;
        if (isFirstMsgInConv) { renderedSessions.add(msg.conversation_id); sessionDividerAt.set(idx, boundaryDateMap.get(msg.conversation_id) || msg.created_at); lastDateStr = null; }
      }
      const msgDateStr = format(new Date(msg.created_at), "yyyy-MM-dd");
      if (msgDateStr !== lastDateStr) { dateDividerAt.set(idx, new Date(msg.created_at)); lastDateStr = msgDateStr; }
    }
    return { sessionDividerAt, dateDividerAt };
  }, [messages, conversationBoundaries]);

  return (
    <div className="flex flex-col gap-2 p-4">
      {messages.map((msg, idx) => {
        const config = channelConfig[msg.type] || channelConfig.SYSTEM;
        const Icon = config.icon;
        const isClient = msg.sender_type === "CLIENT";
        const cloudtalk = cloudtalkRef(msg.provider, msg.provider_message_id);
        const delivery = outbox.data?.[msg.id];
        const tracked = !cloudtalk && !isClient && !msg.is_internal && ["SMS", "EMAIL"].includes(msg.type);
        // A spam complaint can follow a delivered email, so only a failed state means not delivered.
        const notDelivered = tracked && delivery?.state === "failed";
        const cloudtalkLabel = cloudtalkEntryLabel(cloudtalk, msg.sender_type);
        return (
          <React.Fragment key={msg.id}>
            {dividerInfo.sessionDividerAt.has(idx) && <SessionDivider date={new Date(dividerInfo.sessionDividerAt.get(idx)!)} />}
            {dividerInfo.dateDividerAt.has(idx) && <DateDivider date={dividerInfo.dateDividerAt.get(idx)!} />}
            <div className={cn("rounded-lg p-3 max-w-[85%]", msg.is_internal && "border border-dashed border-warning", notDelivered && "border border-destructive", isClient ? "self-start rounded-bl-sm border-l-[3px] border-l-primary bg-card" : cn("self-end rounded-br-sm border-r-[3px]", notDelivered ? "border-r-destructive bg-destructive/5" : msg.is_internal ? "border-r-warning bg-warning/15" : "border-r-primary bg-primary/10"))}>
              <div className="flex items-center gap-2 mb-1">
                <Icon className={cn("h-4 w-4", config.iconColor)} />
                <span className="text-[12px] font-medium text-muted-foreground">{msg.is_internal ? "Private note" : isClient ? "Client" : "Staff"} · {msg.type.replace("_", " ")}{cloudtalkLabel && ` · ${cloudtalkLabel}`}</span>
                <span className="ml-auto text-[12px] text-muted-foreground">{format(new Date(msg.created_at), "h:mm a")}</span>
              </div>
              {msg.type === "VOICEMAIL" && msg.audio_url ? (
                <div className="space-y-2">
                  <audio controls className="w-full h-8 max-w-[300px]" src={msg.audio_url} />
                  {msg.transcription && <p className="text-sm leading-relaxed bg-background/60 rounded-md p-2">{msg.transcription}</p>}
                </div>
              ) : msg.content && <p className="text-[14px] leading-relaxed whitespace-pre-wrap">{msg.content}</p>}
              {isClient && <SelfHarmAlert text={msg.type === "VOICEMAIL" ? msg.transcription : msg.content} />}
              {cloudtalk?.kind === "call" && <CloudTalkCallEntry call={threadCalls.data?.get(cloudtalk.id)} loading={threadCalls.isLoading} failed={threadCalls.isError} />}
              {cloudtalk?.kind === "message" && !isClient && <p className="mt-2 text-xs text-muted-foreground" role="status">Sent from CloudTalk Phone. CloudTalk reports carrier submission only, not handset delivery.</p>}
              {notDelivered ? (
                <NotDelivered
                  channel={msg.type as "SMS" | "EMAIL"}
                  stopped={stoppedBeforeSending(delivery.last_error)}
                  reason={[delivery.delivery_failure_kind, delivery.last_error].filter(Boolean).join(" · ")}
                  onCopy={onCopyToReply && msg.content ? () => onCopyToReply(msg.content!, msg.type as "SMS" | "EMAIL") : undefined}
                />
              ) : tracked && (
                <p className="mt-2 text-xs text-muted-foreground" role="status">
                  {delivery ? deliveryLabel(delivery.state) : outbox.isError ? deliveryStatusUnavailable : outbox.isLoading ? "Checking delivery status…" : "No tracked delivery receipt"}
                  {delivery && deliveryAdvice(delivery.state, msg.type as "SMS" | "EMAIL") && `. ${deliveryAdvice(delivery.state, msg.type as "SMS" | "EMAIL")}`}
                  {delivery?.delivery_failure_kind && ` · ${delivery.delivery_failure_kind}`}
                  {delivery?.last_error && ` · ${delivery.last_error}`}
                </p>
              )}
              {attachments.data?.[msg.id] && <MessageAttachments key={`${msg.id}:${attachments.data[msg.id].payloadHash}`} history={attachments.data[msg.id]} />}
              {msg.type === "EMAIL" && msg.sender_type === "STAFF" && !msg.is_internal && attachments.isError && <p className="mt-1 text-xs text-muted-foreground">Attachment history unavailable. Reload to retry.</p>}
              {incoming.data?.[msg.id] && <IncomingAttachments key={msg.id} files={incoming.data[msg.id]} />}
              {msg.type === "EMAIL" && isClient && !msg.is_internal && incoming.isError && <p className="mt-1 text-xs text-muted-foreground">Incoming files unavailable. <button type="button" className="underline" onClick={() => void incoming.refetch()}>Retry</button></p>}
              {msg.triage_priority && (
                <div className={cn("mt-1.5 flex items-center gap-1 text-[10px] rounded px-1.5 py-0.5 w-fit", msg.triage_priority === "URGENT" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>
                  <span className="font-medium">AI: {msg.triage_priority}</span>
                  {msg.triage_reason && <span>— {msg.triage_reason}</span>}
                </div>
              )}
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}
