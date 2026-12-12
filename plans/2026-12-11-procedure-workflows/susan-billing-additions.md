# Dr. Susan’s additional billing and lab items

**Source** December 11, 2026 email, “LRV IBilling items.” This is a supplement to the [99-item checklist snapshot](selected-procedures.md). Additions and vendor mappings below are implementation candidates for practice review.

| Requested item | Fit with the current catalog | Workflow to build |
| --- | --- | --- |
| Second-opinion exam | New visit reason and potential service item | Review visit duration, clinician and whether outside records are needed. Link the booking, encounter, any reviewed documents and the approved fee. |
| Additional-pet exam | New service concept, with a separate patient encounter | Show related visits under the household, but keep each pet’s appointment, chart, authorizations and performed services attributable to that pet. Review whether sequential slots or a grouped booking is needed and how the fee works. |
| Teleconsult | New visit mode. Booking currently supports clinic and housecall | Add an explicit mode only after reviewing what's eligible, what staff need to document, and how they send the joining instructions. Preserve a real patient encounter and a separate fee decision. |
| Antech laboratory items | 23 lab procedures already selected. The email links the guide and does not specify individual test codes | Map the practice’s opening send-out shortlist against the U.S. guide, keep in-house choices distinct, and use existing manual order and result workflows first. |
| DAPPL combo | Current catalog has DHPP / DAPP and a separate Leptospirosis entry | Add a distinct candidate mapping after confirming the exact product and intended grouping. Link the actual vaccination, inventory or treatment record and reviewed due plan. Review how the combo should bill and how to avoid duplicate component charges. |
| Urgent-care injections | General injection service identified in the email, with examples covering nausea and pain | Link the administered treatment, clinician, and existing medication record. Review any separate administration fee and what is included in it. Keep external take-home prescriptions a separate action. |
| Sedation for anxious pets and nonsurgical procedures | New explicit service. Existing catalog includes specific procedures described as sedated | Record clinician review, clinical documentation, approval where required, actual administration and an approved fee. Keep surgical sedation/anesthesia in its existing surgical charting workflow. Review how to prevent duplicate charges when sedation is included in a procedure. |

## First lab build

1. Use the existing lab-order workspace for manual requisition, accession entry, collection status, private result document and clinician review. Carry the patient, encounter and planned-procedure context when opening it. The public guide is a reference for mapping. Antech’s account permissions and the reviewed integration contract govern electronic ordering and result retrieval.
2. Start the review worksheet with CBC, serum chemistry, pre-anesthetic panels, urinalysis and fecal testing from the selected list. Record the exact provider code and name, species, specimen/handling reference, expected turnaround, in-house/send-out decision, included components and how it bills. The guide lists CBC (T330) and also lists panel choices containing a CBC. Select the practice’s actual options and avoid treating panel components as additional billable items unless explicitly approved. [Antech U.S. Test Guide](https://www.antechdiagnostics.com/test-guide/?post_type=test&test-search=CBC&test-country=united-states)
3. Exercise a synthetic sick visit with one approved lab test. Verify the sequence from planned procedure to placed lab order, collection, accession match, reviewed result and a distinct approved invoice line. Separately verify a corrected or unmatched report, repeated order action and an order canceled before collection. A client notification or release follows the approved result-sharing workflow.

[Current lab workspace](../../docs/lab-work.md) · [Native result review](../../docs/features/native-lab-result-review.md) · [Antech commissioning](../../docs/antech-commissioning.md).
