import { usePracticeFacts } from "@/shared/use-practice-facts";
import React from "react";
import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";
import ScrollReveal from "@/components/ScrollReveal";

const CTASection = React.forwardRef<HTMLElement>((_, ref) => {
  const { anyStageOpen, practice, practiceLaunchStatement, visitButtonLabel, visitTypes } = usePracticeFacts();
  return (
    <section ref={ref} className="py-16 md:py-24 bg-primary relative overflow-hidden">
      <div className="container relative">
        <ScrollReveal variant="scaleUp" className="max-w-3xl mx-auto text-center">
          <h2 className="font-heading text-3xl sm:text-4xl lg:text-5xl font-bold text-primary-foreground mb-6">
            Care That Feels Like Home{anyStageOpen ? "" : ", Coming Soon"}
          </h2>
          <p className="text-primary-foreground text-lg sm:text-xl leading-relaxed mb-10 max-w-2xl mx-auto">
            {practiceLaunchStatement} Ask us about {visitTypes}.
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-4 mb-8">
            <Button asChild
                size="xl" 
                className="bg-cream-light text-charcoal hover:bg-cream-light/90 shadow-elevated hover:-translate-y-1 transition-all duration-300 font-semibold"
              >
              <Link to={practice.contactPath}>
                {visitButtonLabel}
              </Link>
            </Button>

          </div>
          <p className="text-primary-foreground text-sm">Requests are not confirmed appointments.</p>
        </ScrollReveal>
      </div>
    </section>
  );
});

CTASection.displayName = "CTASection";

export default CTASection;
