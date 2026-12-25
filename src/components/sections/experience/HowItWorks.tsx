import { MessageCircle, DoorOpen, Sofa, CheckCircle } from "lucide-react";
import { usePracticeFacts } from "@/shared/use-practice-facts";
import { carePlans } from "@/config/care-plans";
import ScrollReveal from "@/components/ScrollReveal";
import textArrivalImage from "@/assets/experience-text-arrival.jpg";
import vetFloorImage from "@/assets/experience-vet-floor.jpg";
import heroImage from "@/assets/hero-living-room.jpg";

const steps = [
  {
    number: "01",
    icon: MessageCircle,
    title: "A Calmer Arrival",
    description: carePlans.arrival,
    details: [
      "We'll share check-in details before we open.",
    ],
    image: textArrivalImage,
    imageAlt: "Concept image of a pet parent texting from their car with happy dog",
  },
  {
    number: "02",
    icon: DoorOpen,
    title: "Walk Straight In",
    description: carePlans.privateRooms,
    details: [
      "Final room details will be shared before we open",
    ],
    image: heroImage,
    imageAlt: "Concept image of a private exam room",
  },
  {
    number: "03",
    icon: Sofa,
    title: "Settle In Together",
    description: `We're planning exam rooms that feel like a living room, with a sofa and warm lighting. ${carePlans.stay}`,
    details: [
      "We'll examine many pets on the floor, a sofa or a soft surface when that suits them.",
      carePlans.handling,
      "We'll use treats when we can.",
    ],
    image: vetFloorImage,
    imageAlt: "Concept image of a veterinarian sitting at floor level with relaxed dog",
  },
];

const HowItWorks = () => {
  const { practice } = usePracticeFacts();
  return (
    <section className="py-12 md:py-20 bg-background">
      <div className="container">
        {/* Section Header */}
        <ScrollReveal className="text-center max-w-2xl mx-auto mb-10 md:mb-16">
          <p className="text-primary font-medium mb-3">How It Works</p>
          <h2 className="font-heading text-3xl sm:text-4xl lg:text-5xl font-bold text-foreground mb-4">
            Your Visit, Step by Step
          </h2>
          <p className="text-muted-foreground text-lg leading-relaxed">
            Here's what we're planning for your visit to {practice.name}.
          </p>
        </ScrollReveal>

        {/* Steps */}
        <div className="space-y-12 md:space-y-20">
          {steps.map((step, index) => (
            <div
              key={step.number}
              className={`grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-20 items-center ${
                index % 2 === 1 ? "lg:flex-row-reverse" : ""
              }`}
            >
              {/* Content */}
              <ScrollReveal
                variant={index % 2 === 0 ? "fadeRight" : "fadeLeft"}
                className={index % 2 === 1 ? "lg:order-2" : ""}
              >
                <div className="flex items-center gap-4 mb-6">
                  <span className="text-6xl font-heading font-bold text-terracotta/20">
                    {step.number}
                  </span>
                  <div className="w-14 h-14 rounded-2xl bg-gradient-warm flex items-center justify-center">
                    <step.icon className="h-7 w-7 text-primary-foreground" />
                  </div>
                </div>
                <h3 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-4">
                  {step.title}
                </h3>
                <p className="text-muted-foreground text-lg leading-relaxed mb-6">
                  {step.description}
                </p>
                <ul className="space-y-3">
                  {step.details.map((detail, i) => (
                    <li key={i} className="flex items-start gap-3">
                      <CheckCircle className="h-5 w-5 text-sage-dark shrink-0 mt-0.5" />
                      <span className="text-foreground">{detail}</span>
                    </li>
                  ))}
                </ul>
              </ScrollReveal>

              {/* Image */}
              <ScrollReveal
                variant={index % 2 === 0 ? "fadeLeft" : "fadeRight"}
                delay={0.15}
                className={index % 2 === 1 ? "lg:order-1" : ""}
              >
                <div className="relative group">
                  <div className="absolute -inset-4 bg-sage/30 rounded-3xl opacity-0 group-hover:opacity-100 blur-2xl transition-opacity duration-500" />
                  <img
                    src={step.image}
                    alt={step.imageAlt}
                    className="relative w-full rounded-2xl shadow-soft object-cover aspect-[4/3] transition-transform duration-500 group-hover:scale-[1.02]"
                  />
                </div>
              </ScrollReveal>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};

export default HowItWorks;
