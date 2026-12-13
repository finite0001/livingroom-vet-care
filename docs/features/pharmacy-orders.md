# Pharmacy orders

Use **Hub → Tools → Pharmacy orders** for signed, noncontrolled prescriptions filled outside the practice. Start in the patient's chart, from the signed prescription in visit follow-up, or from a linked refill. Staff can also search by patient, client, medication or pharmacy.

**Direct transmission is off.** The worklist records actions taken by the practice. It has no live connection to Chewy, a chain pharmacy, a fax service or a prescription network. Use the existing prescribing and record-release controls for signatures and client copies. A client text or document link cannot substitute for pharmacy delivery.

## A new order

1. Confirm the patient and household, sign the external prescription in the chart and select **Review pharmacy order**. A refill request alone cannot authorize a prescription.
2. Choose the client's pharmacy and verify the method. The previous pharmacy is a suggestion for this patient only. Confirm its details again before saving.
3. The **original signing veterinarian** verifies the order is noncontrolled, checks for prior submission, and selects **Start handoff**. If the practice already submitted this exact order, use **Record earlier submission** with its reference. Never repeat a submission just to create a record.
4. Select **Review handoff details** to check current authorization and see the signed values. Complete the handoff separately. Return and choose **Record submission**. For paper, record when and to whom the original was handed.
5. Staff can **Confirm receipt** when the pharmacy acknowledges the order. Filling and remaining outside refills stay unknown. The initial setup authorizes only Dr. Susan Edler to sign. Role and current prescribing credentials are checked by the server.

| Destination | How to proceed |
| --- | --- |
| [Chewy PracticeHub](https://www.chewy.com/health/practicehub) | An enrolled practice can sign in through **Open Chewy PracticeHub**. Match the client, animal and request in Chewy. Opening the portal passes no order data and records no submission. |
| [CVS](https://www.cvs.com/content/pharmacy/pet-meds) | Confirm the [specific location](https://www.cvs.com/store-locator/landing). Verify availability and whether the veterinarian should call, fax or provide a paper original. |
| [Walgreens](https://www.walgreens.com/storelocator/find.jsp) or another pharmacy | Check the exact location and method directly with the pharmacy. Confirm a separate fax number for fax orders. |
| Separate e-prescribing service | Choose this only if the practice already has an authorized service and has verified support for this location and veterinary orders. Record the service name and its submission reference. |

For fax and paper, the order-copy button obtains fresh signed evidence. Check the pharmacy’s original-signature requirements before use. Follow the practice’s separate approved process for controlled or unclassified medications. This feature does not provide [electronic prescribing of controlled substances](https://www.deadiversion.usdoj.gov/faq/epcs-faq.html).

## Follow-up

- **Uncertain outcome** — Leave the handoff open. Check with the pharmacy before taking another action. Select **Confirm unsent** only after the signing veterinarian verifies the order never went out.
- **Pharmacy declined** — Document who confirmed that the order was never filled and will not be filled. Reconfirm the client's choice before changing the pharmacy. Any change to the medication, quantity, directions or refills requires a separate clinical review.
- **Cancelled or replaced** — Check **Follow-up**. A chart change cannot withdraw an order from a pharmacy. Contact the pharmacy when the prior order may have gone out. A currently authorized veterinarian can close that follow-up after documenting the outcome. A replacement's outside handoff stays blocked while an earlier handoff in the chain is unresolved. Check prior outside use separately before any change to practice stock.
- **Interrupted save** — Recover the original action. If no receipt appears, check again or retry the identical entry. A database retry never submits a prescription to a pharmacy.

## Preparing a direct network connection

No vendor has been selected. [FDB Vela](https://veladocview.fdbhealth.com/fdb-vela-connectivity-guide/working-version/v2026/fdb-velatm-network-connectivity) is one candidate with a published veterinary endpoint. The following items require partner confirmation and separate authorization before any live transmission.

1. [Ask FDB](https://www.fdbhealth.com/about-us/contact-us) about single-practice eligibility, pricing, an implementation agreement, the PetMed specification, test access and onboarding timelines. Ask which Chewy destinations and individual CVS and Walgreens stores accept veterinary orders. Confirm Chewy portal enrollment independently.
2. Match the licensed veterinarian and practice to the [partner's registered provider identity](https://veladocview.fdbhealth.com/fdb-vela-directories-guide/working-version/v2026/provider-prescriber-directory-registration-bulk-upload). Never invent a human NPI for a veterinarian.
3. Match an active [pharmacy directory record](https://veladocview.fdbhealth.com/fdb-vela-directories-guide/working-version/v2026/pharmacy-directory-download) to the verified store, participant and location IDs. Confirm veterinary support and new-prescription capability at that location. Check cancellation support separately. A chain name, phone number or existing pharmacy event cannot authorize a network send.
4. Obtain and validate the partner's coding requirements with the signing veterinarian. The current prescription is manually authored. The [NewRx documentation](https://veladocview.fdbhealth.com/fdb-vela-prescription-routing-implementation-guide-v2-0/working-version/v2026/newrx-message) describes representative drug codes. Never infer them, drug schedules or unit conversions from free text.
5. Keep any future connector on the server. Bind a newly authorized submission to the signed order hash, reviewed destination and an immutable request ID. Preserve network acknowledgement, pharmacy reply, fill, change and cancellation as distinct events. Reconcile an unknown result before retry. Never drain the manual history into a live sender.
6. Use only synthetic records during [partner testing](https://veladocview.fdbhealth.com/fdb-vela-connectivity-guide/working-version/v2026/fdb-velatm-connectivity-overview). Verify delivery, rejection, duplicate and delayed responses, cancellation, replacement and downtime. Obtain practice and provider sign-off before activation.
