import { practice, practiceLaunchStatement, visitButtonLabel, visitTypes } from "@/config/practice";
import { getService, type ServicePath } from "@/config/services";
import { serviceVisuals } from "@/components/service-visuals";
import { ReactNode } from "react";
import { Link } from "react-router-dom";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import { Button } from "@/components/ui/button";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Card, CardContent } from "@/components/ui/card";
import { ArrowLeft, CheckCircle, ArrowRight } from "lucide-react";
import { usePublicRouteMetadata } from "@/hooks/use-page-title";

interface ServiceDetailLayoutProps {
  path: ServicePath;
  subtitle: string;
  description: string;
  heroImageAlt: string;
  benefits: string[];
  whatToExpect: {
    title: string;
    description: string;
  }[];
  conditions?: string[];
  faq?: {
    question: string;
    answer: string;
  }[];
  relatedServices: ServicePath[];
  children?: ReactNode;
}

const ServiceDetailLayout = ({
  path,
  subtitle,
  description,
  heroImageAlt,
  benefits,
  whatToExpect,
  conditions,
  faq,
  relatedServices,
  children,
}: ServiceDetailLayoutProps) => {
  usePublicRouteMetadata(path);
  const title = getService(path).name;
  const { icon: Icon, image: heroImage } = serviceVisuals[path];
  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main id="main-content" className="flex-grow">
        {/* Hero Section */}
        <section className="pt-32 pb-12 md:pb-16 bg-cream">
          <div className="container">
            {/* Breadcrumb */}
            <Link
              to="/services"
              className="inline-flex items-center gap-2 text-muted-foreground hover:text-primary transition-colors mb-8"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to Services
            </Link>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
              {/* Content */}
              <div>
                <div className="flex items-center gap-4 mb-4">
                  <div className="w-14 h-14 rounded-2xl bg-gradient-warm flex items-center justify-center">
                    <Icon className="h-7 w-7 text-primary-foreground" />
                  </div>
                </div>
                <p className="text-primary font-medium mb-2">{subtitle}</p>
                <h1 className="font-heading text-4xl sm:text-5xl font-bold text-foreground mb-6">
                  {title}
                </h1>
                <p className="text-lg text-muted-foreground leading-relaxed mb-8">
                  {description}
                </p>
                <p className="text-sm text-muted-foreground mb-6">Planned service: availability, equipment, and suitability for {visitTypes} will be confirmed before scheduling. {practiceLaunchStatement}</p>
                <Button asChild variant="default" size="lg">
                  <Link to={practice.contactPath}>
                    Ask About This Service
                  </Link>
                </Button>
              </div>

              {/* Image */}
              <div className="relative">
                <div className="absolute -inset-4 bg-gradient-warm rounded-3xl opacity-20 blur-2xl" />
                <img
                  src={heroImage}
                  alt={heroImageAlt}
                  className="relative w-full rounded-2xl shadow-elevated object-cover aspect-[4/3]"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Benefits Section */}
        <section className="py-12 md:py-20 bg-background">
          <div className="container">
            <div className="max-w-3xl mx-auto">
              <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-8 text-center">
                Why This Matters for Your Pet
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {benefits.map((benefit, index) => (
                  <div
                    key={index}
                    className="flex items-start gap-3 p-4 rounded-xl bg-cream-light"
                  >
                    <CheckCircle className="h-5 w-5 text-sage-dark shrink-0 mt-0.5" />
                    <span className="text-foreground">{benefit}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* What to Expect */}
        <section className="py-12 md:py-20 bg-cream">
          <div className="container">
            <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-8 md:mb-12 text-center">
              What to Expect
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-8">
              {whatToExpect.map((item, index) => (
                <Card key={index} variant="warm" className="h-full">
                  <CardContent className="p-6 md:p-8">
                    <div className="w-10 h-10 rounded-full bg-primary flex items-center justify-center mb-4 text-primary-foreground font-heading font-bold">
                      {index + 1}
                    </div>
                    <h3 className="font-heading text-lg font-semibold text-foreground mb-2">
                      {item.title}
                    </h3>
                    <p className="text-muted-foreground text-sm leading-relaxed">
                      {item.description}
                    </p>
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>
        </section>

        {/* Conditions Treated (if provided) */}
        {conditions && conditions.length > 0 && (
          <section className="py-12 md:py-20 bg-background">
            <div className="container">
              <div className="max-w-4xl mx-auto">
                <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-8 text-center">
                  Conditions We Treat
                </h2>
                <div className="flex flex-wrap justify-center gap-3">
                  {conditions.map((condition, index) => (
                    <span
                      key={index}
                      className="px-4 py-2 rounded-full bg-sage/20 text-sage-dark font-medium text-sm"
                    >
                      {condition}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Custom content slot */}
        {children}

        {/* FAQ (if provided) */}
        {faq && faq.length > 0 && (
          <section className="py-12 md:py-20 bg-cream">
            <div className="container">
              <div className="max-w-3xl mx-auto">
                <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-8 text-center">
                  Frequently Asked Questions
                </h2>
                <Accordion type="multiple" className="rounded-2xl bg-card px-6 shadow-card">
                  {faq.map((item) => (
                    <AccordionItem key={item.question} value={item.question} className="last:border-b-0">
                      <AccordionTrigger className="gap-4 text-left font-heading font-semibold text-foreground">
                        {item.question}
                      </AccordionTrigger>
                      <AccordionContent className="text-base text-muted-foreground leading-relaxed">
                        {item.answer}
                      </AccordionContent>
                    </AccordionItem>
                  ))}
                </Accordion>
              </div>
            </div>
          </section>
        )}

        {/* Related Services */}
        <section className="py-12 md:py-20 bg-background">
          <div className="container">
            <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-8 text-center">
              Related Services
            </h2>
            <div className="flex flex-wrap justify-center gap-4">
              {relatedServices.map((related) => {
                const RelatedIcon = serviceVisuals[related].icon;
                return (
                <Link key={related} to={related}>
                  <Card variant="elevated" className="group">
                    <CardContent className="p-6 flex items-center gap-4">
                      <div className="w-10 h-10 rounded-xl bg-sage/30 flex items-center justify-center group-hover:bg-gradient-warm transition-colors">
                        <RelatedIcon className="h-5 w-5 text-sage-dark group-hover:text-primary-foreground transition-colors" />
                      </div>
                      <span className="font-heading font-semibold text-foreground group-hover:text-primary transition-colors">
                        {getService(related).name}
                      </span>
                      <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-primary group-hover:translate-x-1 transition-all" />
                    </CardContent>
                  </Card>
                </Link>
                );
              })}
            </div>
          </div>
        </section>

        <aside aria-label="Payment information" className="container py-8 text-center text-sm text-muted-foreground">
          Questions about costs? We can discuss your estimate before treatment.{" "}
          <Link to="/payment-options" className="text-primary underline underline-offset-4">
            Explore payment options
          </Link>.
        </aside>

        {/* CTA */}
        <section className="py-12 md:py-20 bg-primary">
          <div className="container">
            <div className="max-w-2xl mx-auto text-center">
              <h2 className="font-heading text-3xl sm:text-4xl font-bold text-primary-foreground mb-4">
                Ready to Get Started?
              </h2>
              <p className="text-primary-foreground text-lg mb-8">
                {practiceLaunchStatement} Contact us to discuss your pet’s needs and planned availability.
              </p>
              <Button asChild
                  size="xl" 
                  className="bg-cream-light text-charcoal hover:bg-cream-light/90 shadow-elevated font-semibold"
                >
                <Link to={practice.contactPath}>
                  {visitButtonLabel}
                </Link>
              </Button>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
};

export default ServiceDetailLayout;
