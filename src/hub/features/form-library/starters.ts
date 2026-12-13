import type { SectionKind } from "./model.ts";

interface Starter { kind: SectionKind; title: string; body: string }

// Writing aids only. No live terms, assignments, authorizations or fees are created here.
export const starters: readonly Starter[] = [
  {
    kind: "consent", title: "Routine care",
    body: "I am the owner of the pet named here or have permission to make this decision for the owner. I authorize The Living Room Vet to provide the service named on this form for this pet. The team explained why it is recommended, what to expect and what could happen if I wait. I had a chance to ask questions.",
  },
  {
    kind: "consent", title: "Lab work and imaging",
    body: "I approve the test named here and the sample collection or imaging method we discussed. I understand why the test was recommended and how I will get the results. Please ask me before adding a test, repeating a test for another fee or using sedation that I have not already approved.",
  },
  {
    kind: "consent", title: "Nonsurgical sedation",
    body: "I agree to sedation for the purpose discussed with the veterinarian. I understand why sedation is being offered, what other options we discussed and what to expect during recovery. I understand that my pet’s response may differ from what we expect. I have discussed my pet’s specific risks and the plan if sedation is insufficient.",
  },
  {
    kind: "consent", title: "Anesthesia and surgery",
    body: "I authorize the procedure identified for my pet and the anesthesia we discussed. The veterinarian explained the expected benefit, alternatives and risks, including bleeding, infection, a serious reaction to anesthesia or death. I understand that complications may require additional care. I had time to ask questions and understand the answers.",
  },
  {
    kind: "consent", title: "Dental care",
    body: "I agree to the dental work identified in the plan for my pet. I understand that the exam or X-rays may reveal a problem we could not see earlier. Please ask me before removing any tooth or performing oral surgery beyond the work I already approved.",
  },
  {
    kind: "consent", title: "Teleconsultation",
    body: "I agree to a remote visit for this pet. I understand what the veterinarian can assess remotely and when an in-person exam may be needed. I know how to reach the practice if the connection fails.",
  },
  {
    kind: "consent", title: "Euthanasia",
    body: "I am this pet’s owner or have the owner’s permission to make this decision. I have confirmed with the veterinarian which pet we are discussing. We have talked about my pet’s condition, the options available and what will happen during euthanasia. I have had time to ask questions.\n\nI understand that euthanasia will end my pet’s life and cannot be reversed. I ask the veterinarian at The Living Room Vet to perform euthanasia for the pet named on this form. I understand that I can ask the team to pause or stop before the procedure begins.",
  },
  {
    kind: "liability", title: "Acknowledgment of risks",
    body: "The veterinarian explained the risks specific to my pet, the expected benefits and my other options. I had a chance to ask questions. I understand that complications can occur even with appropriate care and that no one can promise a particular result.",
  },
  {
    kind: "waiver", title: "Specific risks for legal review",
    body: "For the procedure named here, I agree not to hold The Living Room Vet responsible solely because a risk we discussed occurs despite appropriate care. I keep my right to bring a claim for negligence or misconduct.",
  },
];
