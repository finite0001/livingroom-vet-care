import { carePlans, getDatedCarePlans } from "@/config/care-plans";
import { usePracticeFacts } from "@/shared/use-practice-facts";
import ServiceDetailLayout from "@/components/layout/ServiceDetailLayout";

const Surgery = () => {
  const { practice } = usePracticeFacts();
  return (
    <ServiceDetailLayout
      path="/services/surgery"
      subtitle="Compassionate Surgical Care"
      description="When your pet needs surgery, you want a team that combines technical expertise with genuine compassion. Surgical services, monitoring equipment, and clinic-only availability will be confirmed before appointments open."
      heroImageAlt="Concept image of a surgery room"
      benefits={[
        "Personalized pain management protocols",
        "Pre-surgical bloodwork for safety",
        "Warm, comfortable recovery environment",
        "Detailed post-operative care instructions",
        "Gentle handling approach before, during, and after",
      ]}
      whatToExpect={[
        {
          title: "Surgical Consultation",
          description:
            "We'll discuss your pet's condition, explain the procedure in plain language, review risks and benefits, and answer every question you have.",
        },
        {
          title: "Pre-Surgical Preparation",
          description:
            "Bloodwork and a physical exam ensure your pet is safe for anesthesia. We'll provide fasting instructions and any pre-op medications.",
        },
        {
          title: "Day of Surgery",
          description:
            "Your pet receives a calming pre-medication, IV fluids, and is monitored by a dedicated technician from induction through recovery.",
        },
        {
          title: "The Procedure",
          description:
            "A licensed veterinarian will perform the procedure.",
        },
        {
          title: "Recovery & Wake-Up",
          description:
            "Your pet wakes up in a quiet, warm recovery area with a technician by their side. Pain medication keeps them comfortable.",
        },
        {
          title: "Going Home",
          description:
            "We'll walk you through aftercare instructions, medications, activity restrictions, and how to follow up with us before your pet goes home.",
        },
      ]}
      faq={[
        {
          question: "Is anesthesia safe for my pet?",
          answer:
            "Modern veterinary anesthesia is very safe. We perform pre-anesthetic bloodwork, use the safest protocols available, and dedicate a technician to monitor your pet's vitals continuously throughout the procedure.",
        },
        {
          question: "How will you manage my pet's pain?",
          answer:
            "We use a multimodal approach—combining medications that work in different ways to provide the best pain relief with fewer side effects. Pain management begins before surgery and continues through recovery at home.",
        },
        {
          question: "When can I take my pet home?",
          answer:
            "Going-home time will depend on the procedure and your pet's recovery.",
        },
        {
          question: "What if my pet needs a procedure you don't offer?",
          answer: carePlans.referrals,
        },
        {
          question: "What if there's an emergency?",
          answer: getDatedCarePlans(practice).emergency,
        },
      ]}
      relatedServices={[
        "/services/laser-therapy",
        "/services/diagnostics",
        "/services/wellness",
      ]}
    >
      {/* Surgical Services List */}
      <section className="py-12 md:py-20 bg-sage/10">
        <div className="container">
          <div className="max-w-4xl mx-auto text-center">
            <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-4">
              Planned Surgical Scope
            </h2>
            <p className="text-muted-foreground text-lg mb-8">
              We'll share details and prices before we open.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {[
                {
                  category: "Routine",
                  items: ["Spay & Neuter", "Dental Extractions", "Mass / Lump Removal", "Laceration Repair"],
                },
                {
                  category: "Advanced",
                  items: ["Exploratory Surgery", "Bladder Stone Removal", "Foreign Body Removal", "Splenectomy"],
                },
              ].map((group) => (
                <div key={group.category} className="bg-cream-light rounded-2xl p-6 shadow-soft text-left">
                  <h3 className="font-heading font-bold text-foreground text-lg mb-4">
                    {group.category} Procedures
                  </h3>
                  <ul className="space-y-2">
                    {group.items.map((item) => (
                      <li key={item} className="flex items-center gap-2 text-muted-foreground text-sm">
                        <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </ServiceDetailLayout>
  );
};

export default Surgery;
