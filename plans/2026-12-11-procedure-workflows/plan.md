# Living Room Vet procedure buildout

**December 11–12, 2026 · For Dave and Dr. Susan**

The [staff walkthrough and release checklist](../../docs/procedure-operations.md) covers the current candidate through migration 223. Booking, chart review, clinical approvals, estimates, proposed charges, private decision texts, reminders and follow-up are ready for practice rehearsal. Prices, form wording, vendor mappings and delivery policies still need practice review.

Dave approved this direction and the linked workflows below. The scope assumes take-home prescriptions are written for external pharmacy fulfillment, without medication stock holds, and that surgery uses ordinary appointment scheduling without a dedicated calendar block or resource reservation.

Start with three staff booking templates for **wellness, sick visits, and vaccine/technician visits**. Let staff choose the planned procedures that fit the visit. Then carry those choices into the patient chart for explicit confirmation. Connect prescriptions, client authorizations, payments, reminders and follow-up through the existing workflows. Add approved fees after the first visits have been exercised in staging.

## What Dr. Susan selected

I checked the live staff checklist in production. Dr. Susan marked **99 of 101** items. The two unchecked items were **Cherry Eye Repair (Third Eyelid Gland)** and **Anal Sacculectomy**. The [full selection](selected-procedures.md) records all names and species from the catalog. Her later email adds second-opinion and additional-pet exams, teleconsults, Antech lab options, DAPPL combo vaccine, urgent-care injections and nonsurgical sedation. [Additions and lab workflow](susan-billing-additions.md).

| Area | Selected | Where the selections fit |
| --- | ---: | --- |
| Wellness and preventive care | 13 | Exam and recheck bookings, plus visit add-ons such as microchips and nail trims |
| Vaccinations | 10 | Eligible items on wellness or vaccine visits, with administration recorded through the existing vaccine workflow |
| Diagnostics | 29 | 23 lab and 6 imaging or monitoring items. Add to a visit or use a reviewed collection or imaging slot when capacity warrants it |
| Urgent care | 14 | Sick-visit booking with selections recorded as appropriate. Some treatments will need their own reviewed resource or visit type |
| Soft-tissue surgery | 18 | Ordinary appointments with the surgical procedure linked, plus clinical preparation and follow-up |
| Dental | 8 | Consultation or procedure booking. Keep dental charting and extraction details in the existing chart, and make dental radiographs selectable across categories |
| Laser | 4 | An individual visit or a treatment added to another visit. A package or series needs separate booking and billing rules |
| End of life | 3 | Quality-of-life consultation and euthanasia as distinct booking choices |

On December 11 the live appointment catalog had no entries or published templates. The billing catalog had two inactive service entries and no active products. The checklist establishes intended offerings. Dr. Susan still needs to review which items can be booked in each location, who can staff them, what resources they need, and how they are priced.

## The four phases

| Phase | Deliverable | Exit condition |
| --- | --- | --- |
| [1. Book procedures](phase-01-booking.md) | Reviewed appointment templates and a species-filtered list of planned procedures in staff booking | A staff member can book, edit and reschedule the three pilot visit types. A practice reviewer can see exactly what was planned |
| [2. Record care](phase-02-clinical.md) | Carry the booking into the encounter and open the existing clinical workflows from the planned list | A clinician can reconcile planned and actual care for the same patient, including changes and corrections |
| [3. Price services and support procedure visits](phase-03-operations.md) | Reviewed fee links and staging trials for dental, surgery and related tasks | Staff can prepare an estimate and draft invoice and exercise the clinical handoffs from an ordinary visit |
| [4. Connect prescriptions and client communications](phase-04-client-workflows.md) | External-pharmacy prescriptions, secure procedure decisions and payment links, reminders, follow-up and a shared staff status view | A synthetic visit exercises each relevant handoff with an authorized owner and an audit trail |

The [October scheduling worksheet](../2026-10-13-scheduling-tasks/susan-defaults.md) gives Dr. Susan proposed durations and staffing to edit. For the first review, confirm booking duration, eligible location, required role and resource, and which procedures are suggested or optional. The live role check shows Dr. Susan has Admin access. A booking that requires a DVM currently checks for the DVM role separately, so verify the actual clinician assignment before testing that rule.

**Opening pilot** uses draft starters in the Appointment Catalog. The additional draft choices cover second opinions, additional pets, teleconsults, laboratory visits and nonsurgical procedures. The reviewed booking transaction now saves selected procedure IDs, names and versions. After installation and template review in staging, walk through a canine wellness visit, a feline vaccine visit, and a sick visit with a diagnostic add-on.

Catalog and configuration reads were taken from production on December 11. The initial review used `7d44f764`. The operating workflows build on the procedure handoffs merged in #330. [Existing checklist design](../../docs/procedure-catalog.md) · [Appointment catalog design](../../docs/launch-evidence/2026-10-13-appointment-catalog-implementation.md).
