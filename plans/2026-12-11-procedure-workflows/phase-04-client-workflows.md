# Phase 4 · Prescriptions, authorizations, payments and reminders

**Status** First staff handoffs implemented. From an eligible encounter, staff can start an external-pharmacy draft with the correct encounter selected, review that appointment’s reminder jobs, or continue to a manual estimate or an issued invoice for the patient. The existing consent-to-message, approval, and payment delivery checks still govern the client actions. Separate procedure-specific clinical consent, approved pricing links, and hosted delivery acceptance are pending.

Use the appointment and patient encounter as the shared context. Where a handoff has its own record, keep its existing ID, revision, permissions and audit history. The procedure or visit summary can show the resulting status and link staff to the owning workflow. Keep the planned item, actual care, client’s decision, signed prescription and payment independently traceable.

| Handoff | Implementation and evidence |
| --- | --- |
| External-pharmacy prescription | From the relevant encounter, open the existing prescription editor with the patient and visit context. Have the eligible clinician choose and sign the prescription through existing checks, then explicitly release it using the approved external-pharmacy workflow. Use the existing external fulfillment mode. Use the existing prescription encounter reference and check that it matches the originating visit. Store the sign, release, cancellation and replacement evidence separately. |
| Procedure approval and consent | Use the existing published estimate and secure decision link for financial acceptance or decline. Where Dr. Susan requires clinical consent, add a separate procedure-specific approved document and decision bound to the patient, planned procedure/version, authorized owner or agent, and timestamp. Keep the exact accepted terms. Material changes, withdrawal or expiration require staff review and reauthorization when applicable. |
| Payment authorization | From the correct issued invoice or reviewed deposit workflow, use the existing payment delivery workspace to text a secure checkout link to the authorized contact. Confirm payment from the existing processor and reconciliation flow. Payment status is distinct from procedure approval. |
| Appointment reminders | Extend the current appointment reminder source and reviewed SMS policies. Use the saved appointment time and location, refresh pending reminders after rescheduling, and suppress stale ones after cancellation. Keep SMS wording minimal and use secure links for details where appropriate. |
| Preparation, discharge and follow-up | Let staff offer Dr. Susan’s approved instructions, securely release the right documents, and choose an explicit next-visit outcome. Show lab follow-up status or an existing vaccine due plan where relevant. Clinical orders, patient-specific intervals and medications require review in their existing modules. |
| Communications and exceptions | In the staff visit view, show relevant statuses for pending or expired consent, queued/failed delivery, unpaid/reconciled payment, signed/released prescription and upcoming reminders. Show the household communication history and give staff an explicit recovery or follow-up action. Use existing outbox deduplication and delivery receipts. |

## Recipient and release rules

- Text the pet’s authorized owner or agent using the household contact and recorded SMS consent. Recheck contact, patient linkage and suppression at send time. Use a generic notification with a secure link for clinical decisions or card entry. A reply, read receipt or payment confirmation is insufficient evidence of clinical consent.
- Bind approval to the exact published procedure scope and estimate revision where applicable. Show staff who responded, when and to what. Handle wrong recipient, invalid or expired links, nonresponse, decline, changed scope and resend without overwriting history.
- Confirm the approved pharmacy handoff method, clinic consent wording and identity checks, deposit/payment policy, and which reminders and follow-up texts the practice wants. Keep live delivery and payment commissioning under the existing release process.

## Staging acceptance

1. Book a synthetic procedure visit. Confirm the reminder reflects a reschedule and a later cancellation suppresses delivery on that appointment.
2. Text a versioned estimate decision link and a separate procedure consent link to a synthetic authorized contact. Exercise acceptance, decline, scope changes and expired links. Verify staff can distinguish both decisions.
3. Send a test payment link for the correct invoice. Exercise an ambiguous delivery retry, confirm no duplicate send, and reconcile a sandbox payment without changing the consent status.
4. Write and sign an external-pharmacy prescription. Review the distinct release and cancellation statuses. Verify the flow creates no medication reservation, dispense or inventory change.
5. Complete the visit and review procedure completion, any follow-up appointment, client instructions and the prior decisions from the patient encounter. Test opt-out, wrong patient or household, and no-charge/no-send behavior from merely saving a booking.

**Reuse** [Patient workspace](../../docs/patient-360.md) · [Estimate decisions](../../src/hub/features/estimates/EstimateDecisionWorkspace.tsx) · [Payment delivery](../../docs/features/staff-payment-delivery-ui.md) · [Reminder dispatch](../../docs/reminder-dispatch.md) · [Prescriptions](../../src/hub/features/prescriptions/PatientPrescriptions.tsx) · [Secure SMS documents](../../docs/features/document-sms-review.md).
