import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { call } from "../../workforce/leave-api";
import { shortDay } from "../model";
import { ROUTES } from "./model";

const runs = z.array(z.object({ id: z.string(), kind: z.string(), payday: z.string().nullable(), approved: z.boolean() }));
const paid = z.object({ run: z.object({ content: z.object({ request: z.object({ contractors: z.array(z.object({ displayName: z.string() })) }) }) }) });

async function find(name: string, payday: string) {
  const all = runs.parse(await call("payroll_special_read", { p_year: Number(payday.slice(0, 4)) }));
  const sameDay = all.filter((r) => r.kind === "US_CONTRACTOR" && r.approved && r.payday === payday);
  if (sameDay.length < 2) return sameDay;
  const theirs = await Promise.all(sameDay.map(async (r) => paid.parse(await call("payroll_approval_read", { p_run: r.id })).run.content.request.contractors.some((c) => c.displayName === name)));
  return sameDay.filter((_, i) => theirs[i]);
}

/** A way to the later payroll, so it can be cancelled and made again after this one. */
export function LaterRun({ name, payday }: { name: string; payday: string }) {
  const query = useQuery({ queryKey: ["workforce", "later-run", name, payday], queryFn: () => find(name, payday) });
  if (query.isError) return <p>The later payroll could not be looked up. It is the contractor payment with payday {shortDay(payday)}.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {query.data?.map((r) => (
        <Button key={r.id} asChild variant="outline">
          <Link to={`${ROUTES.run(r.id)}?reverse=1`}>
            Open the {shortDay(payday)} payroll to reverse it
          </Link>
        </Button>
      ))}
    </div>
  );
}
