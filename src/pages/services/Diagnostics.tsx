import ServiceDetailLayout from "@/components/layout/ServiceDetailLayout";

const Diagnostics = () => {
  return (
    <ServiceDetailLayout
      path="/services/diagnostics"
      subtitle="Answers When You Need Them"
      description="When your pet isn't feeling well, getting answers quickly matters. We are planning diagnostic workflows to support clear next steps, with final equipment, timing, and visit suitability to be confirmed before scheduling opens. We're still finalizing the full list of tests."
      heroImageAlt="Concept image of a veterinarian looking at an X-ray"
      benefits={[
        "Planned lab workflows for timely answers",
        "Imaging availability to be confirmed",
        "Internal views when clinically appropriate and available",
        "Comprehensive bloodwork panels",
        "Faster diagnosis means faster treatment",
        "Reduced stress with fewer visits",
        "Baseline records for future comparison",
        "Clear, jargon-free explanation of results",
      ]}
      whatToExpect={[
        {
          title: "Discussion & Exam",
          description:
            "We start by listening to your concerns and performing a thorough physical exam to guide which diagnostics are most appropriate.",
        },
        {
          title: "Sample Collection",
          description:
            "Our gentle handling techniques keep your pet calm during blood draws, urine collection, or other sampling. Most pets barely notice.",
        },
        {
          title: "Testing & Imaging",
          description:
            "Sample processing and imaging details will depend on the final launch equipment, visit type, and clinical plan.",
        },
        {
          title: "Results Review",
          description:
            "We walk you through every result in plain language, explain what's normal and what needs attention, and answer all your questions.",
        },
        {
          title: "Treatment Plan",
          description:
            "Based on findings, we'll create a clear plan—whether that's medication, a diet change, further testing, or simply monitoring.",
        },
        {
          title: "Follow-Up",
          description:
            "We'll schedule any needed recheck tests and ensure you have a clear timeline for monitoring your pet's progress.",
        },
      ]}
      faq={[
        {
          question: "How quickly will I get results?",
          answer:
            "Result timing will be confirmed before appointments open. Some tests may be reviewed during a visit, while others may need outside-lab processing.",
        },
        {
          question: "Does my pet need to fast before blood work?",
          answer:
            "For routine wellness bloodwork, we recommend a 12-hour fast (water is fine). If your pet is ill, we'll run tests immediately regardless of fasting status—getting answers is the priority.",
        },
        {
          question: "What is digital radiography?",
          answer:
            "Digital X-rays produce high-resolution images without film development. When imaging is available and clinically appropriate, records can be reviewed and shared with specialists if a second opinion is needed.",
        },
        {
          question: "When would my pet need an ultrasound?",
          answer:
            "Ultrasound gives us real-time views of internal organs, helping diagnose conditions like kidney disease, bladder stones, liver issues, or abdominal masses.",
        },
        {
          question: "Can you send results to a specialist?",
          answer:
            "When specialist input or referral is appropriate, reviewed diagnostic records can be securely shared with the receiving veterinary team.",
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
