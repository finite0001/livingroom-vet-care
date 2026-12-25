/** The only wording for how a refill request arrived. Status wording comes from recordStatusLabel. */
export const refillChannels = {
  phone: "Phone",
  email: "Email",
  text: "Text",
  in_person: "In person",
  other: "Other",
} as const;
export type RefillChannel = keyof typeof refillChannels;
/** Older records can hold a channel that is no longer offered. */
export function refillChannelLabel(channel: string): string {
  return refillChannels[channel as RefillChannel] ?? channel.replace(/_/g, " ");
}
