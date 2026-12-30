// One-time setup checklists, as data. Items with the longest waits come first.
// Two variants: a brand-new employer, and an existing employer adding a location.

export type SetupVariant = "NEW_EMPLOYER" | "EXISTING_EMPLOYER_NEW_LOCATION";

export interface SetupItem {
  id: string;
  title: string;
  why: string;
  where: string;
  /** How long to allow, in plain words. */
  allow: string;
  /** Rough waiting time in days, used only for ordering. */
  waitDays: number;
  /** True when every other item depends on this one. Listed before anything else. */
  doFirst?: boolean;
  /** True when something arrives by post or needs outside approval. */
  hasMailedCodeOrWait: boolean;
  source: string;
  notConfirmed?: string;
}

export interface SetupChecklist {
  variant: SetupVariant;
  asOf: string;
  items: SetupItem[];
}

const P15 = "https://www.irs.gov/pub/irs-pdf/p15.pdf";

const NEW_EMPLOYER: SetupItem[] = [
  {
    id: "ein",
    title: "Get a federal Employer Identification Number (EIN)",
    why: "Every other registration asks for it.",
    where: "https://www.irs.gov/businesses/small-businesses-self-employed/get-an-employer-identification-number",
    allow: "Same day online. Do this first.",
    waitDays: 0, hasMailedCodeOrWait: false, doFirst: true,
    source: "IRS EIN page",
  },
  {
    id: "ssa-bso",
    title: "Register the business with Social Security Business Services Online",
    why: "Needed to send W-2s in January. An officer must register and a code comes by post.",
    where: "https://www.ssa.gov/bso/bsowelcome.htm",
    allow: "Start months ahead. No later than September for January filing.",
    waitDays: 60, hasMailedCodeOrWait: true,
    source: "https://www.ssa.gov/employer/bsoregug.pdf",
  },
  {
    id: "iris-tcc",
    title: "Apply for an IRS IRIS code (TCC) for Form 1099-NEC",
    why: "Needed to send 1099s to the IRS online. Only if the business pays contractors.",
    where: "https://www.irs.gov/tax-professionals/iris-application-for-tcc",
    allow: "Allow 45 business days or more.",
    waitDays: 65, hasMailedCodeOrWait: true,
    source: "IRS Publication 5717; Social Security EFW2 specification for 2026",
  },
  {
    id: "94x-pin",
    title: "Apply for a Form 94x online signature PIN (only if e-filing Forms 941 and 940)",
    why: "Lets an owner or officer sign e-filed returns. Not needed for paper returns.",
    where: "Inside the IRS-approved e-file software you choose",
    allow: "Allow 45 days before the first Form 941 is due.",
    waitDays: 45, hasMailedCodeOrWait: true,
    source: "https://www.irs.gov/businesses/small-businesses-self-employed/using-a-form-94x-online-signature-pin-to-e-file-employment-tax-forms",
  },
  {
    id: "eftps",
    title: "Activate EFTPS for federal tax payments",
    why: "Federal payroll tax deposits must be electronic. A PIN comes by post.",
    where: "https://www.eftps.gov",
    allow: "Allow 2 weeks. Must be working before the first deposit.",
    waitDays: 14, hasMailedCodeOrWait: true,
    source: `${P15} (section 11)`,
  },
  {
    id: "co-withholding",
    title: "Open a Colorado wage withholding account",
    why: "Gives the 8-digit Colorado Account Number used to pay state withholding and on W-2s. The state also assigns how often to pay.",
    where: "MyBizColorado (https://mybiz.colorado.gov) or form CR 0100",
    allow: "Before the first payday.",
    waitDays: 14, hasMailedCodeOrWait: true,
    source: "https://tax.colorado.gov/withholding-accounts",
    notConfirmed: "How long the account number takes to arrive.",
  },
  {
    id: "co-unemployment",
    title: "Open a Colorado unemployment insurance account",
    why: "Gives the employer account number and the premium rates (base, support surcharge, solvency surcharge) for quarterly reports.",
    where: "MyBizColorado, then MyUI Employer+",
    allow: "Before the first payday.",
    waitDays: 14, hasMailedCodeOrWait: true,
    source: "https://cdle.colorado.gov/employers/recruiting-hiring/new-employer-checklist",
    notConfirmed: "How long the account number and rate notice take to arrive.",
  },
  {
    id: "co-famli",
    title: "Register with Colorado FAMLI and report the employee count",
    why: "Premiums are due every quarter from the first payday. The employee count decides whether the employer share is owed.",
    where: "My FAMLI+ Employer (https://famli.colorado.gov/employers)",
    allow: "Before the first payday.",
    waitDays: 7, hasMailedCodeOrWait: false,
    source: "https://famli.colorado.gov/employers",
    notConfirmed: "How a first-year employer's count is treated. Confirm at registration.",
  },
  {
    id: "bank-debits",
    title: "Tell the bank to allow tax agency debits",
    why: "A debit block will bounce tax payments. Colorado Department of Revenue debits use company ID D846000537.",
    where: "The business bank",
    allow: "Before the first payment.",
    waitDays: 7, hasMailedCodeOrWait: false,
    source: "https://tax.colorado.gov/sites/default/files/documents/DR5785_2025.pdf",
  },
  {
    id: "workers-comp",
    title: "Buy workers' compensation insurance",
    why: "Required in Colorado with one or more employees.",
    where: "An insurance carrier or broker",
    allow: "In force before the first day of work.",
    waitDays: 7, hasMailedCodeOrWait: false,
    source: "https://cdle.colorado.gov/dwc/employers",
  },
  {
    id: "co-submitter-access",
    title: "Request Colorado withholding submitter access",
    why: "Needed to upload W-2s to Colorado in January.",
    where: "Revenue Online",
    allow: "At least 5 days before the first upload.",
    waitDays: 5, hasMailedCodeOrWait: true,
    source: "https://tax.colorado.gov/submit-withholding-statements",
  },
  {
    id: "employee-forms",
    title: "Collect Form W-4, Colorado form DR 0004 (optional) and Form I-9 from each employee",
    why: "Sets tax withholding and proves the right to work. Without a W-4, withhold as single with no adjustments.",
    where: "https://www.irs.gov/forms-pubs/about-form-w-4 ; https://tax.colorado.gov/sites/default/files/2026-11/DR0004_2027.pdf ; https://www.uscis.gov/i-9",
    allow: "W-4 before the first paycheck. I-9 section 1 by the first day, section 2 within 3 business days.",
    waitDays: 0, hasMailedCodeOrWait: false,
    source: `${P15} (section 9); https://www.uscis.gov/i-9`,
  },
  {
    id: "new-hire-report",
    title: "Report each new hire to Colorado",
    why: "State law. Also covers rehires after 60 days and contractors.",
    where: "https://newhire.state.co.us",
    allow: "Within 20 days of the first paid work.",
    waitDays: 0, hasMailedCodeOrWait: false,
    source: "https://childsupport.colorado.gov/new-hire-reporting",
  },
  {
    id: "contractor-w9",
    title: "Collect Form W-9 from each contractor before paying them",
    why: "Needed for Form 1099-NEC. Without a tax ID, 24% must be withheld.",
    where: "https://www.irs.gov/forms-pubs/about-form-w-9",
    allow: "Before the first payment.",
    waitDays: 0, hasMailedCodeOrWait: false,
    source: `${P15}`,
  },
  {
    id: "denver-opt",
    title: "Only if staff work in Denver: register for the Denver occupational privilege tax",
    why: "Denver charges a monthly head tax when an employee earns $500 or more in a month for work done in Denver.",
    where: "Denver eBiz Tax Center (https://www.denvergov.org/ebiztax)",
    allow: "Before the first Denver work.",
    waitDays: 7, hasMailedCodeOrWait: false,
    source: "Denver Tax Guide Topic 61 (denvergov.org)",
    notConfirmed: "2027 rates. The 2026 guide was used.",
  },
  {
    id: "notices",
    title: "Post and hand out the required notices",
    why: "Colorado requires the FAMLI notice, the pay-day notice, the wage order poster and a yearly tax credit notice (DR 0995). Boulder requires its minimum wage poster.",
    where: "https://cdle.colorado.gov/posters ; https://famli.colorado.gov/resources/famli-toolkit",
    allow: "By the first day of work.",
    waitDays: 0, hasMailedCodeOrWait: false,
    source: "https://cdle.colorado.gov/posters",
  },
];

const EXISTING_OVERRIDES: Record<string, Partial<SetupItem> | null> = {
  "ein": {
    title: "Confirm which company and EIN will pay the new location's staff",
    why: "Deposit schedules, state accounts and rates all follow the EIN. A new EIN means starting as a new employer.",
    where: "The owner and the accountant",
    allow: "Decide first. Everything else depends on it.",
  },
  "eftps": {
    title: "Confirm the federal deposit schedule and EFTPS login",
    why: "An existing employer may already be a semiweekly depositor. The schedule comes from the IRS lookback rule or a past $100,000 day, not from the new location.",
    where: "The latest Form 941 (line 16) and https://www.eftps.gov",
    allow: "Before the first payday at the new location.",
    waitDays: 0, hasMailedCodeOrWait: false,
  },
  "ssa-bso": {
    title: "Confirm the Social Security Business Services Online login still works",
    why: "Sign-in rules changed in November 2026. An officer may need to register the business again and wait for a mailed code.",
  },
  "iris-tcc": {
    title: "Confirm the IRS IRIS code (TCC) is active",
    why: "The old FIRE system is closed. An unused code is deleted after 3 years.",
  },
  "94x-pin": {
    title: "Confirm who signs e-filed Forms 941 and 940",
    why: "If the signer changes, a new signature PIN takes about 45 days.",
  },
  "co-withholding": {
    title: "Confirm the Colorado withholding account and its filing frequency",
    why: "The state assigns quarterly, monthly or weekly. Use the assigned frequency, and add the new location if the account needs it.",
    where: "Revenue Online",
    waitDays: 0, hasMailedCodeOrWait: false,
    notConfirmed: "Whether a second location must be added to an existing withholding account.",
  },
  "co-unemployment": {
    title: "Confirm the Colorado unemployment account and this year's rate notice",
    why: "Enter the base rate, support surcharge and solvency surcharge from the notice. Ask whether the new location needs its own reporting unit number.",
    where: "MyUI Employer+",
    waitDays: 0, hasMailedCodeOrWait: false,
    notConfirmed: "When a separate reporting unit number is required.",
  },
  "co-famli": {
    title: "Update the Colorado FAMLI employee count",
    why: "At 10 or more employees the employer share is owed too. The count covers all locations.",
    where: "My FAMLI+ Employer",
  },
  "workers-comp": {
    title: "Add the new location and staff to the workers' compensation policy",
    why: "The policy must cover every location and job type.",
  },
  "co-submitter-access": {
    title: "Confirm Colorado withholding submitter access",
    why: "Needed to upload W-2s to Colorado in January.",
    waitDays: 0, hasMailedCodeOrWait: false,
  },
};

function order(items: SetupItem[]): SetupItem[] {
  // What everything depends on first, then longest wait first; ties keep their written order.
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) =>
      Number(b.item.doFirst ?? false) - Number(a.item.doFirst ?? false) ||
      b.item.waitDays - a.item.waitDays || a.index - b.index
    )
    .map((x) => x.item);
}

/** The setup checklist for the kind of employer. Checked against sources on the date in `asOf`. */
export function setupChecklist(variant: SetupVariant): SetupChecklist {
  const asOf = "2026-12-29";
  if (variant === "NEW_EMPLOYER") {
    return { variant, asOf, items: order(NEW_EMPLOYER.map((i) => ({ ...i }))) };
  }
  if (variant === "EXISTING_EMPLOYER_NEW_LOCATION") {
    const items = NEW_EMPLOYER.map((i) => ({ ...i, ...(EXISTING_OVERRIDES[i.id] ?? {}) }));
    return { variant, asOf, items: order(items) };
  }
  throw new Error(`Unknown setup checklist: "${variant}".`);
}
