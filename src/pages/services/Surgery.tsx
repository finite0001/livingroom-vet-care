import { carePlans, getDatedCarePlans } from "@/config/care-plans";
import { usePracticeFacts } from "@/shared/use-practice-facts";
import ServiceDetailLayout from "@/components/layout/ServiceDetailLayout";

const Surgery = () => {
  const { practice } = usePracticeFacts();
  return (
    <ServiceDetailLayout
      path="/services/surgery"
      subtitle="Planned Surgical Care"
      description="We plan to offer surgery at our clinic, with clear explanations before, during and after."
      heroImageAlt="Concept image of a surgery room"
      benefits={[
        "The procedure explained in plain language",
        carePlans.monitoring,
        carePlans.testsAndFluids,
        carePlans.painControl,
        carePlans.estimate,
        "Written aftercare instructions to take home",
      ]}
      whatToExpect={[
        {
          title: "Talking It Through",
          description: "We'll discuss your pet's condition, the procedure, its risks and benefits, and your questions.",
        },
        {
          title: "Before Surgery",
          description: `An exam helps us look for risks before anesthesia. ${carePlans.testsAndFluids}`,
        },
        {
          title: "The Procedure",
          description: `A licensed veterinarian will perform the procedure. ${carePlans.monitoring}`,
        },
        {
          title: "Going Home",
          description: "We'll go over medicines, activity limits and what to watch for. Going-home time will depend on the procedure and your pet's recovery.",
        },
      ]}
      faq={[
        {
          question: "Is anesthesia safe for my pet?",
          answer: carePlans.anesthesiaRisk,
        },
        {
          question: "How will you manage my pet's pain?",
          answer: carePlans.painControl,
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
              Procedures We Plan to Offer
            </h2>
            <p className="text-muted-foreground text-lg mb-8">
              We plan to offer these when the clinic opens. We'll share details and prices before then.
            </p>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 bg-cream-light rounded-2xl p-6 shadow-soft text-left">
              {[
                "Spay and neuter",
                "Dental extractions",
                "Mass and lump removal",
                "Laceration repair",
                "Exploratory surgery",
                "Bladder stone removal",
                "Foreign body removal",
                "Splenectomy",
              ].map((item) => (
                <li key={item} className="flex items-center gap-2 text-foreground">
                  <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </ServiceDetailLayout>
  );
};

export default Surgery;
