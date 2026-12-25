import { usePracticeFacts } from "@/shared/use-practice-facts";
import { usePublicRouteMetadata } from "@/hooks/use-page-title";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";
import ScrollReveal from "@/components/ScrollReveal";
import { ArrowRight } from "lucide-react";
import { serviceVisuals } from "@/components/service-visuals";
import { services } from "@/config/services";

const Services = () => {
  const { careTypes, practice, practiceLaunchStatement, visitButtonLabel, visitTypes } = usePracticeFacts();
  usePublicRouteMetadata("/services");
  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main id="main-content" className="flex-grow">
        {/* Hero Section */}
        <section className="pt-32 pb-12 md:pb-20 bg-cream">
          <div className="container">
            <div className="max-w-3xl">
              <p className="text-primary font-medium mb-3 animate-fade-up motion-reduce:animate-none">Our Services</p>
              <h1 className="font-heading text-4xl sm:text-5xl lg:text-6xl font-bold text-foreground mb-6 animate-fade-up motion-reduce:animate-none" style={{ animationDelay: "0.1s" }}>
                Planned{" "}
                <span className="text-gradient-warm">Services</span>
              </h1>
              <p className="text-lg text-muted-foreground leading-relaxed mb-8 animate-fade-up motion-reduce:animate-none" style={{ animationDelay: "0.2s" }}>
                {practiceLaunchStatement} Explore our planned services below; availability and suitability for {visitTypes} will be confirmed before scheduling.
              </p>
              <Link to={practice.contactPath}>
                <Button variant="default" size="lg" className="animate-fade-up motion-reduce:animate-none" style={{ animationDelay: "0.3s" }}>
                  {visitButtonLabel}
                </Button>
              </Link>
            </div>
          </div>
        </section>

        {/* Planned Services */}
        <section className="py-12 md:py-20 bg-background">
          <div className="container">
            <ScrollReveal variant="fadeUp" className="text-center max-w-2xl mx-auto mb-10 md:mb-16">
              <p className="text-primary font-medium mb-3">What to Look Forward To</p>
              <h2 className="font-heading text-3xl sm:text-4xl font-bold text-foreground mb-4">
                Care We're Planning
              </h2>
              <p className="text-muted-foreground text-lg">
                Services under development for our {careTypes} practice.
              </p>
            </ScrollReveal>

            <div className="space-y-12 md:space-y-16">
              {services.map((service, index) => {
                const { icon: Icon, image } = serviceVisuals[service.path];
                return (
                <div
                  key={service.path}
                  className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-12 items-center"
                >
                  {/* Image */}
                  <div className={index % 2 === 1 ? "lg:order-2" : ""}>
                    <Link to={service.path} className="block group">
                      <div className="relative overflow-hidden rounded-2xl shadow-soft">
                        <img
                          src={image}
                          alt={service.name}
                          className="w-full aspect-[3/2] object-cover transition-transform duration-700 group-hover:scale-105"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-charcoal/50 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />
                      </div>
                    </Link>
                  </div>

                  {/* Content */}
                  <div className={index % 2 === 1 ? "lg:order-1" : ""}>
                    <div className="flex items-center gap-4 mb-4">
                      <div className="w-14 h-14 rounded-2xl bg-gradient-warm flex items-center justify-center">
                        <Icon className="h-7 w-7 text-primary-foreground" />
                      </div>
                      <h3 className="font-heading text-2xl sm:text-3xl font-bold text-foreground">
                        {service.name}
                      </h3>
                    </div>
                    <p className="text-muted-foreground text-lg leading-relaxed mb-6">
                      {service.description}
                    </p>
                    <Button asChild variant="outline" size="lg" className="group">
                      <Link to={service.path}>
                        Learn More
                        <ArrowRight className="h-4 w-4 group-hover:translate-x-1 transition-transform" />
                      </Link>
                    </Button>
                  </div>
                </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* CTA Section */}
        <section className="py-12 md:py-20 bg-primary">
          <div className="container">
            <ScrollReveal variant="scaleUp" className="max-w-3xl mx-auto text-center">
              <h2 className="font-heading text-3xl sm:text-4xl font-bold text-primary-foreground mb-6">
                Not Sure What Your Pet Needs?
              </h2>
              <p className="text-primary-foreground text-lg leading-relaxed mb-8">
                Tell us about your pet and we'll help you plan.
              </p>
              <Button asChild
                  size="xl" 
                  className="bg-cream-light text-charcoal hover:bg-cream-light/90 shadow-elevated font-semibold"
                >
                <Link to={practice.contactPath}>
                  {visitButtonLabel}
                </Link>
              </Button>
            </ScrollReveal>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
};

export default Services;
