# Procedure catalog

Added 2026-12-09 (branch `codex/procedure-catalog`). Requested by the owner: a full
reference list of common veterinary procedures for a general-practice hospital
(surgery + dental + urgent care, no ER, plus laser therapy and dog/cat vaccines),
with an internal page where Dr. Edler checks off the procedures the hospital will
provide. From that list the practice can later build data and feed the payment
system.

This is **reference/configuration data, not clinical data** — the `provided` flag is
the only mutable field, and it has no financial or clinical effect. Promotion into
`catalog_products(kind='service')` for pricing is a separate, later step.

## What shipped

- `supabase/migrations/20261209000000_procedures_catalog.sql`
  - `public.procedures` — category, optional subcategory, name, synonyms, species
    (`dog|cat|both`), `provided` (default false), sort order, version + audit trail.
  - `set_procedure_provided(p_id, p_provided, p_expected_version)` — active-staff-only
    security-definer RPC; optimistic concurrency via `version`.
  - RLS: active-staff read only; no direct writes; append/update audit trigger.
  - Seeds the 101-row reference catalog.
- `src/hub/features/procedures/ProceduresPage.tsx` + `api.ts` — the checklist page.
- Route `/hub/procedures` (protected + AppShell) and a "Procedures" nav item under
  Tools.
- `supabase/tests/procedures_catalog.test.sql` — pgTAP (seed, RLS, authority, toggle,
  concurrency).
- `docs/procedure-catalog/procedures.json` + `reference.md` — the source list.

## Source of the list

Compiled from the repository's existing service pages (Surgery, Diagnostics,
Vaccinations) plus public veterinary references gathered with Firecrawl (AAHA dental
guidelines, soft-tissue surgery lists, urgent-care condition lists, a representative
GP price list). 101 procedures across 8 categories. Species are split only where the
product is genuinely species-specific (e.g. rabies vaccines). Referrals (orthopedics,
true ER) are intentionally out of scope.

## Remaining steps (reviewed deployment path)

1. Apply the migration to the hosted project (`mgadheotkdnrsatfivjy`) through the
   normal reviewed deployment path, then regenerate `src/integrations/supabase/types.ts`
   from the hosted project. Until then the feature uses a local typed client
   (`api.ts` casts a `ProceduresDatabase`), so the generated types file is not touched.
2. Deliberately bump the frozen migration-count tripwires for the new migration
   (`scripts/restore-rehearsal/run.py`, `tests/prescriptions/native-disposable.py`,
   `tests/ezyvet/attachment-metadata-disposable.py`) in the same coordinated
   forward-install rehearsal as the other pending migrations.
3. Run `npm run check` (lint + typecheck + tests + build) and the pgTAP suite before
   opening the PR.
