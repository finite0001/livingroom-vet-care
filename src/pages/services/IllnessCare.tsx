import ServiceDetailLayout from "@/components/layout/ServiceDetailLayout";
import { carePlans, getDatedCarePlans } from "@/config/care-plans";
import { usePracticeFacts } from "@/shared/use-practice-facts";

const IllnessCare = () => {
  const { practice } = usePracticeFacts();
  return (
    <ServiceDetailLayout
      path="/services/illness-care"
      subtitle="Care When Your Pet Isn't Feeling Well"
      notice={practice.emergencyInstructions}
      description="When something feels off with your pet, you need answers and a plan. We plan to offer illness visits built around listening, a careful exam and clear next steps."
      heroImageAlt="Concept image of a veterinarian sitting on the floor beside a resting dog"
      benefits={[
        "Time to tell us what you've noticed",
        "Treatment options explained in plain language",
        carePlans.estimate,
        carePlans.handling,
      ]}
      whatToExpect={[
        {
          title: "Tell Us What's Going On",
          description: "We'll ask what changed, when it started and what you've noticed at home.",
        },
        {
          title: "Hands-On Exam",
          description: "We'll examine your pet, on the floor, a sofa or a soft surface when that suits them.",
        },
        {
          title: "Tests, If Needed",
          description: "We'll explain which tests could help and why before we do them.",
        },
        {
          title: "Your Options",
          description: "We'll explain what we found and talk through treatment options with you.",
        },
      ]}
      faq={[
        {
          question: "What if my pet has an emergency?",
          answer: getDatedCarePlans(practice).emergency,
        },
        {
          question: "How quickly can I get a sick visit?",
          answer:
            "We're still finalizing sick-visit availability. The website form is not monitored for urgent or emergency requests.",
        },
        {
          question: "What should I bring to a sick visit?",
          answer:
            "Bring your pet's medications and supplements, a list of symptoms and when they started, and any photos or videos of what you're seeing at home.",
        },
        {
          question: "Will I get an estimate before treatment starts?",
          answer: carePlans.estimate,
        },
        {
          question: "What if my pet needs a specialist?",
          answer: carePlans.referrals,
        },
        {
          question: "Is this different from a wellness visit?",
          answer:
            "Yes. Wellness visits focus on prevention. Illness visits focus on a current concern.",
        },
      ]}
      relatedServices={[
        "/services/diagnostics",
        "/services/wellness",
        "/services/senior-care",
        "/services/surgery",
      ]}
    />
  );
};

export default IllnessCare;
