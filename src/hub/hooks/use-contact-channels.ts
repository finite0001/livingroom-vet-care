import { contactChannels } from "@/hub/features/communications/contact-channels";
import { useClient } from "@/hub/hooks/use-client";
import { useClientConsent } from "@/hub/hooks/use-sms-consent";

/** The client and the channels staff may use to reach them. */
export function useContactChannels(clientId: string | undefined) {
  const client = useClient(clientId);
  const consent = useClientConsent(clientId);
  return {
    client: client.data,
    failed: client.isError,
    channels: contactChannels({
      phone: client.data?.primary_phone,
      email: client.data?.primary_email,
      consent: consent.data,
      loaded: client.isFetched && consent.isFetched,
    }),
  };
}
