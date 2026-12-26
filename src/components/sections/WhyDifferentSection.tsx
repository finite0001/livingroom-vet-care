import React from "react";
import { Card, CardContent } from "@/components/ui/card";
import { DoorOpen, Sofa, ShieldCheck, Heart } from "lucide-react";
import ScrollReveal, { StaggerContainer, StaggerItem } from "@/components/ScrollReveal";

const features = [
  {
    icon: DoorOpen,
    title: "No Waiting Room",
    description: "Our clinic concept centers on private exam spaces and a calm arrival experience. Final arrival details will be shared before opening.",
    highlight: "A calmer arrival, by design",
  },
  {
    icon: Sofa,
    title: "Living Room Exam Spaces",
    description: "Forget sterile exam tables. Our planned rooms feature comfortable sofas, warm lighting, and calming decor—designed to feel like your living room at home.",
    highlight: "Home-like comfort, not clinical anxiety",
  },
  {
    icon: ShieldCheck,
    title: "Comfort-Focused Handling",
    description: "Gentle handling, patience, and attention to each pet’s comfort are central to the practice we are building.",
    highlight: "Low-stress handling",
  },
  {
    icon: Heart,
    title: "Wellness-First Philosophy",
    description: "We focus on preventive care and proactive health management, keeping your pet healthier longer through education and early intervention.",
    highlight: "Prevention over reaction",
  },
];

const WhyDifferentSection = React.forwardRef<HTMLElement>((_, ref) => {
  return (
    <section ref={ref} className="py-24 bg-background">
      <div className="container">
        {/* Section Header */}
        <ScrollReveal className="text-center max-w-2xl mx-auto mb-16">
          <p className="text-primary font-medium mb-3">Why We're Different</p>
          <h2 className="font-heading text-3xl sm:text-4xl lg:text-5xl font-bold text-foreground mb-4">
            Veterinary Care, Reimagined
          </h2>
          <p className="text-muted-foreground text-lg leading-relaxed">
            We're rethinking the vet visit around your pet's comfort.
          </p>
        </ScrollReveal>

        {/* Features Grid */}
        <StaggerContainer className="mx-auto grid max-w-5xl grid-cols-1 gap-8 md:grid-cols-2">
          {features.map((feature) => (
            <StaggerItem key={feature.title}>
              <Card variant="feature" className="group h-full">
                <CardContent className="p-8">
                  <div className="w-14 h-14 rounded-2xl bg-gradient-warm flex items-center justify-center mb-6 group-hover:scale-110 transition-transform duration-300">
                    <feature.icon className="h-7 w-7 text-primary-foreground" />
                  </div>
                  <h3 className="font-heading text-xl font-semibold text-foreground mb-3">
                    {feature.title}
                  </h3>
                  <p className="text-muted-foreground leading-relaxed mb-4">
                    {feature.description}
                  </p>
                  <span className="inline-block px-3 py-1 rounded-full bg-sage/20 text-sage-dark text-sm font-medium">
                    {feature.highlight}
                  </span>
                </CardContent>
              </Card>
            </StaggerItem>
          ))}
        </StaggerContainer>
      </div>
    </section>
  );
});

WhyDifferentSection.displayName = "WhyDifferentSection";

export default WhyDifferentSection;
