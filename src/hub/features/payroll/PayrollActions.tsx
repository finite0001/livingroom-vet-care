import { Link } from "react-router-dom";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useClinicDetails } from "@/shared/clinic-details-store";
import {
  readBanks, readDeductions, readNextPayday, readEmployer, readFiling, readMapping, readNumbers, readPaymentSetup, readSafety, readSplits, readStaffInfo, readTaxList,
} from "./setup/api";
import { clinicFacts } from "./setup/EmployerSteps";
import { useRead } from "./setup/fields";
import { checklist, peopleNotReady } from "./setup/model";

const root = "/hub/team/payroll";
/** Everything that is not the regular pay run, behind one button. */
const more: [string, string][] = [
  ["due", "What's due"],
  ["more", "Extra, final or contractor pay"],
  ["people-setup", "People's pay details"],
  ["contractors", "Contractors"],
  ["filings", "Filings"],
  ["books", "Books"],
  ["accountant-access", "Accountant access"],
  ["accountant", "Accountant's view"],
  ["paystubs", "My paystubs"],
  ["my-details", "My pay details"],
];

/** True only when every read arrived and something on the setup checklist is still open. */
function useSetupOpen() {
  const clinic = useClinicDetails();
  const filing = useRead("filing", readFiling);
  const employer = useRead("employer", readEmployer);
  const payment = useRead("payment", readPaymentSetup);
  const safety = useRead("safety", readSafety);
  const mapping = useRead("mapping", readMapping);
  const people = useRead("tax-list", readTaxList);
  const info = useRead("staff-info", readStaffInfo);
  const numbers = useRead("numbers", readNumbers(null));
  const banks = useRead("banks", readBanks(null));
  const deductions = useRead("deductions", readDeductions(null));
  const nextPayday = useRead("next-payday", readNextPayday);
  const splits = useRead("splits", readSplits(null));
  if (!filing.data || !employer.data || !payment.data || !safety.data || !mapping.data || !people.data || !info.data || !numbers.data || !banks.data || !deductions.data || !splits.data) return false;
  return checklist({
    clinic: clinicFacts(clinic),
    filing: filing.data, employer: employer.data, payment: payment.data, safety: safety.data,
    mappingVersion: mapping.data.version,
    peopleNotReady: peopleNotReady(info.data, people.data, numbers.data, deductions.data, nextPayday.data ?? null),
    waiting: banks.data.filter((b) => b.status === "UNCONFIRMED").length + deductions.data.filter((d) => d.status === "WAITING").length + splits.data.filter((s) => s.status === "UNCONFIRMED").length,
    // "Check this" is a reminder that never closes, so it does not count.
  }).some((row) => row.state === "NEEDS_SETUP" || row.state === "WAITING");
}

export function PayrollActions() {
  const open = useSetupOpen();
  return (
    <>
      <Button asChild variant={open ? "default" : "ghost"}>
        <Link to={`${root}/setup`}>{open ? "Finish payroll setup" : "Setup"}</Link>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">
            More pay options <ChevronDown aria-hidden className="ml-1 h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {more.map(([path, label]) => (
            <DropdownMenuItem key={path} asChild>
              <Link to={`${root}/${path}`}>{label}</Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
