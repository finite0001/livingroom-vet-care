import { hubTabStorage } from "../../lib/hub-storage.ts";
import { useEffect, useState } from "react";
import { useAuth } from "@/hub/contexts/auth-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PatientLabWork } from "../lab-work/PatientLabWork";
import { usePlannedProcedure } from "../procedures/use-planned-procedures";
import { PatientDiagnostics } from "./PatientDiagnostics";
interface Props {
  petId: string;
  disabled: boolean;
  onDirtyChange: (dirty: boolean) => void;
  plannedAppointmentId?: string | null;
  plannedProcedureId?: string | null;
  plannedEncounterId?: string | null;
  recordId?: string | null;
  linkKey?: string;
}
/** One patient navigation signal combines both editors; peer editors cannot overwrite it. */
export function PatientLabWorkspace({
  petId,
  disabled,
  onDirtyChange,
  plannedAppointmentId,
  plannedProcedureId,
  plannedEncounterId,
  recordId,
  linkKey,
}: Props) {
  const { session } = useAuth();
  const actor = session?.user.id ?? "";
  const planned = usePlannedProcedure(
    petId,
    plannedAppointmentId,
    plannedProcedureId,
    plannedEncounterId,
  );
  const requestedPlan = [plannedAppointmentId, plannedProcedureId, plannedEncounterId]
    .some((value) => value != null);
  const checkingPlan = Boolean(plannedAppointmentId && plannedProcedureId && plannedEncounterId)
    && (planned.isPending || planned.isFetching);
  const plannedLab = !checkingPlan && !planned.isError && planned.data?.category === "diagnostics"
    && planned.data.subcategory === "laboratory" ? planned.data.procedure : null;
  const preference = `lrv:diagnostics-open:${actor}:${petId}`;
  const [opened, setOpened] = useState(() => {
    try {
      return (
        hubTabStorage.getItem(preference) === "true" ||
        Boolean(
          hubTabStorage.getItem(`lrv:diagnostic-action:${actor}:${petId}`),
        )
      );
    } catch {
      return false;
    }
  });
  const [labDirty, setLabDirty] = useState(false),
    [diagnosticDirty, setDiagnosticDirty] = useState(false);
  useEffect(() => {
    onDirtyChange(labDirty || diagnosticDirty);
    return () => onDirtyChange(false);
  }, [labDirty, diagnosticDirty, onDirtyChange]);
  return (
    <div className="space-y-5">
      {opened ? (
        <PatientDiagnostics
          petId={petId}
          disabled={disabled || labDirty}
          onDirtyChange={setDiagnosticDirty}
        />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>In-house diagnostics</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Record numeric or qualitative findings, review corrections and
              compare compatible results over time.
            </p>
            <Button
              disabled={disabled || labDirty}
              onClick={() => {
                try {
                  hubTabStorage.setItem(preference, "true");
                } catch {
                  /* Optional view preference; opening is still available. */
                }
                setOpened(true);
              }}
            >
              Open in-house diagnostics
            </Button>
          </CardContent>
        </Card>
      )}
      <fieldset disabled={disabled || diagnosticDirty}>
        <legend className="sr-only">
          Laboratory orders and original reports
        </legend>
        {requestedPlan && (checkingPlan ? (
          <p className="mb-3 text-sm text-muted-foreground" role="status">Checking the planned lab…</p>
        ) : !plannedLab && (
          <p className="mb-3 text-sm text-muted-foreground" role="status">The linked planned lab is unavailable for this patient.</p>
        ))}
        <PatientLabWork
          petId={petId}
          onDirtyChange={setLabDirty}
          recordId={recordId}
          linkKey={linkKey}
          plannedLab={plannedLab && plannedAppointmentId && plannedEncounterId ? {
            appointmentId: plannedAppointmentId,
            encounterId: plannedEncounterId,
            procedureId: plannedLab.id,
            procedureVersion: plannedLab.version,
            testName: plannedLab.name,
          } : undefined}
        />
      </fieldset>
    </div>
  );
}
