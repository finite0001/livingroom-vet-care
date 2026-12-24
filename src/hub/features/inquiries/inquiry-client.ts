import type { ClientFormValues } from "../../components/clients/client-form";

interface InquiryContact {
  name: string;
  email: string;
  phone?: string | null;
}

/** Starting values for the new-client form. Staff review them before saving. */
export function inquiryClientValues({ name, email, phone }: InquiryContact): Partial<ClientFormValues> {
  const words = name.trim().split(/\s+/);
  const last = words.length > 1 ? words.pop()! : "";
  const digits = phone?.replace(/\D/g, "") ?? "";
  // The form needs a country code, and website visitors rarely type one.
  const local = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  const typed = phone?.trim() ?? "";
  return {
    first_name: words.join(" "),
    last_name: last,
    primary_email: email.trim(),
    primary_phone: !typed.startsWith("+") && local.length === 10
      ? `+1 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`
      : typed,
  };
}
