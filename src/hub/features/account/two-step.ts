/** Where two-step sign-in is turned on, and how a screen knows the server asked for it. */
export const twoStepHelp = {
  path: "/hub/account/two-step",
  label: "Turn on two-step sign-in",
  /** Database refusal "Two-step sign-in required", server function code TWO_STEP_NEEDED. */
  needed: (text: string) => /two-step sign-in|TWO_STEP_(NEEDED|REQUIRED)/i.test(text),
} as const;
