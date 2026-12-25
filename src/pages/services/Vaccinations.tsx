import ServiceDetailLayout from "@/components/layout/ServiceDetailLayout";
import { carePlans } from "@/config/care-plans";

const vaccineGroups = [
  {
    animal: "Dogs",
    vaccines: [
      { name: "Rabies", note: carePlans.rabies },
      { name: "DHPP", note: "Includes distemper and parvovirus." },
      { name: "Bordetella and canine influenza", note: "These depend on your dog's lifestyle, such as boarding or daycare." },
      { name: "Leptospirosis", note: carePlans.leptospirosis },
    ],
  },
  {
    animal: "Cats",
    vaccines: [
      { name: "Rabies", note: carePlans.rabies },
      { name: "FVRCP", note: "A core vaccine for cats." },
      { name: "FeLV", note: "Your veterinarian will help choose vaccines for your cat." },
    ],
  },
];

const Vaccinations = () => {
  return (
    <ServiceDetailLayout
      path="/services/vaccinations"
      subtitle="Vaccines Chosen for Your Pet"
      description="Vaccines are one of the most effective ways to protect your pet from serious, preventable diseases. We plan to build each vaccine plan around your pet's age, health and lifestyle."
      heroImageAlt="Concept image of a puppy having a vaccine"
      benefits={[
        "A vaccine plan based on your pet's age, health and lifestyle",
        "Guidance for puppies and kittens",
        carePlans.rabies,
        carePlans.titer,
      ]}
      whatToExpect={[
        {
          title: "Lifestyle Questions",
          description:
            "We'll ask about your pet's daily life, such as dog parks, hiking, boarding or staying mostly indoors.",
        },
        {
          title: "Health Check First",
          description: "We'll examine your pet before deciding whether to vaccinate that day.",
        },
        {
          title: "Gentle Vaccination",
          description: "We'll go gently, use treats when we can, and pause if your pet needs a break.",
        },
        {
          title: "What to Watch For",
          description: "We'll explain which reactions to watch for at home and when to call.",
        },
      ]}
      faq={[
        {
          question: "What are core vs. lifestyle vaccines?",
          answer:
            "Core vaccines are recommended for all pets regardless of lifestyle, such as rabies, distemper and parvovirus for dogs, or rabies and FVRCP for cats. Lifestyle vaccines depend on exposure risk, such as Bordetella for dogs that visit groomers or kennels.",
        },
        {
          question: "What is a titer test?",
          answer: `A titer test measures the level of antibodies in your pet's blood for specific diseases. ${carePlans.titer}`,
        },
        {
          question: "Are there side effects?",
          answer:
            "Most pets do well after vaccines. Mild reactions can happen; serious ones are uncommon. We'll explain what to watch for.",
        },
        {
          question: "My pet needs vaccines for boarding—can you help?",
          answer: "We'll share details and prices before we open.",
        },
      ]}
      relatedServices={[
        "/services/wellness",
        "/services/senior-care",
        "/services/diagnostics",
      ]}
    >
      <section className="py-12 md:py-20 bg-sage/10">
        <div className="container">
          <div className="max-w-5xl mx-auto">
            <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-4 text-center">
              Vaccines We'll Talk About
            </h2>
            <p className="text-muted-foreground text-lg mb-10 text-center max-w-2xl mx-auto">
              Your veterinarian will set your pet's plan and timing.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 md:gap-8">
              {vaccineGroups.map((group) => (
                <div key={group.animal} className="bg-cream-light rounded-2xl p-6 sm:p-8 shadow-soft">
                  <h3 className="font-heading font-bold text-foreground text-xl mb-5">{group.animal}</h3>
                  <ul className="space-y-4">
                    {group.vaccines.map((vaccine) => (
                      <li key={vaccine.name}>
                        <p className="font-semibold text-foreground">{vaccine.name}</p>
                        <p className="text-muted-foreground text-sm">{vaccine.note}</p>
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

export default Vaccinations;
