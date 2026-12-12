# Phase 3 · Price services and support procedure visits

**Status** Implemented in the candidate, with practice pricing and staging sign-off pending. See [the visit walkthrough](../../docs/procedure-operations.md). Migration 220 adds reviewed billing decisions, proposal history, existing treatment associations and explicit invoice review. Migration 221 supplies the clinical approval check. Install the complete sequence through 223 before staff use.

## Estimates and invoices

- Review the existing inactive service entries before creating anything. Give each pilot offering an explicit billing decision. Examples include a dedicated service, an included component, a case-specific draft, or a charge from an existing treatment or inventory workflow.
- Link reviewed billable offerings to `catalog_products` service IDs. Begin with the pilot’s approved fees, units and billing rules. Reuse the existing estimate and invoice drafts, product versions, and publication and confirmation steps. Open the draft with suggestions only after explicit staff action.
- For vaccines, reconcile administration and any service fee with the existing treatment charge flow. For dental and surgery, review bundle components and variable quantities before using them. Keep laser series/package design pending review of visit credits, expiration and handling of cancellations or refunds.
- Verify that repeated draft actions do not generate duplicate lines, stale estimates preserve their original version, and completing a procedure leaves charges for staff review. Use staging and the existing payment commissioning controls.

## Dental and surgery pilot

- Pilot one dental treatment booking and one elective soft-tissue surgery, such as COHAT and spay or neuter. Keep the dental consult separate from treatment. Use the ordinary appointment schedule and Dr. Susan’s reviewed time, location and staffing. Record preparation needs in the workflow. Exclude dedicated surgery calendar blocks and reserved surgery resources from this scope.
- Let staff select related reviewed items such as Full-Mouth Dental Radiographs or Pre-Anesthetic Panel when appropriate. Use the existing dental chart, anesthesia record and clinical documentation during the visit. Identify which existing client documents and follow-up workflows should be linked. Have Dr. Susan supply approved practice content before configuring any checklist or client instruction.
- Use the existing operational task workflow for approved prep and turnover checklists. Where staff record actual room use, link turnover to that record. If the practice tracks supply needs, capture a checklist item or exception without holding medication stock. Confirm a consult, cancellation or no-show follows the reviewed task rules.
- Expand next to reviewed imaging, urgent-care, laser and end-of-life visit types. Confirm which of the selected diagnostics are in-house, send-out, or available only when a specific resource or clinician is present. Keep staff booking, capacity and any later public scheduling decision explicit.

**Code** Reuse [billing workspace](../../docs/billing-workspace.md), the native estimate and household invoice workspaces, and the existing [operational task rollout](../../docs/launch-evidence/2026-10-14-operational-tasks-rollout.md). Validate migration and any release through the [deployment runbook](../../docs/deployment-runbook.md).

**Decisions before expansion** Review fees and billable units, technician roles, equipment and locations, how to handle related procedures and packages, and which tasks and client materials Dr. Susan wants linked. Staging acceptance should demonstrate one estimate-to-draft-invoice flow and a dental or surgery schedule-to-chart flow before expanding the catalog.
