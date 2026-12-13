# Procedure visits from booking to follow-up

For the practice team · December 12, 2026 · Candidate for rehearsal

Start with the [opening selection](../plans/2026-12-11-procedure-workflows/selected-procedures.md) and [additional offerings](../plans/2026-12-11-procedure-workflows/susan-billing-additions.md). The release adds seven offerings and keeps prior checklist choices. A check mark makes a service available for review. Booking a procedure alone creates no clinical order, signature, charge, prescription, stock reservation or outbound text.

## Set up the opening list

| Where | What to review | What the system keeps |
| --- | --- | --- |
| Procedures → Procedure billing | Choose an active service and approved fee, an included component, case-specific pricing, or an eligible existing treatment charge. Record the reason. | Procedure revision, decision, reviewer and service version. The budget’s $50 technician visit remains a planning suggestion. Approve the actual unit and fee in the service catalog. |
| Tools → Forms & waivers | A veterinarian or administrator reviews the wording once and chooses the procedures that use each section. Staff can read published wording and check signatures. | Each published section, complete procedure form, reviewer, date, review note and client decision. Each included section needs its own answer. |
| Procedures → Laboratory test guide · Antech and in-house | Review the exact test, route, species, provider code, specimen reference, turnaround, included components and billing note. | The mapping version on the manual order. Retire superseded choices. Earlier orders retain their evidence. |
| Appointment catalog → Opening visit types | Review a draft, available procedures, species, duration, staffing and location. Publish only reviewed appointment types. | The published type and the exact selected procedures on each saved appointment. |
| Reminder delivery policies | Review the message and channel separately for clinic visits, house calls and teleconsults. Use a different active template for each mode. Include `{{care_name}}`. | Policy and template versions. House-call and teleconsult delivery require their own enabled policies. Existing house-call jobs need review before cutover. |

The application starts without active form wording or approved fees. An unconfigured procedure has no automated signature requirement. Decide which procedures need consent before offering them. A clinician’s approval of wording is distinct from the client’s signature.

## Manage consent, waivers and liability in one place

Use **Tools → Forms & waivers**. For example, blood testing and urinalysis can each have their own consent and share a single acknowledgment of risks. Revising that acknowledgment once updates both forms when you publish it. Neither procedure loses its own consent.

1. **Wording.** Choose **New section** to start blank or use one of nine optional writing examples. Adapt it to the practice. Use a short title for staff and put everything the client should read in **Client wording**. Save the draft. Only veterinarians and administrators see drafts. Review the clinical language with Dr. Susan and have Colorado counsel review waivers and liability wording before publication.
2. **Review & publish.** Check the exact wording, the affected procedures and the count of open requests. Expand a procedure to compare the previous and proposed forms. Record the reason for approval and confirm. A new section stays unassigned until you choose procedures. Revising a shared section updates every linked, currently offered procedure together. If someone else changed a form, refresh and review again.
3. **By procedure.** Filter by category, name or form status. Select one procedure or all matching procedures. Selections persist across filters, so check the full selection before applying. Every form needs consent. Add, keep, replace or remove an optional waiver or liability acknowledgment as appropriate. Preview and confirm. Check **Needs review** before reusing a previously disabled procedure. Use history to see earlier versions.
4. **Send & track.** Find a scheduled visit by Mountain date, pet, owner, procedure or signature status. Open the visit to verify the signer, share the private link or review delivery and the client’s decision. **Daily communications** and **Message Templates** also lead here. The same form is available from the appointment and chart. The signing page and printable record use the exact version issued for that visit.

**Publishing sends no messages.** Review affected open visits under **Changed since issue** or **Needs review**. Earlier links cannot authorize the revised form. Verify the new request and recipient before sending another link. Completed care retains the original signed wording. A signed form does not grant texting permission, approve an estimate or authorize a payment. Keep form wording, private links and verification codes out of reusable messages and appointment reminders.

## Work through a visit

1. **Book the patient.** In Schedule, choose a reviewed type and location. Add planned procedures for this patient. For an additional pet, book a separate appointment and link the other pet’s visit in the same household. For a teleconsult, reopen the saved appointment and record the phone or secure video details in **Private joining instructions**. Share them privately using the practice’s verified handoff. Ordinary appointments cover surgery without special calendar blocks. A teleconsult uses no travel time or physical resource.
2. **Set the reminders.** Choose 48 and 24 hours, 24 hours only, custom lead times or off. Check the Denver dates before saving and use **Preview saved reminders** afterward. Past times are skipped. Rescheduling replaces obsolete jobs. Cancellation, no-show or completion suppresses pending reminders. Verify current consent, suppression, template, policy and provider eligibility.
3. **Review the plan.** Open **Visit review, consent and follow-up** from the saved appointment or linked encounter. Confirm the patient and household. Resolve any difference between the saved booking and chart before recording outcomes. Planning a lab, vaccine or prescription never records that care was given.
4. **Prepare the estimate if needed.** From the linked encounter, review the billing decision, quantity, service and price, then save the draft. Check every line, terms and the published document. Confirm the authorized recipient before activating a private decision link. Use **Text a secure link** for a separate review of the primary number. Acceptance covers the published financial terms only. If a proposal changes, withdraw the old publication and handle its draft before issuing a replacement.
5. **Request clinical approval.** Once the visit and any linked estimate are current, verify the owner or authorized agent, authority and contact details. Choose a validity window of 24 hours, 3, 7 or 30 days covering the appointment. Share the link privately. Give the eight-digit code separately in person or on a verified voice call. Never put the code in a text, clinical note or link. The client verifies their name and relationship, reviews each section, answers individually and signs. Check the saved decision in the visit review.
6. **Record care.** Use the linked lab, treatment, imaging, dental or anesthesia workspace as appropriate. In the open chart, a DVM or technician can record performed, deferred or skipped care with a note. Link the matching supporting record where available. Corrections retain history. Required approval must be current for a performed outcome. Record actual administrations through the treatment workflow. Write take-home medications as external-pharmacy prescriptions. Use [Pharmacy orders](features/pharmacy-orders.md) to track the handoff after signature. Client release and pharmacy confirmation remain separate.
7. **Review charges.** Open the household draft invoice. Confirm the patient, services, existing treatment charges and total. A proposal can be removed before issuance without removing unrelated lines. Correct a treatment association through the reviewed workflow. Its real charge and inventory history remain intact. Issue only the reviewed version after applicable financial and clinical approvals. A change to the plan, price or version requires review again.
8. **Request and reconcile payment.** Open [payment delivery](features/staff-payment-delivery-ui.md) on the issued invoice. Choose one to seven days. Confirm the exact Mountain time shown on the saved access record, the recipient, balance and secure checkout message. Keep card data outside messages. Confirm settlement from the recorded payment and reconciliation state. A delivered link alone leaves the balance outstanding.
9. **Close the loop.** Review results, external prescriptions, patient documents and release history. Release only the intended current document through its own review. Select the next appointment, follow up later or record a decline. Confirm vaccine due plans separately. The visit summary links to household messages, invoices and the underlying patient records.

## Exceptions to rehearse

| Staff sees | Action |
| --- | --- |
| Missing consent to text, suppression or a shared number | Verify the household and primary contact, follow the practice’s consent process and reopen the review. Keep private links out of free-text messages. |
| Wrong recipient, expired link, declined or withdrawn approval | Stop and review the history. Resolve identity and scope, then issue a new request only when appropriate. After five verification failures the request limits attempts for the remainder of the 15-minute window. |
| Time, patient details, terms, plan or estimate changed | Check the current booking and linked estimate. Preserve prior evidence and request a new signature when the saved approval is stale. |
| Provider accepted, delivery uncertain or failed after an attempt | Check the outbox and provider evidence first. Avoid a second send while the result is uncertain. The original issuer can review a new send after confirmed delivery or a failure before an attempt. |
| Payment needs reconciliation | Resolve the discrepancy in the payment workspace before collecting again. Keep the original invoice, checkout and payment evidence. |
| Treatment charge appears twice | Match the existing treatment to its intended procedure. Review included services and combination products before posting. Keep the actual treatment record. |

## Installation and verification

The [local rehearsal record](launch-evidence/2026-12-12-procedure-operations.md) covers the signed visit, invoice, simulated payment, reminder replacement and separate-pet booking.

Follow the [release runbook](deployment-runbook.md). Verify the target project, current ordered prefix, backup and recovery access, code revision and provider gates before any hosted write. The procedure foundations run through migration 218. Check the installed migrations below and apply only the missing suffix in order.

| Position | Migration | Adds |
| ---: | --- | --- |
| 219 | `20261212200503_procedure_services_and_reminders.sql` | Offerings, booking modes, separate reminder policies and test mappings |
| 220 | `20261212200506_procedure_billing.sql` | Reviewed service decisions, linked estimates, proposed invoice lines and treatment matching |
| 221 | `20261212200510_procedure_authorizations.sql` | Versioned forms and scoped requests, signatures, revocation and closeout evidence |
| 222 | `20261212200514_procedure_communications.sql` | Consent-aware decision messages, delivery checks and redaction |
| 223 | `20261212201937_procedure_visit_review.sql` | Shared visit summaries, supporting records and outcome history |
| 224 | `20261212223200_payment_collection_preview.sql` | Staff-only preview of the current invoice balance and payment expiry using database time |
| 225 | `20261213034735_procedure_form_library.sql` | Central sections, approvals, procedure assignments, history and visit signature queue |
| 226 | `20261213150000_external_pharmacy_routing.sql` | Signed external order worklist, owner paper handoff, optional Vetsource and Vetcove portals and cancellation follow-up |
| 227 | `20261213160000_prescription_report.sql` | Staff search of signed in-house and external orders with separate dispensing, pickup, correction, return and handoff evidence |

For an installation already at 225, apply 226 and 227 in order and publish the matching staff screens through the release process. Neither requires a provider connection or Edge deployment. Verify that both switches in **Settings → Pharmacy portals** start off. Verify staff preparation, signer-only handoff, the paper prescription, confirmation, refusal, access changes and cancellation with synthetic records. In **Whogot → Prescription report**, check signed orders for both destinations against the chart and CSV. Leave both portals and direct transmission off at release.

For an installation already at 224, coordinate 225 with the new staff screens. It retires the old staff publication entry point. The latest approved form for each procedure is linked to its own sections without changing its revision or assuming that identical phrases should be managed together. Prior signatures and older versions stay in place. Verify the existing forms, then explicitly assign shared sections wherever appropriate. No example is installed as approved wording. The library reuses the existing authorization and messaging functions.

Keep delivery disabled while staging the complete sequence and matching function bundles. Add `procedure-authorization`. Rebuild `dispatch-outbox`, `prepare-payment-delivery`, `cloudtalk-webhook`, `twilio-inbound-sms`, `agentmail-inbound-webhook`, `capture-inbound-attachment`, `process-inbound` and `resend-delivery-webhook` for the affected imports. Preserve each function’s gateway setting from [config.toml](../supabase/config.toml). The private client endpoint validates the capability and verification code internally. Its staff actions validate the caller with Auth and use that caller’s permissions.

For a separately authorized rehearsal, configure the exact trusted HTTPS site origin, active key version and an independent version-to-base64 key map for each of `PROCEDURE_AUTHORIZATION` and `ESTIMATE_DECISION`. Use the suffixes `_ORIGIN`, `_ACTIVE_KEY_VERSION`, `_KEYS`, `_PUBLIC_ENABLED` and `_ISSUANCE_ENABLED`. Use separate random 32–64 byte keys. Preserve older versions while valid links exist. Store keys only in server secrets. Keep issuance, public access, `PROCEDURE_TEXT_DELIVERY_ENABLED`, outbound delivery and payment commissioning under their separate controls. Verify the private routes’ no-store and no-referrer headers. Never capture live links, verification codes or signing keys in release evidence.

Run the owned local clinical rehearsal against the complete pinned ledger. The [rollback tests](../tests/procedure-operations/) exercise scheduling, billing, authorization, communication, outcomes, payments, external prescriptions and treatment reconciliation. The rehearsal also passes database responses into the staff screen parsers. The native pickup and return profiles check the [prescription report](features/pharmacy-orders.md) against the same signed order immediately after dispensing and after later staff actions.

Check previous-client appointment and household lookups during rollout. Verify opt-outs and stale sources, denial paths, duplicate actions, receipt recovery and an uncertain delivery. Exercise the [staging scenarios](../plans/2026-12-11-procedure-workflows/phase-04-client-workflows.md#staging-acceptance) using synthetic records and approved test channels only. Staff sign-off, real delivery, electronic lab exchange and live payments remain separate release decisions.
