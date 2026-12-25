import { anyStageOpen, careTypes, getPracticeLaunchSummary, practice, titleCase } from "./practice.ts";
import { services } from "./services.ts";

export interface JsonLdObject {
  [key: string]: unknown;
}

export interface PageSeoMetadata {
  title?: string;
  description?: string;
  path?: string;
  image?: string;
  noIndex?: boolean;
  structuredData?: readonly JsonLdObject[];
}

export interface PublicRouteMetadata {
  path: string;
  title: string;
  description: string;
  changeFrequency: "weekly" | "monthly" | "yearly";
  priority: number;
}

// renderDiscoveryFiles stops the build when the domain is missing.
export const publicSiteOrigin = `https://${practice.domain}`;

export const defaultOgImagePath = "/og-living-room-vet.jpg";
export const defaultOgImageUrl = `${publicSiteOrigin}${defaultOgImagePath}`;

export const publicRoutes = [
  {
    path: "/",
    title: `${titleCase(careTypes)} Veterinary Care ${anyStageOpen ? "in" : "Coming to"} ${practice.address.city}`,
    description:
      `Comfort-focused veterinary care for ${practice.address.city} pets and families. ${getPracticeLaunchSummary()}. Contact the practice for availability.`,
    changeFrequency: "weekly",
    priority: 1,
  },
  {
    path: "/experience",
    title: "The Experience",
    description:
      `Learn how ${practice.name} is planning a calmer, relationship-centered veterinary care experience for Boulder pets and families.`,
    changeFrequency: "monthly",
    priority: 0.8,
  },
  {
    path: "/services",
    title: "Planned Veterinary Services",
    description:
      `Explore planned services for the future ${careTypes} practice: ${services.map((service) => service.name).join(", ")}.`,
    changeFrequency: "monthly",
    priority: 0.9,
  },
  ...services.map((service) => ({
    path: service.path,
    title: service.name,
    description: service.searchDescription,
    changeFrequency: "monthly" as const,
    priority: 0.7,
  })),
  {
    path: "/about",
    title: "About Us",
    description:
      `Meet the practice vision for ${practice.name}, a comfort-focused veterinary practice preparing to serve Boulder pets and families.`,
    changeFrequency: "monthly",
    priority: 0.8,
  },
  {
    path: "/contact",
    title: "Contact",
    description:
      `Share interest in ${careTypes} veterinary care from ${practice.name}. Form submissions request follow-up and are not confirmed appointments.`,
    changeFrequency: "monthly",
    priority: 0.8,
  },
  {
    path: "/payment-options",
    title: "Payment Options",
    description: `Information about estimates, planned payment options, and paying over time with Affirm at ${practice.name}.`,
    changeFrequency: "monthly",
    priority: 0.6,
  },
  {
    path: "/privacy",
    title: "Privacy Policy",
    description:
      `Read how ${practice.name} handles information submitted through the public website while the practice prepares to open.`,
    changeFrequency: "yearly",
    priority: 0.3,
  },
  {
    path: "/terms",
    title: "Terms",
    description:
      `Read the public website terms for ${practice.name}, including limits around launch timing, emergency monitoring, and appointment requests.`,
    changeFrequency: "yearly",
    priority: 0.3,
  },
] as const satisfies readonly PublicRouteMetadata[];

/** Main menu, in order. The footer shows the same pages plus Payment Options. */
export const mainMenu = [
  { label: "Home", href: "/" },
  { label: "The Experience", href: "/experience" },
  { label: "Services", href: "/services" },
  { label: "About Us", href: "/about" },
  { label: "Contact", href: "/contact" },
] as const satisfies readonly { label: string; href: PublicRoutePath }[];
export const footerMenu = [
  ...mainMenu.filter((link) => link.href !== "/"),
  { label: "Payment Options", href: "/payment-options" },
] as const satisfies readonly { label: string; href: PublicRoutePath }[];

export type PublicRoutePath = (typeof publicRoutes)[number]["path"];

export function absolutePublicUrl(path: string) {
  return `${publicSiteOrigin}${path}`;
}

function getWebPageStructuredData(route: PublicRouteMetadata): JsonLdObject {
  return {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: route.title,
    description: route.description,
    url: absolutePublicUrl(route.path),
    isPartOf: {
      "@type": "WebSite",
      name: practice.name,
      url: publicSiteOrigin,
    },
  };
}

function getPracticeStructuredData(): JsonLdObject {
  return {
    "@context": "https://schema.org",
    "@type": "VeterinaryCare",
    name: practice.name,
    url: publicSiteOrigin,
    image: defaultOgImageUrl,
    description: publicRoutes[0].description,
    ...(practice.phone ? { telephone: practice.phone } : {}),
    ...(practice.email ? { email: practice.email } : {}),
    address: {
      "@type": "PostalAddress",
      streetAddress: practice.address.street,
      addressLocality: practice.address.city,
      addressRegion: practice.address.state,
      postalCode: practice.address.postalCode,
      addressCountry: "US",
    },
    areaServed: {
      "@type": "City",
      name: `${practice.address.city}, ${practice.address.state}`,
    },
  };
}

export function getPublicRouteMetadata(path: PublicRoutePath): PageSeoMetadata {
  const route = publicRoutes.find((candidate) => candidate.path === path);

  if (!route) {
    throw new Error(`Missing public route metadata for ${path}`);
  }

  return {
    title: route.title,
    description: route.description,
    path: route.path,
    image: defaultOgImageUrl,
    structuredData: [getPracticeStructuredData(), getWebPageStructuredData(route)],
  };
}
