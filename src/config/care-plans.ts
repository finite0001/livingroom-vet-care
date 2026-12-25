import { practice, targetWindowInSentence, type PracticeSettings } from "./practice.ts";

/**
 * What the practice says it plans to do. Each statement is written once here and
 * reused on every page. The practice's veterinarian confirms these before launch.
 * Keep them as plans: no results, guarantees, credentials or numbers.
 */
export const carePlans = {
  arrival: "We're planning a clinic with no shared waiting area, and separate entrances for cats and dogs.",
  privateRooms: "We're designing the clinic so most pets can go straight to a private room.",
  stay: "We plan to invite you to stay with your pet for every exam, whenever it's safe. Surgery and X-rays are the exceptions.",
  handling: "We plan to use low-stress handling methods.",
  estimate: "We plan to give you a written estimate for anything beyond an exam.",
  referrals: "We're still finalizing how we'll refer pets for specialty care.",
  diagnostics: "We plan to have an in-house lab, digital X-rays and ultrasound working when the clinic opens.",
  monitoring: "Our plan is to have a trained team member who does nothing but monitor your pet throughout anesthesia.",
  anesthesiaRisk: "All anesthesia carries some risk. We'll talk through your pet's risks and our monitoring plan before any procedure.",
  testsAndFluids: "We'll talk through which tests and fluids your pet needs.",
  painControl: "We plan to combine pain-control methods when that suits your pet.",
  laserEvidence: "Small studies suggest laser therapy may ease arthritis pain in some dogs. Evidence for other uses is limited, and it doesn't suit every pet.",
  laserRisk: "Side effects such as skin irritation or burns have been reported. We'll check whether laser is suitable for your pet.",
  rabies: "We'll follow local rabies rules and tell you when your pet is due.",
  titer: "We plan to offer titer tests for vaccines other than rabies. A titer does not replace a rabies vaccine.",
  leptospirosis: "Ask us whether your dog needs it.",
  seniorChecks: "Many senior pets benefit from a check twice a year.",
  earlyCare: "Regular care can help find problems early.",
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
