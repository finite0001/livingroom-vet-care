import { Button } from "@/components/ui/button";
import { practice } from "@/config/practice";
import { Link } from "react-router-dom";
import ImageAccordion from "@/components/ImageAccordion";
import ScrollReveal from "@/components/ScrollReveal";
import heroImage from "@/assets/hero-living-room.jpg";
import catRoomImage from "@/assets/experience-cat-room.jpg";
import vetFloorImage from "@/assets/experience-vet-floor.jpg";

const tourImages = [
  { src: heroImage, alt: "Concept of a living room exam space with comfortable sofa", label: "Dog Exam Room" },
  { src: catRoomImage, alt: "Concept of a cat-friendly exam room with window seat", label: "Cat Suite" },
  { src: vetFloorImage, alt: "Concept image of a veterinarian sitting with a dog", label: "Exam on the Floor", focus: "25% 50%" },
];

const VirtualTour = () => {
  return (
    <section className="py-12 md:py-20 bg-background">
      <div className="container">
        <ScrollReveal className="text-center max-w-2xl mx-auto mb-10 md:mb-16">
          <p className="text-primary font-medium mb-3">Our Vision</p>
          <h2 className="font-heading text-3xl sm:text-4xl lg:text-5xl font-bold text-foreground mb-4">
            What We're Creating
          </h2>
          <p className="text-muted-foreground text-lg leading-relaxed">
            See our design concepts. These images show our plans, not finished rooms.
          </p>
        </ScrollReveal>

        <ScrollReveal>
          <ImageAccordion images={tourImages} />
        </ScrollReveal>

        <ScrollReveal variant="fade" delay={0.2} className="text-center mt-12">
          <p className="text-muted-foreground mb-4">Want updates as the space gets closer to opening?</p>
          <Button asChild variant="default" size="lg">
            <Link to={practice.contactPath}>Request Opening Updates</Link>
          </Button>
        </ScrollReveal>
      </div>
    </section>
  );
};

export default VirtualTour;
