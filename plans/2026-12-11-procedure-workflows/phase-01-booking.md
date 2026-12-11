# Phase 1 · Book planned procedures

**Status** Pilot draft starters and versioned booking selections implemented locally. Staging installation, template publication and practice acceptance are pending.

## Practice review

Use the October worksheet as draft settings. Confirm duration or case-specific override, species, clinic versus housecall, required staffing and resource, plus suggested or optional procedures for each template. The examples below are starting points for configuration.

| Pilot template | Candidate procedure choices |
| --- | --- |
| Wellness | Annual Wellness Exam, Microchip Implantation, Nail Trim and eligible vaccine add-ons |
| Sick | Urgent Care / Sick Exam, Complete Blood Count (CBC), Urinalysis and other reviewed diagnostics |
| Vaccine/technician | Species-appropriate vaccines, subject to Dr. Susan’s staffing and location decisions |

The Appointment Catalog offers editable draft starters with Dog and Cat, clinic, and proposed durations of 30, 40 and 15 minutes respectively. Each starts with the existing veterinarian staffing requirement until staff explicitly set the correct role. Save and publish via the existing DVM/Admin Appointment Catalog workflow. The template owns the schedule block. For example, a wellness appointment with a vaccine and nail trim reserves one block using the template’s rules. Staff can request a case-specific duration when needed and permitted.

## Implementation

1. Extend the reviewed appointment-type definition with optional allowed procedures keyed to `procedures.id`. The first release uses an explicit optional selection for each booking. Accept all existing definitions with an empty procedure configuration. Reuse Appointment Catalog draft, review, publish and retire rather than adding a second settings surface.
2. In the shared Appointment Editor, show currently offered, species-appropriate procedures after staff selects the patient and template. Clearly label them **Planned procedures**, and allow each selected choice to be removed before confirmation. Keep choices available in the next-visit booking flow through the shared editor. Retain manual visits and an empty selection for older bookings.
3. Extend the server-side reviewed booking transaction so it validates bounded, unique selections against the patient, offered catalog and reviewed template eligibility. Apply location and resource rules from the template and any explicitly reviewed procedure restrictions. Fail clearly if selected procedures or patient context become stale and retain the editable draft. Follow existing schedule and care lock order and coordinate row/version checks with the checklist update so a racing toggle has a defined outcome.
4. Store each booking’s confirmed procedure IDs, display labels and catalog versions with its versioned appointment snapshot. Preserve the previous snapshots on edit, and preserve a retired item on an existing booking until staff explicitly removes or replaces it. A time change or cancellation can retain history. New selections must satisfy current rules.
5. Reuse the existing actor-scoped save receipt. Include selections in the reviewed request identity so a retry after a lost response returns the original result and a changed selection requires a new reviewed action. Apply staff authorization and least-privilege grants server-side. New booking behavior stays inside the staff hub.

**Code** Extend [AppointmentCatalogPage](../../src/hub/features/scheduling/AppointmentCatalogPage.tsx), the [catalog model](../../src/hub/features/scheduling/catalog-model.ts), the [catalog API](../../src/hub/features/scheduling/catalog-api.ts), the [shared booking editor](../../src/hub/features/scheduling/AppointmentEditor.tsx) and the reviewed booking RPCs with an additive migration. Reuse the [procedure catalog](../../src/hub/features/procedures/api.ts) and [next-visit workspace](../../src/hub/features/scheduling/NextVisitWorkspace.tsx).

## Installation order

Install migration 216 before deploying the booking UI. Publish the first templates with procedure allowlists after the matching frontend is available. Existing templates and snapshots without procedure fields still read normally. Older open browser tabs should reload before using the newly published template fields.

## Acceptance in staging

- Book a canine wellness visit with two add-ons and see one appointment block. Book a feline vaccine visit and reject canine-only items from both the UI and server.
- Book a sick visit with a diagnostic add-on. Check location, staffing, overlap, shared-resource and duration rules through the saved appointment.
- Confirm legacy bookings, next-visit bookings, rescheduling and cancellation preserve their expected behavior. On a catalog toggle during review, preserve the draft and identify the stale item. On an ordinary reschedule, preserve the historical procedure snapshot.
- Confirm inactive and anonymous users cannot read or write booking selections, and retries cannot duplicate bookings or procedure selections. Run focused SQL and browser checks for the edited paths.
