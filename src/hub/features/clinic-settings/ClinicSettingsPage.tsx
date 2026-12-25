import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { SectionCard } from "@/hub/components/shared/SectionCard";
import { useAuth } from "@/hub/contexts/auth-context";
import { isAdministrator } from "@/hub/lib/roles";
import { builtInClinicDetails, type ClinicDetails } from "@/shared/clinic-details";
import type { ClinicDetailsRecord } from "@/shared/clinic-settings-schemas";
import { clinicSettingsKey, notInstalled, readClinicDetails } from "@/shared/clinic-settings-api";
import { ClinicDetailsForm } from "./ClinicDetailsForm";
import { RecordsReleaseSignoff } from "./RecordsReleaseSignoff";
import { changedDetails, detailRows } from "./clinic-details-model";

const changedAt = (value: string) => new Date(value).toLocaleDateString("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "America/Denver",
});

export default function ClinicSettingsPage() {
  const { session, hasRole } = useAuth();
  const actor = session?.user.id ?? "";
  const record = useQuery({
    queryKey: [...clinicSettingsKey, "details", actor],
    queryFn: () => readClinicDetails(actor),
    enabled: Boolean(actor),
    retry: (count, error) => !notInstalled(error) && count < 2,
  });
  const waiting = notInstalled(record.error);

  return (
    <PageShell>
      <PageHeader
        path="/hub/clinic-settings"
        description="The clinic's name, contact details and opening dates. Change them here once and every place below follows."
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-4">
        {waiting ? (
          <SectionCard title="Clinic details" description="These can be changed here after the next database update.">
            <DetailList details={builtInClinicDetails} />
          </SectionCard>
        ) : record.data && isAdministrator(hasRole) ? (
          <ClinicDetailsForm actor={actor} current={record.data.current} />
        ) : record.data ? (
          <SectionCard title="Clinic details" description="Only administrators can change these.">
            <DetailList details={record.data.current.definition} />
          </SectionCard>
        ) : record.isError ? (
          <LoadErrorState compact label="Clinic details" onRetry={() => void record.refetch()} />
        ) : (
          <LoadingState label="Loading clinic details…" />
        )}
        {!record.isPending && <RecordsReleaseSignoff actor={actor} />}
        </div>
        <div className="space-y-4">
          <WhereThisAppears />
          {record.data && <History record={record.data} />}
        </div>
      </div>
    </PageShell>
  );
}

interface DetailListProps { details: ClinicDetails }
function DetailList({ details }: DetailListProps) {
  return (
    <dl className="grid gap-4 md:grid-cols-2">
      {detailRows(details).map(({ label, value }) => (
        <div key={label} className="min-w-0">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="break-words">{value || "Not entered yet"}</dd>
        </div>
      ))}
    </dl>
  );
}

function WhereThisAppears() {
  return (
    <SectionCard title="Where this appears">
      <div className="space-y-4 text-sm">
        <div>
          <h3 className="font-medium">Follows right away</h3>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>Public website pages</li>
            <li>New estimates, invoices and shared documents</li>
            <li>The clinic name on client links, and the first wording of new messages</li>
          </ul>
        </div>
        <div>
          <h3 className="font-medium">Follows later</h3>
          <p className="text-muted-foreground">Search listings update at the next website release.</p>
        </div>
        <div>
          <h3 className="font-medium">Does not change</h3>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>Anything already sent or signed. An invoice keeps the details from the day it was issued.</li>
            <li>Visit addresses, driving routes, prescriptions and the text message agreement. If the clinic moves, ask for a website update too.</li>
          </ul>
        </div>
      </div>
    </SectionCard>
  );
}

interface HistoryProps { record: ClinicDetailsRecord }
function History({ record }: HistoryProps) {
  return (
    <SectionCard title="Change history">
      <ol className="space-y-4 text-sm">
        {record.history.map((version, index) => {
          const before = record.history[index + 1];
          const changed = before ? changedDetails(before.definition, version.definition) : [];
          return (
            <li key={version.id} className="space-y-1">
              <p className="font-medium">{version.actor_name} · {changedAt(version.created_at)}</p>
              <p className="break-words text-muted-foreground">{version.reason}</p>
              {changed.map(({ label, value }) => (
                <p key={label} className="break-words">{label}: {value || "blank"}</p>
              ))}
            </li>
          );
        })}
      </ol>
      {record.history.length === 20 && <p className="mt-4 text-sm text-muted-foreground">Showing the 20 latest changes.</p>}
    </SectionCard>
  );
}
