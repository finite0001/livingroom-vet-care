import { errorText } from "../errors";
import { useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { Credits } from "./Credits";
import { History } from "./History";
import { paths } from "./links";
import { groupDue, type DueItem } from "./model";
import { PayTax } from "./PayTax";
import type { PaymentSetup } from "./reads";
import { useDue } from "./use-due";

interface GroupProps {
  title: string;
  items: DueItem[];
  setup: PaymentSetup;
  today: string;
  openKey: string;
  toggle: (key: string) => void;
}
function Group({ title, items, setup, today, openKey, toggle }: GroupProps) {
  if (items.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="font-display text-lg">{title}</h2>
      <ul className="space-y-2">
        {items.map((item) => (
          <li key={item.key} className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 flex-[1_1_16rem] text-sm">{item.sentence}</p>
              {item.type === "PAY" ? (
                <Button type="button" variant={openKey === item.key ? "outline" : "default"} aria-expanded={openKey === item.key} onClick={() => toggle(item.key)}>
                  {openKey === item.key ? "Close" : "Pay"}
                </Button>
              ) : (
                <Button asChild variant="outline">
                  <Link to={`${paths.filings}?return=${encodeURIComponent(item.key)}`}>See figures</Link>
                </Button>
              )}
            </div>
            {item.type === "PAY" && openKey === item.key && <PayTax item={item} setup={setup} today={today} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** For pay managers. */
export default function DuePage() {
  const query = useDue();
  const [openKey, setOpenKey] = useState("");
  const data = query.data;
  const groups = data && groupDue([...data.due.payments, ...data.due.filings], data.today);
  const shared = data && { setup: data.setup, today: data.today, openKey, toggle: (key: string) => setOpenKey(openKey === key ? "" : key) };
  return (
    <PageShell>
      <PageHeader title="What's due" description="Taxes to pay and returns to file, most urgent first." />
      {query.isPending ? (
        <LoadingState label="Loading what is due…" />
      ) : query.isError || !data || !groups || !shared ? (
        <LoadErrorState label="What is due" detail={errorText(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <div className="space-y-4">
        {/* Above the tabs, so tax with no date yet is never out of sight. */}
        {data.due.problems.map((p) => (
          <p key={p.message} className="rounded-lg border border-warning bg-card p-3 text-sm">
            {p.message}{" "}
            {p.setup && <Button asChild variant="outline"><Link to={p.message.includes("Form 945") ? `${paths.setup}?step=choices&form945=1` : paths.setup}>Open payroll setup</Link></Button>}
          </p>
        ))}
        <Tabs defaultValue="due">
          <TabsList>
            <TabsTrigger value="due">To do</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>
          <TabsContent value="due" className="space-y-5">
            {groups.overdue.length + groups.soon.length + groups.later.length === 0 && data.due.problems.length === 0 && (
              <EmptyState icon={CheckCircle2} title="Nothing is due" description="Payments and returns appear here after a pay run." />
            )}
            <Credits credits={data.due.credits} />
            <Group title="Overdue" items={groups.overdue} {...shared} />
            <Group title="Next 14 days" items={groups.soon} {...shared} />
            <Group title="Later" items={groups.later} {...shared} />
          </TabsContent>
          <TabsContent value="history">
            <History deposits={data.deposits} filings={data.filings} />
          </TabsContent>
        </Tabs>
        </div>
      )}
    </PageShell>
  );
}
