import { todayInDenver } from "./model";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { call } from "@/hub/features/workforce/leave-api";
import {
  bankSchema, contractorsSchema, deductionsSchema, employerSchema, filingSchema, mappingSchema, meSchema, noticesSchema, numbersSchema,
  paymentSetupSchema, safetySchema, denverOtherSchema, registrationsSchema, secondPeopleSchema, sensitiveResultSchema, splitSchema, staffInfoListSchema, taxListSchema, taxReadSchema,
} from "./model";

const read = <S extends z.ZodTypeAny>(schema: S, name: string, args?: Record<string, unknown>) => async (): Promise<z.output<S>> => schema.parse(await call(name, args));

export const readMe = read(meSchema, "payroll_read");
export const readEmployer = read(employerSchema, "payroll_employer_read");
export const readFiling = read(filingSchema, "payroll_employer_filing_read");
export const readSafety = read(safetySchema, "payroll_safety_read");
export const readPaymentSetup = read(paymentSetupSchema, "payroll_payment_setup_read");
export const readMapping = read(mappingSchema, "payroll_accounting_mapping_read");
export const readStaffInfo = read(staffInfoListSchema, "payroll_staff_info_read");
export const readTaxList = read(taxListSchema, "payroll_tax_profiles_read");
export const readTax = (staff: string) => read(taxReadSchema, "payroll_tax_profile_read", { p_staff: staff });
export const readNumbers = (staff: string | null) => read(numbersSchema, "payroll_sensitive_read", { p_staff: staff });
export const readBanks = (staff: string | null) => read(bankSchema, "payroll_bank_accounts_read", { p_staff: staff });
export const readSplits = (staff: string | null) => read(splitSchema, "payroll_pay_split_read", { p_staff: staff });
export const readNotices = read(noticesSchema, "payroll_notices_read");
export const readDeductions = (staff: string | null) => read(deductionsSchema, "payroll_deductions_read", { p_staff: staff });
export const readContractors = read(contractorsSchema, "payroll_contractors_read");
export const readDenverOther = (staff: string) => read(denverOtherSchema, "payroll_denver_other_employer_read", { p_staff: staff });
export const readRegistrations = read(registrationsSchema, "payroll_setup_registrations_read");
/** Who can approve something: `about` is whose pay it is, `run` a payroll. The caller is never in the list. */
export const readSecondPeople = (about: string | null, run: string | null = null) => read(secondPeopleSchema, "payroll_second_people_read", { p_first: null, p_about: about, p_run: run });

const paydaysSchema = z.object({ periods: z.array(z.object({ payday: z.string().nullish() })).optional() });
/** The next payday on the calendar, or null when none is set. Deductions are judged by it, as the calculation does. */
export const readNextPayday = async () => {
  const today = todayInDenver();
  return paydaysSchema.parse(await call("payroll_read", {})).periods?.flatMap((p) => (p.payday && p.payday >= today ? [p.payday] : [])).sort()[0] ?? null;
};

/** Every save. A refusal is thrown with the database's own sentence. */
export const save = (name: string, args: Record<string, unknown>) => call(name, args);

export type SensitiveEntry =
  | { kind: "SSN"; ssn: string }
  | { kind: "EIN"; ein: string }
  | { kind: "BANK"; routingNumber: string; accountNumber: string; accountNumberAgain: string; accountType: string; holder: "CONSUMER" | "BUSINESS" };

/** The only way a Social Security, employer or bank number leaves this browser. Never cached, logged or stored here. */
export async function sendSensitive(requestId: string, staffId: string, entry: SensitiveEntry) {
  const { data, error } = await supabase.functions.invoke("payroll-sensitive", { body: { requestId, staffId, ...entry } });
  if (error) {
    const answer = (error as { context?: unknown }).context;
    const body = answer instanceof Response ? await answer.json().catch(() => null) : null;
    const message = z.object({ error: z.string() }).safeParse(body);
    throw new Error(message.success ? message.data.error : "The number was not saved. Check the connection and try again.");
  }
  return sensitiveResultSchema.parse(data);
}
