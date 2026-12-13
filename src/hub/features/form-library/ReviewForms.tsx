import { useState } from "react";
import { AuthorizationTermsView } from "@/shared/ProcedureAuthorizationDocument";
import { PreviousForm } from "./AssignmentHistory";
import { sectionKinds, sectionLabels } from "./helpers";
import type { FormPreview } from "./model";

interface ReviewProps {
  forms: FormPreview[];
  actor: string;
}

interface ComparisonProps {
  form: FormPreview;
  actor: string;
  expanded: boolean;
}

function FormComparison({ form, actor, expanded }: ComparisonProps) {
  const [open, setOpen] = useState(expanded);
  const { procedure, terms } = form;
  const removed = sectionKinds.filter(key => procedure[key] && !terms[key]);
  return <details open={open} onToggle={e => setOpen(e.currentTarget.open)}
    className="min-w-0 rounded-xl border bg-card text-sm">
    <summary className="cursor-pointer px-3 py-3 leading-relaxed [overflow-wrap:anywhere]">
      <span className="font-medium">{procedure.name}</span>
      <span className="text-muted-foreground"> · {procedure.revision ? `Form v${procedure.revision} → v${procedure.revision + 1}` : "First form"}</span>
      {removed.map(key => <span key={key} className="block font-medium text-destructive">{sectionLabels[key]} will be removed</span>)}
    </summary>
    {open && <div className="grid gap-4 border-t p-3 [overflow-wrap:anywhere] md:grid-cols-2">
      <div className="min-w-0 space-y-3">
        <p className="font-semibold text-muted-foreground">Current form</p>
        {procedure.revision > 0
          ? <PreviousForm actor={actor} procedure={procedure} />
          : <p className="text-muted-foreground">No form assigned.</p>}
      </div>
      <div className="min-w-0 space-y-3">
        <p className="font-semibold text-primary">Proposed form</p>
        <AuthorizationTermsView terms={terms} />
      </div>
    </div>}
  </details>;
}

// Avoid fetching an entire category’s history just to show the affected count.
export function ReviewForms({ forms, actor }: ReviewProps) {
  const requests = forms.reduce((sum, { procedure }) => sum + procedure.open_requests, 0);
  if (!forms.length) return <p className="rounded-lg bg-muted p-3 text-sm">
    No offered procedures use this wording yet. You can assign it under By procedure after publishing.
  </p>;
  return <div className="min-w-0 space-y-3">
    <div className="space-y-1 rounded-xl bg-muted p-3 text-sm">
      <p className="font-semibold">
        {forms.length} {forms.length === 1 ? "procedure" : "procedures"} will change
        {" · "}{requests} open {requests === 1 ? "request" : "requests"}
      </p>
      <p>Review the new forms below. Open visits need fresh signatures. Earlier signatures stay on file. No messages will be sent.</p>
    </div>
    <div className="max-h-[55dvh] space-y-2 overflow-y-auto rounded-xl p-1">
      {forms.map(form => <FormComparison key={form.procedure.id} form={form} actor={actor} expanded={forms.length === 1} />)}
    </div>
  </div>;
}
