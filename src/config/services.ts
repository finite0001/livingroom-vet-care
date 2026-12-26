import { practice } from "./practice.ts";

/**
 * The services on the public website. Change a name, address or description here
 * and the menus, home page, services page, service page, search text, sitemap and
 * public text files all follow. Icons and photos: src/components/service-visuals.ts.
 */
export const services = [
  {
    path: "/services/wellness",
    name: "Wellness Care",
    description:
      "Planned preventive care, including exams, vaccines, nutrition advice and health screening.",
    searchDescription:
      "Planned preventive veterinary care for Boulder pets, including exams, vaccines, nutrition guidance, and health screening once appointments open.",
  },
  {
    path: "/services/senior-care",
    name: "Senior Care",
    description:
      "Planned care for older pets, with help for comfort, mobility and quality of life.",
    searchDescription:
      "Planned senior pet care focused on comfort, mobility, quality of life, and ongoing health monitoring for aging pets.",
  },
  {
    path: "/services/illness-care",
    name: "Illness Care",
    description:
      "Planned visits for sick pets, with clear explanations and a written estimate for anything beyond an exam.",
    searchDescription:
      "Planned illness visits for Boulder pets, with service availability and urgent-care boundaries to be confirmed before scheduling opens.",
  },
  {
    path: "/services/diagnostics",
    name: "Diagnostics",
    description:
      "We plan to offer lab tests, digital X-rays and ultrasound.",
    searchDescription:
      "Planned veterinary diagnostic services for the future practice, with equipment, availability, and visit suitability to be confirmed before launch.",
  },
  {
    path: "/services/surgery",
    name: "Surgery",
    description:
      "Planned surgery, including spays, neuters and mass removal, with a trained team member monitoring anesthesia.",
    searchDescription:
      `Planned surgical care for Boulder pets at ${practice.name}. Procedures and scheduling will be announced before opening.`,
  },
  {
    path: "/services/laser-therapy",
    name: "Laser Therapy",
    description:
      "We plan to offer therapeutic laser. Small studies suggest it may ease arthritis pain in some dogs.",
    searchDescription:
      `Planned laser therapy for pets at ${practice.name} in Boulder. Availability and prices will be announced before opening.`,
  },
  {
    path: "/services/vaccinations",
    name: "Vaccinations",
    description: "Planned core and lifestyle vaccines, chosen for your pet's age, health and lifestyle.",
    searchDescription:
      "Planned vaccination care information for Boulder pets, with exact service menu, certificates, and availability to be confirmed before launch.",
  },
] as const;

export type Service = (typeof services)[number];
export type ServicePath = Service["path"];

export function getService(path: ServicePath): Service {
  const service = services.find((candidate) => candidate.path === path);
  if (!service) throw new Error(`Missing service for ${path}`);
  return service;
}
