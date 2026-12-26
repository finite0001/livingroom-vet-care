import { displayPhone } from "@/lib/phone";
import { draftKey } from "@/hub/features/communications/message-drafts";
import { noteMessages, savePrivateNote } from "@/hub/features/communications/private-note";
import type { SelectedConversationAttachment } from "@/hub/features/communications/attachment-selection";
import { uploadConversationAttachment } from "@/hub/features/communications/attachment-upload";
import { createAttachmentUploadTransport } from "@/hub/features/communications/attachment-upload-api";
import { AttachmentEmailReviewDialog } from "@/hub/components/conversations/AttachmentEmailReviewDialog";
import type { ConversationEmailReview } from "@/hub/features/communications/conversation-email-review";
import type { ConversationEmailApproval } from "@/hub/features/communications/conversation-email-queue";
import { readCapturedConversationFile } from "@/hub/features/communications/conversation-email-attachment";
import type { MessageIntent } from "@/hub/features/communications/queue-intent";
import { useMessageQueue } from "@/hub/hooks/use-message-queue";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { ArrowLeft, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MessageTimeline } from "@/hub/components/conversations/MessageTimeline";
import { ReplyComposer, type ReplyInsert } from "@/hub/components/conversations/ReplyComposer";
import { BrandAvatar } from "@/hub/components/conversations/BrandAvatar";
import {
  useConversationMessages,
  useConversation,
  useMarkRead,
} from "@/hub/hooks/use-conversations";
import { refreshMessages } from "@/hub/hooks/refresh-messages";
import { useClientConsent } from "@/hub/hooks/use-sms-consent";
import { contactChannels } from "@/hub/features/communications/contact-channels";
import { queuedToast } from "@/hub/features/communications/delivery-status";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { HeaderPhoneButton } from "@/hub/features/cloudtalk/PhoneButton";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { useAuth } from "@/hub/contexts/auth-context";
import { usePageTitle } from "@/hooks/use-page-title";

export default function ConversationDetailPage() {
  const { session } = useAuth();
  return <ConversationDetailContent key={session?.user.id} />;
}
function ConversationDetailContent() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { session } = useAuth();
  const queue = useMessageQueue(`conversation:${id}`);
  const messageQuery = useConversationMessages(id);
  const { data: messages, isLoading: msgsLoading } = messageQuery;
  const conversationQuery = useConversation(id);
  const { data: conversation, isLoading: convLoading } = conversationQuery;
  const queryClient = useQueryClient();
  const [replyInsert, setReplyInsert] = useState<ReplyInsert | null>(null);
  const { data: consent, isFetched: consentFetched } = useClientConsent(
    conversation?.client.id,
  );
  const channels = contactChannels({
    phone: conversation?.client.primary_phone,
    email: conversation?.client.primary_email,
    consent,
    loaded: consentFetched,
  });
  const readMutation = useMarkRead();
  const { mutate: markRead } = readMutation;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [isSending, setIsSending] = useState(false);
  const sendingRef = useRef(false);
  const [attachmentReview, setAttachmentReview] = useState<ConversationEmailReview | null>(null);
  const reviewPending = useRef<{
    resolve: (approval: ConversationEmailApproval) => void;
    reject: (error: Error) => void;
  } | null>(null);
  const currentActor = useRef(session?.user.id ?? null);
  currentActor.current = session?.user.id ?? null;
  const currentConversation = useRef(id);
  currentConversation.current = id;
  useEffect(() => {
    currentActor.current = session?.user.id ?? null;
    return () => { currentActor.current = null; };
  }, [session?.user.id]);
  useEffect(() => {
    setAttachmentReview(null);
    return () => {
      reviewPending.current?.reject(new Error("Review closed. The saved email is retained."));
      reviewPending.current = null;
    };
  }, [id]);
  const requestAttachmentReview = (review: ConversationEmailReview) => new Promise<ConversationEmailApproval>((resolve, reject) => {
    if (reviewPending.current) { reject(new Error("An attachment review is already open.")); return; }
    reviewPending.current = { resolve, reject };
    setAttachmentReview(review);
  });
  const closeAttachmentReview = () => {
    reviewPending.current?.reject(new Error("Review closed. The saved email is retained."));
    reviewPending.current = null;
    setAttachmentReview(null);
  };
  const inspectAttachment = async (uploadId: string) => {
    if (!attachmentReview || !session?.user.id) throw new Error("Reopen the saved review.");
    const blob = await readCapturedConversationFile(supabase, session.user.id, () => currentActor.current, attachmentReview, uploadId);
    if (currentConversation.current !== attachmentReview.payload.conversation_id) throw new Error("Conversation changed. Reopen the saved review.");
    const file = attachmentReview.files.find(file => file.uploadId === uploadId)!;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = file.name; document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  };


  const conversationFailed = !conversation && conversationQuery.isError;
  const conversationNotFound = !convLoading && !conversation && !conversationFailed;
  usePageTitle(
    conversation ? `Chat — ${conversation.client.full_name}` : "Chat",
  );

  const newestMessageId = messages?.[messages.length - 1]?.id;
  const lastReadAttempt = useRef<string>();
  const olderScroll = useRef<{ height: number; top: number } | null>(null);
  const nearBottom = useRef(true);
  useEffect(() => {
    lastReadAttempt.current = undefined;
    nearBottom.current = true;
    olderScroll.current = null;
  }, [id]);
  useEffect(() => {
    const recordRenderedBoundary = () => {
      if (
        document.visibilityState !== "visible" ||
        !id ||
        !newestMessageId ||
        conversation?.is_read !== false
      )
        return;
      const element = scrollRef.current;
      if (
        !element ||
        element.scrollHeight - element.scrollTop - element.clientHeight > 80
      )
        return;
      const boundary = `${id}:${newestMessageId}`;
      if (lastReadAttempt.current === boundary) return;
      lastReadAttempt.current = boundary;
      markRead({ conversationId: id, messageId: newestMessageId });
    };
    recordRenderedBoundary();
    document.addEventListener("visibilitychange", recordRenderedBoundary);
    const element = scrollRef.current;
    element?.addEventListener("scroll", recordRenderedBoundary);
    return () => {
      document.removeEventListener("visibilitychange", recordRenderedBoundary);
      element?.removeEventListener("scroll", recordRenderedBoundary);
    };
  }, [id, newestMessageId, conversation?.is_read, markRead]);
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (olderScroll.current) {
      element.scrollTop =
        olderScroll.current.top +
        element.scrollHeight -
        olderScroll.current.height;
      olderScroll.current = null;
    } else if (nearBottom.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages?.length, newestMessageId, convLoading, msgsLoading]);
  const loadOlder = async () => {
    const element = scrollRef.current;
    if (element)
      olderScroll.current = {
        height: element.scrollHeight,
        top: element.scrollTop,
      };
    const result = await messageQuery.fetchNextPage();
    if (result.isError) olderScroll.current = null;
    requestAnimationFrame(() => {
      olderScroll.current = null;
    });
  };

  const goBack = () => {
    if (window.history.length > 2) navigate(-1);
    else navigate("/hub/chats");
  };

  const handleSend = async (
    content: string,
    channel: "SMS" | "EMAIL" | "NOTE",
    subject?: string,
    restored?: MessageIntent,
    attachments: SelectedConversationAttachment[] = [],
  ): Promise<boolean> => {
    if (!id || !conversation || sendingRef.current || !session?.user.id)
      return false;
    sendingRef.current = true;
    setIsSending(true);
    try {
      if (restored && queue.recovery) {
        if (
          restored.conversation_id !== id ||
          restored.channel !== channel ||
          restored.body !== content ||
          restored.subject !== (subject ?? "")
        )
          throw new Error("Restore the exact saved draft before retrying.");
        const result = await queue.send(restored, restored.attachment_ids.length ? requestAttachmentReview : undefined);
        toast.success(queuedToast(result.state, restored.channel));
        return true;
      }
      if (channel === "NOTE") {
        const outcome = await savePrivateNote(draftKey(session.user.id, id), content, {
          insert: async (noteId, text) => supabase.from("messages").insert({
            id: noteId,
            conversation_id: id,
            content: text,
            type: "NOTE",
            sender_type: "STAFF",
            sender_id: session.user.id,
            is_internal: true,
          }),
          read: async (noteId) => supabase.from("messages").select("content").eq("id", noteId).maybeSingle(),
        });
        if (outcome !== "refused") void refreshMessages(queryClient);
        if (outcome !== "saved") {
          toast.error(noteMessages[outcome]);
          return false;
        }
        toast.success("Private note saved. Not sent to the client.");
        return true;
      } else if (channel === "SMS") {
        const phone = channels.SMS.to;
        if (!phone || !channels.SMS.allowed) {
          toast.error(`Not sent. SMS unavailable: ${channels.SMS.reason ?? "still checking consent. Try again in a moment"}.`);
          return false;
        }
        const result = await queue.send({
          conversation_id: id,
          channel,
          to: phone,
          subject: "",
          body: content,
          attachment_ids: [],
        });
        toast.success(queuedToast(result.state, "SMS"));
        return true;
      } else if (channel === "EMAIL") {
        const email = channels.EMAIL.to;
        if (!email) {
          toast.error("Not sent. This client has no email address on file.");
          return false;
        }
        const uploadTransport = createAttachmentUploadTransport(supabase, session.user.id,
          () => currentConversation.current === id ? currentActor.current : null);
        const attachmentIds: string[] = [];
        for (const selected of attachments) {
          const verified = await uploadConversationAttachment({ id: selected.id, actorId: session.user.id,
            conversationId: id, file: selected.file }, uploadTransport);
          attachmentIds.push(verified.id);
        }
        const result = await queue.send({
          conversation_id: id,
          channel,
          to: email,
          subject: subject ?? "",
          body: content,
          attachment_ids: attachmentIds,
        }, attachmentIds.length ? requestAttachmentReview : undefined);
        toast.success(queuedToast(result.state, "EMAIL"));
        return true;
      }
      return false;
    } catch (err) {
      toast.error(
        channel === "NOTE"
          ? "The private note was not saved. Your draft has been kept."
          : err instanceof Error
            ? err.message
            : "Unable to confirm queue status. Keep the draft and retry unchanged.",
      );
      return false;
    } finally {
      sendingRef.current = false;
      setIsSending(false);
    }
  };

  if (conversationNotFound || conversationFailed) {
    return (
      <div className="flex min-h-0 flex-col h-full">
        <div className="flex items-center gap-3 border-b px-3 py-2.5 bg-card">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0"
            onClick={goBack}
            aria-label="Go back"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <p className="flex-1 text-sm font-semibold">Conversation</p>
          <HeaderPhoneButton />
        </div>
        {conversationFailed ? (
          <LoadErrorState
            label="This conversation"
            onRetry={() => void conversationQuery.refetch()}
          />
        ) : (
        <div className="flex items-center justify-center flex-1 gap-3 flex-col">
          <p className="text-sm text-muted-foreground">
            Conversation not found
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate("/hub/chats")}
          >
            Back to messages
          </Button>
        </div>
        )}
      </div>
    );
  }

  const clientName = conversation
    ? `${conversation.client.first_name} ${conversation.client.last_name}`
    : "";

  return (
    <div className="flex min-h-0 flex-col h-full">
      {/* Top bar */}
      <div className="flex items-center gap-3 border-b px-3 py-2.5 bg-card">
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0"
          onClick={goBack}
          aria-label="Go back"
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        {conversation ? (
          <>
            <BrandAvatar
              email={conversation.client.primary_email}
              name={clientName}
              className="h-8 w-8 text-xs shrink-0"
            />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold truncate">{clientName}</p>
              <p className="text-xs text-muted-foreground truncate">
                {displayPhone(conversation.client.primary_phone) ||
                  conversation.client.primary_email ||
                  "No contact"}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              onClick={() => navigate(`/hub/client/${conversation.client.id}`)}
              aria-label="View client profile"
            >
              <User className="h-4 w-4" />
            </Button>
          </>
        ) : (
          <div className="flex-1"><Skeleton className="h-8 w-48" /></div>
        )}
        <HeaderPhoneButton />
      </div>

      {/* Messages */}
      <div
        role="region"
        aria-label="Conversation messages"
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto bg-background"
        onScroll={() => {
          const element = scrollRef.current;
          if (element)
            nearBottom.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              80;
        }}
      >
        {messageQuery.hasNextPage && (
          <div className="p-2 text-center">
            <Button
              variant="outline"
              size="sm"
              disabled={messageQuery.isFetchingNextPage}
              onClick={() => void loadOlder()}
            >
              {messageQuery.isFetchingNextPage
                ? "Loading older messages…"
                : "Load older messages"}
            </Button>
          </div>
        )}
        {messageQuery.isError && (
          <p role="alert" className="p-3 text-sm text-destructive">
            Messages could not be loaded.{" "}
            <button
              className="underline"
              onClick={() => void messageQuery.refetch()}
            >
              Retry
            </button>
          </p>
        )}
        {readMutation.isError && id && newestMessageId && (
          <p role="alert" className="p-3 text-sm text-muted-foreground">
            Your read status could not be saved.{" "}
            <button
              className="underline"
              onClick={() =>
                markRead({ conversationId: id, messageId: newestMessageId })
              }
            >
              Retry read receipt
            </button>
          </p>
        )}
        {msgsLoading || convLoading ? (
          <div className="space-y-3 p-4">
            {[...Array(5)].map((_, i) => (
              <Skeleton
                key={i}
                className={`h-16 ${i % 2 ? "w-3/4 ml-auto" : "w-3/4"} rounded-lg`}
              />
            ))}
          </div>
        ) : messages && messages.length > 0 ? (
          <MessageTimeline
            messages={messages}
            onCopyToReply={(text, channel) => setReplyInsert({ text, channel })}
          />
        ) : (
          <div className="flex items-center justify-center h-full text-sm text-muted-foreground">
            No messages yet. Send the first one below.
          </div>
        )}
      </div>

      {attachmentReview && (
        <AttachmentEmailReviewDialog
          key={`${attachmentReview.requestId}:${attachmentReview.payloadHash}`}
          review={attachmentReview}
          open
          onClose={closeAttachmentReview}
          onInspect={inspectAttachment}
          onQueue={async (requestId, payloadHash) => {
            const pending = reviewPending.current;
            if (!pending) throw new Error("Review is no longer active. Recover the saved draft.");
            reviewPending.current = null;
            pending.resolve({ requestId, payloadHash });
            setAttachmentReview(null);
          }}
        />
      )}

      {/* Composer */}
      {conversation && (
        <ReplyComposer
          key={`${session?.user.id}:${id}`}
          queue={queue}
          conversationId={id!}
          channels={channels}
          onSend={handleSend}
          insert={replyInsert}
          clientFirstName={conversation.client.first_name}
          preferredChannel={
            conversation.client.preferred_channel === "EMAIL" ? "EMAIL" : "SMS"
          }
          disabled={isSending}
        />
      )}
    </div>
  );
}
