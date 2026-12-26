import ServiceDetailLayout from "@/components/layout/ServiceDetailLayout";
import { carePlans } from "@/config/care-plans";

const Diagnostics = () => {
  return (
    <ServiceDetailLayout
      path="/services/diagnostics"
      subtitle="Finding Out What's Going On"
      description={`${carePlans.diagnostics} We're still finalizing the full list of tests.`}
      heroImageAlt="Concept image of a veterinarian looking at an X-ray"
      benefits={[
        "In-house lab tests",
        "Digital X-rays",
        "Ultrasound",
        "Testing here may save you a second trip",
        "Results explained in plain language",
        carePlans.estimate,
      ]}
      whatToExpect={[
        {
          title: "Discussion and Exam",
          description: "We'll listen to your concerns and examine your pet to decide which tests could help.",
        },
        {
          title: "Taking Samples",
          description: "We'll go gently, use treats when we can, and pause if your pet needs a break.",
        },
        {
          title: "Results and Next Steps",
          description: "We'll explain what the results mean and talk through what to do next.",
        },
      ]}
      faq={[
        {
          question: "How quickly will I get results?",
          answer:
            "It will depend on the test. Some may be ready during your visit, while others may go to an outside lab.",
        },
        {
          question: "Does my pet need to fast before blood work?",
          answer: "Ask us whether your pet should fast before a test.",
        },
        {
          question: "Can I stay with my pet?",
          answer: carePlans.stay,
        },
        {
          question: "When would my pet need an ultrasound?",
          answer: "Ultrasound shows internal organs as they move. We'll explain when it could help and what it involves for your pet.",
        },
      ]}
      relatedServices={[
        "/services/wellness",
        "/services/senior-care",
        "/services/surgery",
      ]}
    />
  );
};

export default Diagnostics;
