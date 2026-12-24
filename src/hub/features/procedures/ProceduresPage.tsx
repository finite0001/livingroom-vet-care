import { PageTitle } from "@/hub/components/shared/PageTitle";
import { pageName } from "@/hub/components/layout/nav-items";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ProcedureBillingSettings } from "../billing/ProcedureBillingSettings";
import { LabTestGuide } from "../lab-work/LabTestGuide";
import { formForProcedure, formLibraryPath } from "../form-library/links";
import {
  listProcedures,
  setProcedureProvided,
  procedureCategoryLabels,
  procedureCategoryOrder,
  type Procedure,
} from "./api";

interface ToggleVars {
  id: string;
  provided: boolean;
  version: number;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "Unable to save. Please try again.";
}

function speciesLabel(species: Procedure["species"]): string {
  if (species === "both") return "";
  return species === "dog" ? "dog" : "cat";
}

export function ProceduresPage() {
  const queryClient = useQueryClient();
  const [alert, setAlert] = useState("");

  const procedures = useQuery({
    queryKey: ["procedures"],
    queryFn: listProcedures,
  });

  const mutation = useMutation({
    mutationFn: ({ id, provided, version }: ToggleVars) =>
      setProcedureProvided(id, provided, version),
    onMutate: async ({ id, provided }: ToggleVars) => {
      await queryClient.cancelQueries({ queryKey: ["procedures"] });
      const previous = queryClient.getQueryData<Procedure[]>(["procedures"]);
      queryClient.setQueryData<Procedure[]>(["procedures"], (rows) =>
        rows?.map((p) =>
          p.id === id
            ? { ...p, provided, version: p.version + 1 }
            : p,
        ),
      );
      setAlert("");
      return { previous };
    },
    onError: (error, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["procedures"], context.previous);
      }
      setAlert(errorMessage(error));
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["procedures"] });
      queryClient.invalidateQueries({ queryKey: ["procedure-form-library"] });
    },
  });

  const grouped = useMemo(() => {
    const rows = procedures.data ?? [];
    return procedureCategoryOrder.map((category) => ({
      category,
      items: rows.filter((p) => p.category === category),
    }));
  }, [procedures.data]);

  const providedCount = procedures.data?.filter((p) => p.provided).length ?? 0;
  const totalCount = procedures.data?.length ?? 0;

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
      <header>
        <PageTitle path="/hub/procedures" />
        <p className="text-muted-foreground">
          Check the procedures Living Room Vet will provide. Use the appointment
          catalog to review booking rules for the visits that include them.
        </p>
        <Link
          className="inline-flex min-h-11 items-center text-primary underline"
          to="/hub/tools/appointment-catalog"
        >
          {pageName("/hub/tools/appointment-catalog")}
        </Link>
        <p className="mt-2 text-sm font-medium">
          {providedCount} of {totalCount} provided
        </p>
      </header>

      {alert && (
        <p role="alert" className="text-sm text-destructive">
          {alert}
        </p>
      )}
      {procedures.isPending && <p role="status">Loading procedures…</p>}
      {procedures.error && (
        <p role="alert" className="text-destructive">
          {errorMessage(procedures.error)}
        </p>
      )}

      {procedures.data && (
        <section className="min-w-0 space-y-3" aria-label="Procedure settings">
          <ProcedureBillingSettings procedures={procedures.data} />
          <div className="rounded-xl border bg-card px-4 py-2 text-sm shadow-sm">
            <Link className="inline-flex min-h-11 items-center font-medium text-primary underline" to={formLibraryPath}>
              Forms &amp; waivers
            </Link>
            <p className="mb-2 text-muted-foreground">Review reusable consent, waivers and liability wording, then choose which procedures need signatures.</p>
          </div>
          <LabTestGuide procedures={procedures.data} />
        </section>
      )}
      <div className="grid gap-6">
        {grouped.map(({ category, items }) => {
          if (items.length === 0) return null;
          const provided = items.filter((p) => p.provided).length;
          return (
            <Card key={category}>
              <CardHeader>
                <CardTitle className="flex items-baseline justify-between">
                  <span>{procedureCategoryLabels[category]}</span>
                  <span className="text-sm font-normal text-muted-foreground">
                    {provided}/{items.length}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="divide-y">
                  {items.map((p) => (
                    <li
                      key={p.id}
                      className="flex items-start gap-3 py-2.5"
                    >
                      <Checkbox
                        id={`procedure-${p.id}`}
                        checked={p.provided}
                        disabled={mutation.isPending}
                        onCheckedChange={(checked) =>
                          mutation.mutate({
                            id: p.id,
                            provided: checked === true,
                            version: p.version,
                          })
                        }
                      />
                      <label
                        htmlFor={`procedure-${p.id}`}
                        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5"
                      >
                        <span className="text-sm font-medium leading-snug">
                          {p.name}
                          {speciesLabel(p.species) && (
                            <span className="ml-2 rounded bg-sage/30 px-1.5 py-0.5 text-xs text-sage-dark">
                              {speciesLabel(p.species)}
                            </span>
                          )}
                          {p.subcategory && (
                            <span className="ml-2 rounded bg-cream px-1.5 py-0.5 text-xs text-muted-foreground">
                              {p.subcategory}
                            </span>
                          )}
                        </span>
                        {p.synonyms.length > 0 && (
                          <span className="text-xs text-muted-foreground">
                            {p.synonyms.join(" · ")}
                          </span>
                        )}
                      </label>
                      {p.provided && <Link className="inline-flex min-h-11 items-center px-2 text-sm text-primary underline"
                        to={formForProcedure(p.id)} aria-label={`Review form for ${p.name}`}>Form</Link>}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

export default ProceduresPage;
