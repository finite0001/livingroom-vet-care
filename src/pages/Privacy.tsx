import { partnersWithStatus, type DataPartner } from "@/config/data-partners";
import { usePracticeFacts } from "@/shared/use-practice-facts";
import { usePublicRouteMetadata } from "@/hooks/use-page-title";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";

interface LegalSection {
  title: string;
  body: readonly string[];
  /** Lists every company in src/config/data-partners.ts under the text. */
  listsPartners?: boolean;
}

const partnerGroups: readonly { status: DataPartner["status"]; label: string }[] = [
  { status: "in-use", label: "In use now" },
  { status: "planned", label: "Not in use yet" },
];

const privacySections: readonly LegalSection[] = [
  {
    title: "Information We Collect",
    body: [
      "Contact form: your name, email address, optional phone number, subject and message, and whether you agreed to text messages. Please do not send payment details, full medical records, or urgent medical requests through the form.",
      "Calls, voicemail, texts and emails: your phone number or email address, what you send us, and when. Phone calls and voicemails are recorded through CloudTalk, our phone service.",
      "Clients and pets: your contact details and address, your pet's details and medical records, appointments, documents and photos, forms you sign, and estimates and invoices.",
      "Payments: the amount, date and payment method. Online card payments are not available yet. When they are, you will enter your card on our payment company's page, and we will not receive your full card number.",
      "This website: the basic technical details needed to load pages and stop spam, such as your internet address. We do not use advertising or visitor-tracking tools. The contact form keeps a short reference code in your browser until you close the tab. The map on our contact page comes from Google, which may set its own cookies.",
    ],
  },
  {
    title: "How We Use Information",
    body: [
      "We use it to answer you, care for your pet, keep medical records, schedule visits, send messages you agreed to, handle billing, and keep our website and records secure.",
      "We do not sell personal information or share it for advertising.",
    ],
  },
  {
    title: "AI Tools",
    body: [
      "This website has no AI chatbot. We do not use AI to make medical decisions.",
      "Our staff software includes AI tools that can turn a veterinarian's dictation, notes or a recorded call into a draft note, and summarize a pet's record. They are not in use today.",
      "CloudTalk also offers AI features, such as call transcripts and summaries. They are not in use today either.",
      "If we start using our drafting tools, the recordings, transcripts or record text needed would go to OpenAI, and a staff member would review each draft before it became part of a record. We will update this page before we turn on any AI tool.",
    ],
  },
  {
    title: "Companies We Work With",
    body: [
      "These companies handle information so we can run the practice. We share only what each one needs for its job.",
      "When your pet's care calls for it, we may also share what is needed with a laboratory, pharmacy, specialist or emergency hospital. We may share information when the law requires it.",
    ],
    listsPartners: true,
  },
  {
    title: "Text Messages",
    body: [
      "If you agree to receive text messages from {practiceName}, we collect your mobile phone number and use it to send the messages you asked for, such as appointment confirmations and reminders, visit follow-ups, prescription and refill notices, and replies to your questions.",
      "No mobile information will be shared with third parties or affiliates for marketing or promotional purposes. Text messaging originator opt-in data and consent will not be shared with any third parties.",
      "You can opt out at any time by replying STOP. Reply HELP for help. Message frequency varies. Message and data rates may apply. See our Terms for the full text message program terms.",
    ],
  },
  {
    title: "Files, Records and Your Choices",
    body: [
      "Uploaded files are kept in private storage. They can be opened only by signed-in staff or through a private link we send.",
      "You can ask to see, correct or delete your information by emailing {email} or calling {phone}. You can also ask for a copy of your pet's medical records.",
      "Colorado law requires us to keep a pet's medical records, and the files that belong to them, for at least three years after the pet's last medical exam. A new exam starts the three years again. We cannot delete them sooner, even if you ask. After that, our staff delete them unless the law, an open dispute or your pet's continuing care requires us to keep them longer.",
    ],
  },
  {
    title: "Updates",
    body: [
      "We will change this page when what we collect, or who we share it with, changes. The date at the top shows the latest version.",
      "Questions about this policy can be sent to {email}, by phone at {phone}, or through the contact form.",
    ],
  },
];

const Privacy = () => {
  const { practice } = usePracticeFacts();
  usePublicRouteMetadata("/privacy");

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main id="main-content" className="flex-grow">
        <section className="pt-32 pb-16 bg-cream">
          <div className="container max-w-3xl">
            <p className="text-primary font-medium mb-3">Legal</p>
            <h1 className="font-heading text-4xl sm:text-5xl font-bold text-foreground mb-6">
              Privacy Policy
            </h1>
            <p className="text-lg text-muted-foreground leading-relaxed">
              This privacy policy explains what {practice.name} collects, why, and who handles it: on this website, by phone, text and email, and when your pet is in our care.
            </p>
            <p className="text-sm text-muted-foreground mt-6">
              Last updated December 26, 2026
            </p>
          </div>
        </section>

        <section className="py-16 bg-background">
          <div className="container max-w-3xl space-y-10">
            {privacySections.map((section) => (
              <section key={section.title} aria-labelledby={section.title.replace(/\s+/g, "-").toLowerCase()}>
                <h2 id={section.title.replace(/\s+/g, "-").toLowerCase()} className="font-heading text-2xl font-semibold text-foreground mb-4">
                  {section.title}
                </h2>
                <div className="space-y-4 text-muted-foreground leading-relaxed">
                  {section.body.map((paragraph) => (
                    <p key={paragraph}>{paragraph.replace("{practiceName}", practice.name).replace("{email}", practice.email ?? "the practice").replace("{phone}", practice.phone ?? "the number on our contact page")}</p>
                  ))}
                  {section.listsPartners && partnerGroups.map(({ status, label }) => {
                    const partners = partnersWithStatus(status);
                    return partners.length > 0 && (
                      <div key={status}>
                        <h3 className="mb-2 font-semibold text-foreground">{label}</h3>
                        <ul className="list-disc space-y-1 pl-5">
                          {partners.map(({ name, purpose }) => (
                            <li key={name}><span className="font-medium text-foreground">{name}</span> {purpose}.</li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}

            <div className="pt-4 flex flex-col sm:flex-row gap-4">
              <Button asChild variant="default" size="lg">
                <Link to={practice.contactPath}>Contact the Practice</Link>
              </Button>
              <Button asChild variant="outline" size="lg">
                <Link to="/terms">View Terms</Link>
              </Button>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
};

export default Privacy;
