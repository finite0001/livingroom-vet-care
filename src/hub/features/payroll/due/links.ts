import { twoStepHelp } from "../../account/two-step.ts";

/** Where these screens send people. One place, so a moved page is a one-line change. */
export const paths = {
  due: "/hub/team/payroll/due",
  filings: "/hub/team/payroll/filings",
  books: "/hub/team/payroll/books",
  accountant: "/hub/team/payroll/accountant",
  access: "/hub/team/payroll/accountant-access",
  payroll: "/hub/team/payroll",
  setup: "/hub/team/payroll/setup",
} as const;
export const twoStepPath = twoStepHelp.path;
export const needsTwoStep = (message: string) => /two-step/i.test(message);
