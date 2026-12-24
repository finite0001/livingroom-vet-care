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
      "Comprehensive preventive care including annual exams, vaccinations, nutrition counseling, and health screenings to keep your pet thriving at every life stage.",
    searchDescription:
      "Planned preventive veterinary care for Boulder pets, including exams, vaccines, nutrition guidance, and health screening once appointments open.",
  },
  {
    path: "/services/senior-care",
    name: "Senior Care",
    description:
      "Specialized care for aging pets including mobility support, pain management, cognitive health, and quality of life assessments for their golden years.",
    searchDescription:
      "Planned senior pet care focused on comfort, mobility, quality of life, and ongoing health monitoring for aging pets.",
  },
  {
    path: "/services/illness-care",
    name: "Illness Care",
    description:
      "Illness care for sick pets when availability allows, with thoughtful workups, clear communication, and treatment plans tailored to your pet's condition and your budget.",
    searchDescription:
      "Planned illness visits for Boulder pets, with service availability and urgent-care boundaries to be confirmed before scheduling opens.",
  },
  {
    path: "/services/diagnostics",
    name: "Diagnostics",
    description:
      "Planned laboratory testing, digital radiography, and ultrasound services with result timing confirmed before appointments open.",
    searchDescription:
      "Planned veterinary diagnostic services for the future practice, with equipment, availability, and visit suitability to be confirmed before launch.",
  },
  {
    path: "/services/surgery",
    name: "Surgery",
    description:
      "Compassionate soft tissue and routine surgical procedures with advanced anesthetic monitoring and personalized pain management protocols.",
    searchDescription:
      `Planned surgical care for Boulder pets at ${practice.name}. Procedures and scheduling will be announced before opening.`,
  },
  {
    path: "/services/laser-therapy",
    name: "Laser Therapy",
    description:
      "Non-invasive therapeutic laser treatment for drug-free pain relief, arthritis management, post-surgical healing, and chronic condition support.",
    searchDescription:
      `Planned laser therapy for pets at ${practice.name} in Boulder. Availability and prices will be announced before opening.`,
  },
  {
    path: "/services/vaccinations",
    name: "Vaccinations",
    description: "Core and lifestyle vaccines customized to your pet's needs and risk factors.",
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
