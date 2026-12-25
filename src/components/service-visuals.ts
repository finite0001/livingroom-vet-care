import { Activity, Dog, FlaskConical, Heart, Scissors, Syringe, Zap, type LucideIcon } from "lucide-react";
import type { ServicePath } from "@/config/services";
import diagnosticsImage from "@/assets/service-diagnostics.jpg";
import illnessImage from "@/assets/experience-vet-floor.jpg";
import laserImage from "@/assets/service-laser.jpg";
import seniorImage from "@/assets/service-senior.jpg";
import surgeryImage from "@/assets/service-surgery.jpg";
import vaccinationsImage from "@/assets/service-vaccinations.jpg";
import wellnessImage from "@/assets/service-wellness.jpg";

interface ServiceVisual {
  icon: LucideIcon;
  image: string;
}

/** One icon and photo per service, wherever it appears. */
export const serviceVisuals: Record<ServicePath, ServiceVisual> = {
  "/services/wellness": { icon: Heart, image: wellnessImage },
  "/services/senior-care": { icon: Dog, image: seniorImage },
  "/services/illness-care": { icon: Activity, image: illnessImage },
  "/services/diagnostics": { icon: FlaskConical, image: diagnosticsImage },
  "/services/surgery": { icon: Scissors, image: surgeryImage },
  "/services/laser-therapy": { icon: Zap, image: laserImage },
  "/services/vaccinations": { icon: Syringe, image: vaccinationsImage },
};
