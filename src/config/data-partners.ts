/**
 * Every outside company that receives client or visitor information, in one place.
 * The Privacy Policy lists these, so update this file in the same change that turns a
 * company on or off. Move an entry between the lists by changing `status`.
 *
 * Supported in code but not in use, so not listed: Twilio (texts go through CloudTalk)
 * and Cloudflare Turnstile (the contact form runs without it).
 *
 * CloudTalk's own AI features are off. Before turning them on, or any AI tool here,
 * change the "AI Tools" section of src/pages/Privacy.tsx and release it first.
 */
export interface DataPartner {
  name: string;
  /** What it does for the practice, then what it receives. Plain words, no full stop. */
  purpose: string;
  status: "in-use" | "planned";
}

export const dataPartners: readonly DataPartner[] = [
  { name: "Supabase", purpose: "stores our database and uploaded files, and signs staff in", status: "in-use" },
  { name: "Vercel", purpose: "hosts this website, so it receives basic connection details such as your internet address", status: "in-use" },
  { name: "CloudTalk", purpose: "carries and records our phone calls and voicemails, and carries our text messages", status: "in-use" },
  { name: "Resend", purpose: "sends email from our practice software", status: "in-use" },
  { name: "AgentMail", purpose: "receives email replies and attachments for our practice software", status: "in-use" },
  { name: "Fastmail", purpose: "hosts our practice email address", status: "in-use" },
  { name: "Google Maps", purpose: "shows the map on our contact page, so Google receives your internet address and may set its own cookies", status: "in-use" },
  { name: "Stripe", purpose: "will process online card payments; you will enter your card on Stripe's page, not ours", status: "planned" },
  { name: "Affirm", purpose: "will offer payment over time, if you choose to apply", status: "planned" },
  { name: "OpenAI", purpose: "would process recordings, transcripts and record text for the AI drafting tools described on this page", status: "planned" },
];

export const partnersWithStatus = (status: DataPartner["status"]) => dataPartners.filter((partner) => partner.status === status);
