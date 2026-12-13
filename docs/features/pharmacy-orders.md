# Pharmacy orders

Use **Hub → Tools → Pharmacy orders** for signed, noncontrolled prescriptions filled outside the practice. Start in the patient's chart, from the signed prescription in visit follow-up, or from a linked refill. Staff can also search by patient, client, medication or pharmacy.

**Direct transmission is off.** The worklist records actions taken by the practice. Opening a pharmacy website does not transmit an order. Use the existing prescribing and record-release controls for signatures and client copies. A client text or document link cannot substitute for pharmacy delivery.

## Choose a practice portal

An administrator can go to **Settings → Pharmacy portals** or use **Pharmacy settings** on the worklist. Vetsource and Vetcove both start off. When the practice has an account, choose **Enable** for that provider, confirm and check its saved state. Each setting applies to the practice and works independently. Enabling a portal adds it to the pharmacy choices. It never creates an account, grants prescribing privileges or enrolls the practice in an automatic service.

To stop using a portal, choose **Disable** and confirm. Check **Follow-up** for orders prepared there. Reselect the pharmacy even if the portal has since been turned back on. An attempt already underway must be reconciled before changing destinations. History stays in the chart. Turning a portal off cannot close a provider session already open elsewhere.

Chewy is excluded. Staff cannot enter it or either managed portal as a custom pharmacy or separate prescribing service.

## A new order

1. Confirm the patient and household, sign the external prescription in the chart and select **Review pharmacy order**. A refill request alone cannot authorize a prescription.
2. Choose the client's pharmacy and verify the method. The previous pharmacy is a suggestion for this patient only. Confirm its details again before saving.
3. The **original signing veterinarian** verifies the order is noncontrolled, checks for prior submission, and selects **Start handoff**. If the practice already submitted this exact order, use **Record earlier submission** with its reference. Never repeat a submission just to create a record.
4. Select **Review handoff details** to check current authorization and see the signed values. Complete the handoff separately. Return and choose **Record submission**. For paper, record when and to whom the original was handed.
5. Staff can **Confirm receipt** when the pharmacy acknowledges the order. Filling and remaining outside refills stay unknown. The initial setup authorizes only Dr. Susan Edler to sign. Role and current prescribing credentials are checked by the server.

| Destination | How to proceed |
| --- | --- |
| [Vetsource](https://vetsource.com/log-in/) | After review, choose **Open Vetsource**. Sign in with the practice account and match the client, animal and order in Prescription Management. |
| [Vetcove](https://pharmacy.vetcove.com/clinic) | After review, choose **Open Vetcove**. Sign in to the clinic's Home Delivery portal and verify the client, animal and order. |
| [CVS](https://www.cvs.com/content/pharmacy/pet-meds) | Confirm the [specific location](https://www.cvs.com/store-locator/landing). Verify availability and whether the veterinarian should call, fax or provide a paper original. |
| [Walgreens](https://www.walgreens.com/storelocator/find.jsp) or another pharmacy | Check the exact location and method directly with the pharmacy. Confirm a separate fax number for fax orders. |
| Separate e-prescribing service | Choose this only if the practice already has an authorized service and has verified support for this location and veterinary orders. Record the service name and its submission reference. |

For fax and paper, the order-copy button obtains fresh signed evidence. Check the pharmacy’s original-signature requirements before use. Follow the practice’s separate approved process for controlled or unclassified medications. This feature does not provide [electronic prescribing of controlled substances](https://www.deadiversion.usdoj.gov/faq/epcs-faq.html).

## Follow-up

- **Uncertain outcome** — Leave the handoff open. Check with the pharmacy before taking another action. Select **Confirm unsent** only after the signing veterinarian verifies the order never went out.
- **Pharmacy declined** — Document who confirmed that the order was never filled and will not be filled. Reconfirm the client's choice before changing the pharmacy. Any change to the medication, quantity, directions or refills requires a separate clinical review.
- **Cancelled or replaced** — Check **Follow-up**. A chart change cannot withdraw an order from a pharmacy. Contact the pharmacy when the prior order may have gone out. A currently authorized veterinarian can close that follow-up after documenting the outcome. A replacement's outside handoff stays blocked while an earlier handoff in the chain is unresolved. Check prior outside use separately before any change to practice stock.
- **Interrupted save** — Recover the original action. If no receipt appears, check again or retry the identical entry. A database retry never submits a prescription to a pharmacy.

## Before direct transmission

The practice has not selected a direct connection. Confirm provider access, cost, practice and signer registration, drug coding, and the capabilities of the exact receiving location. Review [Vetsource Prescription Management](https://vetsource.com/products/prescription-management/) or the [Vetcove integration guide](https://integration.vetcove.com/redoc/) for the selected service. For Vetcove, confirm Home Delivery permissions separately from purchasing.

Use a new, explicit authorization for every future electronic transmission. Keep credentials on the server and bind the submission to the signed order, verified destination and unique request ID. Never feed the manual history to a sender. Test acknowledgement, rejection, duplication, cancellation, replacement and downtime with synthetic data before practice and provider sign-off.
