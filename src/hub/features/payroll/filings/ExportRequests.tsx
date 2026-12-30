import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { call } from "../due/api";
import { niceMoment } from "../due/dates";
import { errorText } from "../errors";

const schema = z.array(
  z.object({
    id: z.string(),
    kind: z.string(),
    period: z.string(),
    draft: z.boolean(),
    requested_by: z.string().nullable(),
    requested_at: z.string(),
    status: z.enum(["WAITING", "APPROVED", "REJECTED", "EXPIRED", "USED"]),
    decided_by: z.string().nullable(),
    decided_at: z.string().nullable(),
    note: z.string().nullable(),
    expires_at: z.string().nullable(),
  }),
);
export type ExportRequest = z.infer<typeof schema>[number];

/** The requests made for this one file, newest first. */
export function useExportRequests(kind: string, period: string) {
  return useQuery({
    queryKey: ["workforce", "payroll-filings", "export-requests"],
    queryFn: async () => schema.parse(await call("payroll_export_requests_read")),
    select: (all) => all.filter((r) => r.kind === kind && r.period === period).sort((a, b) => b.requested_at.localeCompare(a.requested_at)),
    retry: false,
  });
}

const when = (value: string | null) => (value ? niceMoment(value) : "");
const words: Record<ExportRequest["status"], (r: ExportRequest) => string> = {
  WAITING: (r) => `Waiting for a second person. Asked by ${r.requested_by ?? "a pay manager"} on ${when(r.requested_at)}.`,
  APPROVED: (r) => `Approved by ${r.decided_by ?? "a second person"}. Download it before ${when(r.expires_at)}.`,
  USED: (r) => `Used: the file was downloaded. Approved by ${r.decided_by ?? "a second person"}.`,
  REJECTED: (r) => `Refused by ${r.decided_by ?? "a second person"}${r.note ? `: ${r.note}` : "."}`,
  EXPIRED: (r) => `The approval ran out ${when(r.expires_at)}. Ask again.`,
};

export function ExportRequests({ requests }: { requests: ReturnType<typeof useExportRequests> }) {
  if (requests.error) return <p className="text-sm text-muted-foreground">Earlier requests could not be shown: {errorText(requests.error)}</p>;
  if (!requests.data?.length) return null;
  return (
    <ul aria-label="Requests for this file" className="space-y-1 text-sm">
      {requests.data.slice(0, 5).map((r) => (
        <li key={r.id} className="rounded-lg border p-2">
          {r.draft ? "Practice draft. " : ""}
          {words[r.status](r)}
        </li>
      ))}
    </ul>
  );
}
