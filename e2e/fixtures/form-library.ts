import { expect, test, type Page } from "@playwright/test";
import type { FormLibrary, FormSection, FormProcedure, SectionKind, SectionRef } from "../../src/hub/features/form-library/model";

function id(n: number) {
  return "ccaa0000-0123-4000-8000-" + String(n).padStart(12, "0");
}
const actor = id(1);
const date = "2030-01-10T18:00:00Z";
const review = { reviewer: "Synthetic reviewer", reviewed_by: actor, reviewed_at: date, review_note: "Test only" };
const approved = (version: number, title: string, body: string) => ({ ...review, version, title, body });
const section = (kind: SectionKind, n: number, title: string, body: string): FormSection =>
  ({ id: id(n), kind, approved: approved(1, title, body), draft: null });
const ref = (n: number): SectionRef => ({ id: id(n), version: 1 });
function procedure(n: number, name: string, consent: SectionRef | null): FormProcedure {
  return {
    id: id(n), name, provided: true, species: "both", revision: consent ? 1 : 0, version: 2,
    category: "diagnostics", subcategory: "laboratory", open_requests: consent ? 1 : 0,
    consent, waiver: null, liability: consent ? ref(4) : null, procedure_version: consent ? 2 : null,
  };
}
export const path = "/hub/tools/form-library";
export const contacts = { cbc: id(10), waiver: id(5), consent: id(2), risk: id(4) };
export async function mockLibrary(page: Page, role: "DVM" | "STAFF" | "ADMIN" = "ADMIN") {
  const library: FormLibrary = {
    actor_id: actor, can_manage: role !== "STAFF",
    sections: [section("consent", 2, "Blood testing", "Approve the named blood test."),
      section("consent", 3, "Urine testing", "Approve the named urine test."),
      section("liability", 4, "Lab risks", "Original risk acknowledgment."),
      section("waiver", 5, "Laboratory waiver", "Only the agreed lab work.")],
    procedures: [procedure(10, "Complete Blood Count", ref(2)), procedure(11, "Urinalysis", ref(3)),
      procedure(12, "Thyroid Panel", null), { ...procedure(13, "Not offered", null), provided: false }],
  };
  const state = { writes: [] as string[], conflict: false, library };
  const user = { id: actor, email: "reviewer@example.test", role: "authenticated", aud: "authenticated",
    app_metadata: {}, user_metadata: {}, created_at: date };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const jwt = Buffer.from(JSON.stringify({ sub: actor, role: user.role, aud: user.aud, exp })).toString("base64url");
  const session = { access_token: "eyJhbGciOiJIUzI1NiJ9." + jwt + ".synthetic", refresh_token: "synthetic",
    expires_in: 3600, expires_at: exp, user, token_type: "bearer" };
  const profile = { id: actor, full_name: review.reviewer, first_name: "Synthetic", last_name: "Reviewer", role, is_active: true };
  await page.addInitScript(value => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  await page.route("**/*", route => new URL(route.request().url()).origin === test.info().project.use.baseURL
    ? route.continue() : route.abort());
  await page.route("http://127.0.0.1:54321/**", async route => {
    const rpc = new URL(route.request().url()).pathname.split("/").at(-1)!;
    const args = route.request().postDataJSON() ?? {};
    const send = (json: unknown) => route.fulfill({ json });
    if (rpc.includes("procedure_form")) expect(args.p_actor_id).toBe(actor);
    if (/^(queue|send|dispatch|publish|apply|save|procedure-authorization)/.test(rpc)) state.writes.push(rpc);
    const chosen = library.sections.find(s => s.id === args.p_section_id);
    switch (rpc) {
      case "user": return send(user);
      case "token": return send(session);
      case "user_roles": return send([{ role }]);
      case "profiles": return send([profile]);
      case "read_procedure_form_library": return send(library);
      case "read_procedure_form_history": return send(chosen?.approved ? [chosen.approved] : []);
      case "read_procedure_form_visits": return send({ actor_id: actor, visits: [] });
      case "read_procedure_authorization_terms": {
        const p = library.procedures.find(row => row.id === args.p_procedure_id)!;
        const body = (link: SectionRef | null) => library.sections.find(s => s.id === link?.id)?.approved?.body ?? null;
        return send([{ ...review, procedure_id: p.id, revision: p.revision, procedure_version: p.version,
          consent: body(p.consent), waiver: body(p.waiver), liability: body(p.liability) }]);
      }
      case "save_procedure_form_section": {
        expect(args.p_expected_version).toBe(chosen?.draft?.version ?? chosen?.approved?.version ?? 0);
        expect(args.p_expected_published_version).toBe(chosen?.approved?.version ?? 0);
        const draft = { title: args.p_title, body: args.p_body, version: args.p_expected_version + 1,
          editor: profile.full_name, edited_by: actor, edited_at: date };
        if (chosen) chosen.draft = draft;
        else library.sections.push({ id: args.p_section_id, draft, kind: args.p_kind, approved: null });
        return send(draft.version);
      }
      case "publish_procedure_form_section":
      case "apply_procedure_form_sections": {
        expect(args.p_confirmed).toBe(true);
        expect(args.p_review_note).toBe("Practice review");
        if (state.conflict) {
          return route.fulfill({ status: 409, json: { code: "PT409", message: "Newer review" } });
        }
        const publish = rpc.startsWith("publish");
        const targets = library.procedures.filter(p => p.provided && (publish ?
          p[chosen!.kind]?.id === chosen?.id : args.p_targets.some(t => t.procedure_id === p.id)));
        expect(args.p_targets).toEqual(targets.map(p => ({ procedure_id: p.id, procedure_version: p.version, expected_revision: p.revision })));
        let changes = args.p_changes;
        if (publish) {
          const draft = chosen!.draft!;
          expect(args.p_version).toBe(draft.version);
          chosen!.approved = approved(draft.version, draft.title, draft.body);
          chosen!.draft = null;
          changes = { [chosen!.kind]: { id: chosen!.id, version: draft.version } };
        }
        for (const p of targets) Object.assign(p, changes, { revision: p.revision + 1, procedure_version: p.version, open_requests: 0 });
        return send(targets.length);
      }
      default: return send([]);
    }
  });
  return state;
}
