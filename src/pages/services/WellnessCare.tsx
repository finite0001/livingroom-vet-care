import ServiceDetailLayout from "@/components/layout/ServiceDetailLayout";
import { carePlans } from "@/config/care-plans";

const WellnessCare = () => {
  return (
    <ServiceDetailLayout
      path="/services/wellness"
      subtitle="Preventive Health"
      description={`We plan to help you care for your pet at every life stage, with regular exams, vaccines and practical advice. ${carePlans.earlyCare}`}
      heroImageAlt="Concept image of a veterinarian with puppies at a checkup"
      benefits={[
        "Regular exams to look for changes early",
        "A vaccine plan based on your pet's lifestyle",
        "Nutrition and weight advice",
        "Health records you can compare over time",
      ]}
      whatToExpect={[
        {
          title: "Physical Exam",
          description: "We plan to check your pet from nose to tail. We're still finalizing what each visit will include.",
        },
        {
          title: "Health Discussion",
          description: "We'll talk about your pet's diet, exercise, behavior and anything on your mind.",
        },
        {
          title: "A Plan for Your Pet",
          description: "We'll suggest vaccines, preventives and follow-up based on what we find.",
        },
      ]}
      faq={[
        {
          question: "How often should my pet have a wellness exam?",
          answer: `Your veterinarian will suggest a schedule for your pet. ${carePlans.seniorChecks}`,
        },
        {
          question: "What vaccinations does my pet need?",
          answer: `Core vaccines are recommended for all pets, while lifestyle vaccines depend on your pet's exposure risk. ${carePlans.rabies}`,
        },
        {
          question: "Do you offer wellness packages?",
          answer: "We're still finalizing wellness packages. We'll share details and prices before we open.",
        },
        {
          question: "What should I bring to the appointment?",
          answer: "Bring any medical records, a list of medications and supplements, and your questions.",
        },
      ]}
      relatedServices={[
        "/services/senior-care",
        "/services/vaccinations",
        "/services/diagnostics",
      ]}
    />
  );
};

export default WellnessCare;
