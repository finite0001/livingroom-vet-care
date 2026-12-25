import ServiceDetailLayout from "@/components/layout/ServiceDetailLayout";
import { carePlans } from "@/config/care-plans";

const LaserTherapy = () => {
  return (
    <ServiceDetailLayout
      path="/services/laser-therapy"
      subtitle="A Planned Option for Some Pets"
      description={`We plan to offer therapeutic laser at our clinic. ${carePlans.laserEvidence}`}
      heroImageAlt="Concept image of a dog having laser therapy"
      benefits={[
        "An exam first, to see whether laser suits your pet",
        "A clear talk about what the evidence does and doesn't show",
        "Possible side effects explained before you decide",
        "A plan that fits with your pet's other care",
      ]}
      whatToExpect={[
        {
          title: "Exam and Discussion",
          description: "We'll examine your pet and talk through whether laser therapy is a reasonable option.",
        },
        {
          title: "Treatment",
          description: "We'll explain each step before we start. We may need to clip some hair.",
        },
        {
          title: "Checking Progress",
          description: "We'll ask how your pet is doing at home and decide with you whether to continue.",
        },
      ]}
      faq={[
        {
          question: "How does laser therapy work?",
          answer: "Researchers are still studying how laser therapy works.",
        },
        {
          question: "Is laser therapy safe?",
          answer: carePlans.laserRisk,
        },
        {
          question: "How many treatments will my pet need?",
          answer: "Your veterinarian will suggest a schedule for your pet.",
        },
        {
          question: "Can laser therapy replace medications?",
          answer: "Don't change your pet's pain medicine without asking your veterinarian.",
        },
      ]}
      relatedServices={[
        "/services/senior-care",
        "/services/wellness",
        "/services/diagnostics",
      ]}
    />
  );
};

export default LaserTherapy;
