import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hub/contexts/auth-context";
import { readDue, readLedger, readPaymentSetup } from "./api";

/** The server works out what is due. The ledger and payment setup are read for history and how to pay. */
async function loadDue() {
  const due = await readDue();
  const year = Number(due.today.slice(0, 4));
  const [ledgers, setup] = await Promise.all([Promise.all([year - 1, year, year + 1].map(readLedger)), readPaymentSetup()]);
  return { today: due.today, due, setup, deposits: ledgers.flatMap((l) => l.deposits), filings: ledgers.flatMap((l) => l.filings) };
}

export function useDue() {
  const user = useAuth().session?.user.id;
  return useQuery({ queryKey: ["workforce", "payroll-due", user], queryFn: loadDue, enabled: Boolean(user) });
}
