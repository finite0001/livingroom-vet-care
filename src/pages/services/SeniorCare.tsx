import { CrisisSupport } from "@/shared/CrisisSupport";
import ServiceDetailLayout from "@/components/layout/ServiceDetailLayout";
import { carePlans, getDatedCarePlans } from "@/config/care-plans";
import { usePracticeFacts } from "@/shared/use-practice-facts";

const SeniorCare = () => {
  const { practice } = usePracticeFacts();
  return (
    <ServiceDetailLayout
      path="/services/senior-care"
      subtitle="Care for Older Pets"
      description={`As pets age, their needs change. We plan to help you look after an older pet's comfort, mobility and quality of life. ${carePlans.earlyCare}`}
      heroImageAlt="Concept image of an older dog resting with a caregiver"
      benefits={[
        "Checks for changes that come with age",
        "Help managing pain",
        "Support with mobility",
        "Nutrition advice for older pets",
        "Quality of life conversations",
        "End-of-life support when it's needed",
      ]}
      whatToExpect={[
        {
          title: "Senior Exam",
          description: "We'll look for age-related changes, including vision, hearing and mobility.",
        },
        {
          title: "Tests, If Needed",
          description: "We'll talk through whether blood or urine tests would help.",
        },
        {
          title: "Quality of Life",
          description: "We'll talk about your pet's daily comfort and any changes you've noticed at home.",
        },
        {
          title: "A Plan for Your Pet",
          description: "We'll suggest next steps for comfort, diet and follow-up, and adjust them as needs change.",
        },
      ]}
      faq={[
        {
          question: "When is my pet considered a senior?",
          answer:
            "There's no single age. For dogs, senior usually means about the last quarter of expected lifespan. For cats, it's over about 10 years.",
        },
        {
          question: "How often should senior pets be examined?",
          answer: `${carePlans.seniorChecks} Your veterinarian will suggest a schedule for yours.`,
        },
        {
          question: "What are signs of pain in older pets?",
          answer:
            "Pets often hide pain. Watch for reluctance to jump or climb stairs, less activity, changes in sleep or appetite, heavy panting, or changes in posture.",
        },
        {
          question: "Which conditions will you help with?",
          answer: "We're still finalizing the list. Tell us about your pet and we'll let you know.",
        },
        {
          question: "Can you help with end-of-life decisions?",
          answer: `We plan to talk with you about your pet's comfort and quality of life, without judgment. ${getDatedCarePlans(practice).endOfLife}`,
        },
      ]}
      relatedServices={[
        "/services/laser-therapy",
        "/services/wellness",
        "/services/diagnostics",
      ]}
    >
      {/* Quality of Life Section */}
      <section className="py-12 md:py-20 bg-sage/10">
        <div className="container">
          <div className="max-w-3xl mx-auto text-center">
            <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-4">
              Thinking About Quality of Life
            </h2>
            <p className="text-muted-foreground text-lg mb-8">
              These are the things we'll talk through with you:
            </p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {[
                { label: "Comfort", description: "Help managing pain" },
                { label: "Hunger", description: "Appetite and nutrition" },
                { label: "Hydration", description: "Drinking enough" },
                { label: "Hygiene", description: "Staying clean and comfortable" },
                { label: "Happiness", description: "Interest and engagement" },
                { label: "Mobility", description: "Getting around" },
                { label: "Good Days", description: "Compared with difficult ones" },
                { label: "Family Bond", description: "Connection with you" },
              ].map((item) => (
                <div key={item.label} className="bg-cream-light rounded-xl p-4 shadow-soft text-center">
                  <h3 className="font-heading font-bold text-primary text-sm mb-1">{item.label}</h3>
                  <p className="text-muted-foreground text-sm">{item.description}</p>
                </div>
              ))}
            </div>
            <CrisisSupport className="mt-8 text-left" />
          </div>
        </div>
      </section>
    </ServiceDetailLayout>
  );
};

export default SeniorCare;
