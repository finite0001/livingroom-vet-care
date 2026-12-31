import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { WaitingForYou } from "@/hub/features/payroll/WaitingForYou";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { twoStepHelp } from "@/hub/features/account/two-step";
import { TwoStepRequired } from "@/hub/features/account/TwoStepRequired";
import {
  peopleCommand,
  readPeople,
  uploadBenefit,
  benefitDownload,
} from "./people-api";
import { dollarsToCents } from "./people-model";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";
import { WorkforceForm, type FormField } from "./WorkforceForm";
import { denverInstant } from "../scheduling/time";
export default function PeoplePage() {
  const { session } = useAuth();
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: ["staff-people", session?.user.id],
    queryFn: readPeople,
    enabled: Boolean(session?.user.id),
  });
  const [tab, setTab] = useState("benefits");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reviewers, setReviewers] = useState<string[]>([]);
  const [download, setDownload] = useState<{ id: string; url: string } | null>(
    null,
  );
  const d = query.data;
  const name = (id: string) =>
    d?.staff.find((s) => s.id === id)?.name ?? "Staff";
  const staffField: FormField = {
    name: "staff_id",
    label: "Employee",
    options: d?.staff.map((s) => ({ value: s.id, label: s.name })) ?? [],
  };
  /** Saves one command. Throws on refusal, so a form can show the reason beside its button. */
  async function perform(action: string, data: unknown, id?: string) {
    setPending(true);
    setError("");
    setNotice("");
    try {
      await peopleCommand(action, data, id);
      await refreshStaffFacts(cache);
      return true;
    } finally {
      setPending(false);
    }
  }
  /** Buttons on a row have no form, so their result shows at the top of the page. */
  async function performRow(action: string, data: unknown, id: string) {
    try {
      await perform(action, data, id);
      setNotice("Saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    }
  }
  async function upload(id: string, path: string, file: File) {
    setPending(true);
    setError("");
    try {
      await uploadBenefit(path, file);
      await peopleCommand("complete_benefit", {}, id);
      await refreshStaffFacts(cache);
      setNotice("Completed PDF saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setPending(false);
    }
  }
  const money = (cents: number) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(cents / 100);
  return (
    <PageShell>
      <PageHeader
        path="/hub/team/people"
        description="Private employee documents and assigned management tools."
      />
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline">
          <Link to="/hub/team/payroll/paystubs">My paystubs</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/hub/team/payroll/my-details">My pay details</Link>
        </Button>
      </div>
      {d && <WaitingForYou staff={d.staff} />}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {query.isPending ? (
        <p>Loading private staff records…</p>
      ) : d?.two_step_needed || (query.isError && twoStepHelp.needed(query.error.message)) ? (
        <TwoStepRequired />
      ) : query.isError ? (
        <div role="alert">
          <p>{query.error.message}</p>
          <Button onClick={() => void query.refetch()}>Retry</Button>
        </div>
      ) : (
        d && (
          <>
            <nav aria-label="People sections" className="flex w-fit flex-wrap gap-1 rounded-xl bg-muted p-1">
              {[
                ["benefits", "SIMPLE IRA & benefits"],
                ["pay", "Pay & payroll"],
                ["reviews", "Peer reviews"],
              ].map(([key, label]) => (
                <Button
                  key={key}
                  variant={tab === key ? "segmentActive" : "segment"}
                  size="sm"
                  aria-pressed={tab === key}
                  onClick={() => setTab(key)}
                >
                  {label}
                </Button>
              ))}
            </nav>
            {tab === "benefits" && (
              <>
                {d.can_pay && (
                  <WorkforceForm
                    title="Assign a SIMPLE IRA / benefits form"
                    description="Use the provider's approved current form. No form or contribution policy is assumed."
                    pending={pending}
                    fields={[
                      staffField,
                      {
                        name: "title",
                        label: "Form name",
                        value: "SIMPLE IRA enrollment",
                      },
                      { name: "provider", label: "Provider" },
                      {
                        name: "form_version",
                        label: "Form version / plan year",
                      },
                      { name: "form_url", label: "Official form URL (HTTPS)" },
                      { name: "due_on", label: "Due date", type: "date" },
                    ]}
                    submit={(v, requestId) => perform("benefit", v, requestId)}
                  />
                )}
                {d.benefits.length === 0 && <p>No benefits forms assigned.</p>}
                {d.benefits.map((b) => (
                  <article
                    key={b.id}
                    className="space-y-3 rounded-xl border bg-card p-4"
                  >
                    <h2 className="font-display text-lg">{b.title}</h2>
                    <p>
                      {name(b.staff_id)} · {b.provider} · {b.form_version} · due{" "}
                      {b.due_on}
                    </p>
                    <a
                      className="text-sm underline"
                      href={b.form_url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open approved form
                    </a>
                    <p>
                      {b.completed_at
                        ? "Completed PDF uploaded"
                        : "Awaiting completed PDF"}
                    </p>
                    {!b.completed_at && (
                      <label className="block text-sm">
                        Upload completed PDF (10 MB maximum)
                        <input
                          type="file"
                          accept="application/pdf"
                          disabled={pending}
                          className="mt-2 block"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) void upload(b.id, b.object_path, file);
                          }}
                        />
                      </label>
                    )}
                    <div className="flex flex-wrap gap-3">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={async () => {
                          try {
                            setDownload({
                              id: b.id,
                              url: await benefitDownload(b.object_path),
                            });
                          } catch (e) {
                            setError(
                              e instanceof Error
                                ? e.message
                                : "Download failed",
                            );
                          }
                        }}
                      >
                        Prepare private download
                      </Button>
                      {!b.completed_at && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending}
                          onClick={() =>
                            void performRow("complete_benefit", {}, b.id)
                          }
                        >
                          Confirm previously uploaded PDF
                        </Button>
                      )}
                      {download?.id === b.id && (
                        <a
                          className="text-sm underline"
                          href={download.url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Download PDF (link expires in 60 seconds)
                        </a>
                      )}
                    </div>
                  </article>
                ))}
              </>
            )}
            {tab === "pay" && (
              <>
                {!d.can_pay && (
                  <Button asChild variant="outline" className="min-h-11">
                    <Link to="/hub/team/payroll">My reimbursements</Link>
                  </Button>
                )}
                <section className="space-y-2">
                  <h2 className="font-display text-xl">Pay history</h2>
                  {d.rates.map((r) => (
                    <p key={r.id}>
                      {name(r.staff_id)} · {money(r.amount_cents)}{" "}
                      {r.basis === "HOURLY" ? "/ hour" : "/ year"} · from{" "}
                      {r.effective_on} · {r.reason}
                    </p>
                  ))}
                  {d.bonuses.map((b) => (
                    <p key={b.id}>
                      {name(b.staff_id)} · bonus {money(b.amount_cents)} ·{" "}
                      {b.reason}
                    </p>
                  ))}
                </section>
                {d.can_pay && (
                  <>
                    <div className="grid items-start gap-4 md:grid-cols-2">
                      <WorkforceForm
                        title="Record a pay rate or raise"
                        pending={pending}
                        fields={[
                          staffField,
                          {
                            name: "effective_on",
                            label: "Effective date",
                            type: "date",
                          },
                          {
                            name: "amount",
                            label: "Amount (USD)",
                            type: "number",
                          },
                          {
                            name: "basis",
                            label: "Basis",
                            options: [
                              { value: "HOURLY", label: "Hourly" },
                              {
                                value: "ANNUAL_SALARY",
                                label: "Annual salary",
                              },
                            ],
                          },
                          { name: "reason", label: "Reason / approval" },
                        ]}
                        submit={(v, requestId) =>
                          perform(
                            "rate",
                            {
                              staff_id: v.staff_id,
                              effective_on: v.effective_on,
                              amount_cents: dollarsToCents(v.amount),
                              basis: v.basis,
                              reason: v.reason,
                            },
                            requestId,
                          )
                        }
                      />
                      <WorkforceForm
                        title="Record an approved bonus"
                        description="Another pay manager must record a bonus for you."
                        pending={pending}
                        fields={[
                          {
                            ...staffField,
                            options: staffField.options.filter(
                              (o) => o.value !== session?.user.id,
                            ),
                          },
                          {
                            name: "period_id",
                            label: "Pay period",
                            options: d.periods
                              .filter((p) => !p.exported)
                              .map((p) => ({
                                value: p.id,
                                label: `${p.starts_on} – ${p.ends_on}`,
                              })),
                          },
                          {
                            name: "amount",
                            label: "Bonus (USD)",
                            type: "number",
                          },
                          { name: "reason", label: "Reason / approval" },
                        ]}
                        submit={(v, requestId) =>
                          perform(
                            "bonus",
                            {
                              staff_id: v.staff_id,
                              period_id: v.period_id,
                              amount_cents: dollarsToCents(v.amount),
                              reason: v.reason,
                            },
                            requestId,
                          )
                        }
                      />
                    </div>
                    <section className="space-y-3 rounded-xl border bg-card p-4">
                      <h2 className="font-display text-xl">Run payroll</h2>
                      <p className="text-sm text-muted-foreground">
                        Close a pay period, fix problems and download the file
                        for your payroll provider.
                      </p>
                      <Button asChild className="min-h-11">
                        <Link to="/hub/team/payroll">Open payroll</Link>
                      </Button>
                    </section>
                  </>
                )}
              </>
            )}
            {tab === "reviews" && (
              <>
                <p className="rounded border p-3 text-sm">
                  Responses are released as grouped results after the cycle ends
                  and its minimum response count is met. Comments can identify
                  you in a small team; avoid identifying details. Technical
                  administrators may have access to infrastructure logs.
                </p>
                {d.cycles.map((c) => (
                  <section
                    key={c.id}
                    className="space-y-3 rounded-xl border bg-card p-4"
                  >
                    <h2 className="font-display text-xl">
                      {c.title} · {name(c.target_id)}
                    </h2>
                    <p>
                      Ends{" "}
                      {new Date(c.ends_at).toLocaleString("en-US", {
                        timeZone: "America/Denver",
                      })}{" "}
                      · minimum {c.min_responses} responses
                    </p>
                    {c.closed ? (
                      <p>Closed</p>
                    ) : c.submitted ? (
                      <p>Your response was submitted.</p>
                    ) : c.eligible && Date.parse(c.ends_at) > Date.now() ? (
                      <WorkforceForm
                        title="Your anonymous feedback"
                        pending={pending}
                        fields={[
                          {
                            name: "score",
                            label: "Overall collaboration (1–5)",
                            type: "number",
                          },
                          {
                            name: "comment",
                            label: "Feedback",
                            optional: true,
                          },
                        ]}
                        button="Submit response"
                        submit={(v) =>
                          perform(
                            "submit_review",
                            { score: Number(v.score), comment: v.comment },
                            c.id,
                          )
                        }
                      />
                    ) : null}
                    {d.can_pay &&
                      !c.closed &&
                      Date.parse(c.ends_at) <= Date.now() && (
                        <Button
                          disabled={pending}
                          onClick={() => void performRow("close_review", {}, c.id)}
                        >
                          Close & release eligible results
                        </Button>
                      )}
                    {d.results
                      .filter((r) => r.cycle_id === c.id)
                      .map((r) => (
                        <div key={r.cycle_id}>
                          {r.average === null ? (
                            <p>
                              Results withheld: minimum response count not met.
                            </p>
                          ) : (
                            <>
                              <p>
                                Average {r.average} / 5 · {r.count} responses
                              </p>
                              {r.comments.filter(Boolean).map((comment, i) => (
                                <p key={i} className="mt-2 rounded border p-3">
                                  {comment}
                                </p>
                              ))}
                            </>
                          )}
                        </div>
                      ))}
                  </section>
                ))}
                {d.can_pay && (
                  <>
                    <fieldset className="rounded border p-4">
                      <legend className="px-2">
                        Eligible reviewers (exclude the subject)
                      </legend>
                      <div className="flex flex-wrap gap-4">
                        {d.staff.map((s) => (
                          <label
                            key={s.id}
                            className="flex items-center gap-2 text-sm"
                          >
                            <input
                              type="checkbox"
                              checked={reviewers.includes(s.id)}
                              onChange={(e) =>
                                setReviewers((old) =>
                                  e.target.checked
                                    ? [...old, s.id]
                                    : old.filter((x) => x !== s.id),
                                )
                              }
                            />
                            {s.name}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <WorkforceForm
                      title="Create a peer-review cycle"
                      pending={pending}
                      fields={[
                        {
                          ...staffField,
                          name: "target_id",
                          label: "Employee receiving feedback",
                        },
                        { name: "title", label: "Cycle name" },
                        {
                          name: "ends_at",
                          label: "Deadline (Denver)",
                          type: "datetime-local",
                        },
                        {
                          name: "min_responses",
                          label: "Minimum responses (at least 3)",
                          type: "number",
                          value: 3,
                        },
                      ]}
                      submit={(v, requestId) =>
                        perform(
                          "review_cycle",
                          {
                            ...v,
                            ends_at: denverInstant(String(v.ends_at)),
                            min_responses: Number(v.min_responses),
                            reviewers,
                          },
                          requestId,
                        )
                      }
                    />
                  </>
                )}
              </>
            )}
          </>
        )
      )}
    </PageShell>
  );
}
