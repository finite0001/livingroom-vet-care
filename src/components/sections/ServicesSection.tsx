import React from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";
import { serviceVisuals } from "@/components/service-visuals";
import { services } from "@/config/services";
import ScrollReveal, { StaggerContainer, StaggerItem } from "@/components/ScrollReveal";

const ServicesSection = React.forwardRef<HTMLElement>((_, ref) => {
  return (
    <section className="py-24 bg-cream">
      <div className="container">
        {/* Section Header */}
        <ScrollReveal className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6 mb-16">
          <div className="max-w-xl">
            <p className="text-primary font-medium mb-3">Our Services</p>
            <h2 className="font-heading text-3xl sm:text-4xl lg:text-5xl font-bold text-foreground mb-4">
              Complete Care for Every Stage
            </h2>
            <p className="text-muted-foreground text-lg leading-relaxed">
              From puppy vaccinations to senior wellness, we provide comprehensive 
              veterinary services in a stress-free environment.
            </p>
          </div>
          <Button asChild variant="outline" size="lg" className="group">
            <Link to="/services">
              View All Services
              <ArrowRight className="h-4 w-4 group-hover:translate-x-1 transition-transform" />
            </Link>
          </Button>
        </ScrollReveal>

        {/* Services Grid */}
        <StaggerContainer className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {services.slice(0, 6).map((service, index) => {
            const Icon = serviceVisuals[service.path].icon;
            const featured = index < 3;
            return (
            <StaggerItem key={service.path}>
              <Link to={service.path}>
                <Card
                  variant={featured ? "warm" : "elevated"}
                  className="h-full group cursor-pointer"
                >
                  <CardContent className="p-8 h-full flex flex-col">
                    <div className={`w-12 h-12 rounded-xl flex items-center justify-center mb-5 transition-transform duration-300 group-hover:scale-110 ${
                      featured ? "bg-gradient-warm" : "bg-sage/30"
                    }`}>
                      <Icon className={`h-6 w-6 ${
                        featured ? "text-primary-foreground" : "text-sage-dark"
                      }`} />
                    </div>
                    <h3 className="font-heading text-lg font-semibold text-foreground mb-2 group-hover:text-primary transition-colors">
                      {service.name}
                    </h3>
                    <p className="text-muted-foreground text-sm leading-relaxed flex-grow">
                      {service.description}
                    </p>
                    <div className="flex items-center gap-2 mt-4 text-primary font-medium text-sm">
                      Learn more
                      <ArrowRight className="h-4 w-4 group-hover:translate-x-1 transition-transform" />
                    </div>
                  </CardContent>
                </Card>
              </Link>
            </StaggerItem>
            );
          })}
        </StaggerContainer>
      </div>
    </section>
  );
});

ServicesSection.displayName = "ServicesSection";

export default ServicesSection;
