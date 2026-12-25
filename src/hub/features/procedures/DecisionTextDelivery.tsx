import { displayPhone } from "@/lib/phone";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { supabase } from "@/integrations/supabase/client";
import { householdHref } from "../patient-360/model";
import { refreshMessages } from "@/hub/hooks/refresh-messages";
import { deliveryLabel } from "../communications/delivery-status";
import { smsBlockedReason } from "../communications/sms-consent-status";
import {
  mayQueueText, parseTextReview, textQueuedSchema,
  type DecisionTextReview, type DecisionTextTarget,
} from "./decision-text";

interface Props extends DecisionTextTarget {
  disabled?: boolean;
}

interface Intent {
  id: string;
  hash: string;
  previous: string | null;
  actor: string;
}

const db = supabase as unknown as SupabaseClient;
const deliveryTime = (when: string) => new Date(when).toLocaleString("en-US", {timeZone: "America/Denver"});

export function DecisionTextDelivery(props: Props) {
  const { session } = useAuth();
  const actorId = session?.user.id;
  const [open, setOpen] = useState(false);
  if (!actorId) return null;
  return <details className="rounded-md border bg-background p-3 text-sm" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer py-2 font-medium">Text a secure link</summary>
    {open && <TextReview key={[actorId, props.family, props.grantId, props.clientId, props.petId].join("/")} {...props} actorId={actorId} />}
  </details>;
}

function TextReview(props: Props & { actorId: string }) {
  const { actorId, clientId, petId, family, grantId, disabled } = props;
  const queryClient = useQueryClient();
  const target = { p_actor_id: actorId, p_family: family, p_grant_id: grantId, p_client_id: clientId, p_pet_id: petId };
  const intent = useRef<Intent | null>(null);
  const [attestation, setAttestation] = useState("");
  const queryKey = ["procedure-text", actorId, family, grantId, clientId, petId, props.recipientName];
  const query = useQuery({
    queryKey,
    retry: false,
    queryFn: async () => {
      const { data, error } = await db.rpc("review_procedure_text", target);
      if (error) throw error;
      return parseTextReview(data, actorId, props);
    },
    refetchInterval: ({state}) =>
      ["pending", "claimed", "accepted"].includes(state.data?.latest?.state ?? "") ? 30_000 : false,
  });
  const queue = useMutation({
    mutationFn: async (request: Intent) => {
      const { data, error } = await db.rpc("queue_procedure_text", {
        ...target, p_id: request.id, p_review_hash: request.hash, p_previous_id: request.previous, p_confirm_recipient: true,
      });
      if (error) throw error;
      if (textQueuedSchema.parse(data).id !== request.id) throw new Error("Unexpected receipt");
    },
    retry: false,
    onSettled: async () => {
      setAttestation("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: ["procedure-visit", actorId] }),
        refreshMessages(queryClient),
      ]);
    },
  });

  function send(review: DecisionTextReview) {
    const previous = review.latest?.id ?? null;
    if (disabled || queue.isPending || query.isFetching || query.isError || !mayQueueText(review) ||
        attestation !== review.review_hash + previous) return;
    // Retain the same id if the response is lost. The database also compares
    // the last receipt so another tab cannot independently queue a duplicate.
    if (!intent.current || intent.current.hash !== review.review_hash ||
        intent.current.previous !== previous || intent.current.actor !== actorId) {
      intent.current = {id: crypto.randomUUID(), hash: review.review_hash, previous, actor: actorId};
    }
    queue.mutate(intent.current);
  }

  if (query.isPending) return <p role="status">Checking SMS permission…</p>;
  if (query.isError) return <div className="space-y-2">
    <p role="alert">We couldn’t verify this link and its recipient. Reopen the request to check its current status.</p>
    <Button type="button" variant="outline" onClick={() => void query.refetch()}>Check again</Button>
  </div>;
  const review = query.data;
  const last = review.latest;
  const key = review.review_hash + (last?.id ?? null);
  const recovered = Boolean(last && last.id === intent.current?.id);
  const canQueue = mayQueueText(review);
  return <div className="space-y-3 pt-2">
    <p className="break-words"><strong>{review.recipient_label}</strong> · {displayPhone(review.phone) ?? "No primary phone"}</p>
    <blockquote className="rounded-md border-l-4 border-primary bg-muted p-3">
      {review.body_template.replace("{{" + family + "_link}}", "[private link]")}
    </blockquote>
    {family === "authorization" && <p>Give the verification code separately by phone or in person. Keep it out of messages.</p>}
    {last && <p role="status">{deliveryLabel(last.state)} · {displayPhone(last.recipient)} · {deliveryTime(last.updated_at)} MT</p>}
    {last?.state === "uncertain" && <p role="alert">Check the provider receipt in Messages before retrying. This text may have reached the recipient.</p>}
    {last?.state === "failed" && last.attempted && <p>Review the existing failed attempt in Messages before retrying.</p>}
    {review.block_reason && <p role="alert">
      Texting is blocked because {smsBlockedReason({can_message: false, phone_number: review.phone, block_reason: review.block_reason})}.{" "}
      <Link className="font-medium text-primary underline" to={householdHref(clientId, "communication", "consent")}>Review SMS consent</Link>
    </p>}
    {Date.parse(review.expires_at) <= Date.now() && <p role="alert">This link expired. Review the current request before issuing another.</p>}
    {queue.isError && !recovered && <p role="alert">Delivery could not be confirmed. Refresh the status before trying again.</p>}
    {canQueue && <label className="flex min-h-11 items-start gap-2">
      <input type="checkbox" className="mt-1" checked={attestation === key} disabled={disabled || queue.isPending}
        onChange={(event) => setAttestation(event.target.checked ? key : "")} />
      <span>I verified this number belongs to the named owner or authorized agent and they may receive this link.
        {last && " I reviewed the previous delivery and intend to send another text."}</span>
    </label>}
    <div className="flex flex-wrap items-center gap-2">
      {canQueue && <Button type="button" className="min-h-11" disabled={disabled || attestation !== key || queue.isPending || query.isFetching}
        onClick={() => send(review)}>{queue.isPending ? "Queueing…" : last ? "Queue another text" : "Queue secure text"}</Button>}
      <Button type="button" className="min-h-11" variant="outline" disabled={queue.isPending || query.isFetching}
        onClick={() => void query.refetch()}>Refresh status</Button>
      <Link className="inline-flex min-h-11 items-center text-primary underline" to={householdHref(clientId, "communication", "messages")}>Messages</Link>
    </div>
  </div>;
}
