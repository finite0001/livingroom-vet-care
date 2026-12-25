import ScrollReveal from "@/components/ScrollReveal";

const WhyItMatters = () => {
  return (
    <section className="py-12 md:py-20 bg-cream">
      <div className="container">
        <ScrollReveal className="text-center max-w-2xl mx-auto">
          <p className="text-primary font-medium mb-3">Why It Matters</p>
          <h2 className="font-heading text-3xl sm:text-4xl lg:text-5xl font-bold text-foreground mb-4">
            Why the Waiting Room Matters
          </h2>
          <p className="text-muted-foreground text-lg leading-relaxed">
            Studies show that waiting room stress can affect exam results and your pet's long-term relationship with
            veterinary care. We'll aim to keep things as calm as we can.
          </p>
        </ScrollReveal>
      </div>
    </section>
  );
};

export default WhyItMatters;
