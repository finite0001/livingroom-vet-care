import { practice, targetWindowInSentence, type PracticeSettings } from "./practice.ts";

/**
 * What the practice says it plans to do. Each statement is written once here and
 * reused on every page. The practice's veterinarian confirms these before launch.
 * Keep them as plans: no results, guarantees, credentials or numbers.
 */
export const carePlans = {
  stay: "We plan to invite you to stay with your pet for every exam, whenever it's safe. Surgery and X-rays are the exceptions.",
  referrals: "We're still finalizing how we'll refer pets for specialty care.",
  titer: "We plan to offer titer tests for vaccines other than rabies. A titer does not replace a rabies vaccine.",
} as const;

/** Plans that name the emergency instructions or an opening date, so they follow Clinic settings. */
export function getDatedCarePlans(settings: PracticeSettings = practice) {
  const stage = (mode: "clinic" | "housecall") => settings.launchStages.find((item) => item.serviceMode === mode);
  const housecalls = stage("housecall");
  const laterHousecalls =
    housecalls?.status === "planned" ? ` Other housecalls will follow later, planned for ${targetWindowInSentence(housecalls.targetWindow)}.` : "";
  const whenClinicOpens = stage("clinic")?.status === "open" ? "During opening hours" : "Once our clinic opens, and only during opening hours";
  return {
    emergency: `${settings.emergencyInstructions} ${whenClinicOpens}, we plan to stabilize pets in an emergency. We will not be a 24-hour emergency hospital.`,
    endOfLife: `We plan to offer in-home euthanasia before our other housecalls begin. It isn't available yet.${laterHousecalls}`,
  };
}
