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
              Planned Services
            </h2>
            <p className="text-muted-foreground text-lg leading-relaxed">
              From puppy and kitten vaccines to senior care, here's what we plan to offer.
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
            const { icon: Icon, image } = serviceVisuals[service.path];
            const featured = index < 3;
            return (
            <StaggerItem key={service.path}>
              <Link to={service.path}>
                <Card
                  variant={featured ? "warm" : "elevated"}
                  className="flex h-full flex-col overflow-hidden group cursor-pointer"
                >
                  {/* The card names the service, so the picture is decoration. */}
                  <img src={image} alt="" loading="lazy" decoding="async" className="aspect-[3/2] w-full object-cover" />
                  <CardContent className="p-6 flex flex-1 flex-col">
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
