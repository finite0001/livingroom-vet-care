# Pharmacy orders

Use **Hub → Tools → Pharmacy orders** for signed, noncontrolled prescriptions intended for an outside pharmacy. Start in the patient's chart, from the signed prescription in visit follow-up, or from a linked refill. Staff can search by patient, client, medication, pharmacy or printed order reference.

**Direct transmission is off.** The worklist records actions taken by the practice. Opening a pharmacy website does not transmit an order. Use the existing prescribing and record-release controls for signatures and client copies. A client text or document link cannot substitute for pharmacy delivery.

## Check a patient's history or run an audit

For a refill, open **Medical → Practice prescriptions → Compare prescription history**. Compare the previous orders, then open **View signed snapshot** for the exact prescription, its current status and any recorded dispensing or pickup. A request for a refill is a separate record.

For a practice-wide search, open **Patients → Whogot → Prescription report**. Enter all or part of a medication name, such as *Augmentin*. Add a client or patient name to narrow the results. Search uses the name recorded on the prescription, including items outside the inventory catalog. It does not expand brand names to equivalent drugs. An empty result under one spelling alone cannot rule out a prescription under a different name.

The staff filter finds the prescriber, draft creator and anyone who recorded a dispense, pickup, correction, return, cancellation, replacement or outside handoff step. The latest handoff appears separately so an earlier technician’s work stays searchable. For actions recorded only with a user ID, the report looks up the current staff name. Open the chart or handoff history to review individual actions.

Dates refer to the day the prescription was signed in Colorado. To audit every signed order written here, leave all filters empty and select **Search prescriptions**. **Export all matches CSV** includes every page. Keep the file private. The report includes cancelled and replaced orders. It excludes unsigned drafts and imported outside history.

| Question | Where to check |
| --- | --- |
| Was it prescribed? | **Prescription report** shows one row per signed order. Open the matching chart to check the signed instructions. |
| Did we dispense it? | For **Practice stock**, look at the dispense count, then check the actual quantity, any corrections and returns in the chart. For a list of individual dispensing events, use **Whogot → Care received**. Set **Received as** to **Dispensed** and choose **Search Whogot**. Leave the product blank for all medications. |
| Did the client take it home? | Check the pickup acknowledgement and any amendments. Recording a dispense does not record pickup. |
| Did the outside pharmacy fill it? | The staff history can document delivery or receipt. Confirm fills and remaining refills with the pharmacy. |

In the general chart editor, choose **Practice stock** only when dispensing a stocked product. Record dispensing and pickup separately. **External pharmacy** keeps stock unchanged. The appointment shortcut starts an outside prescription because the practice plans to open without dispensing inventory.

## Choose a practice portal

An administrator can go to **Settings → Pharmacy portals** or use **Pharmacy settings** on the worklist. Vetsource and Vetcove both start off. When the practice has an account, choose **Enable** for that provider, confirm and check its saved state. Each setting applies to the practice and works independently. Enabling a portal adds it to the pharmacy choices. It never creates an account, grants prescribing privileges or enrolls the practice in an automatic service.

To stop using a portal, choose **Disable** and confirm. Check **Follow-up** for orders prepared there. Reselect the pharmacy even if the portal has since been turned back on. An attempt already underway must be reconciled before changing destinations. History stays in the chart. Turning a portal off cannot close a provider session already open elsewhere.

Chewy is excluded. Staff cannot enter it or either managed portal as a custom pharmacy or separate prescribing service.

## A new order

1. Confirm the patient and household, sign the external prescription in the chart and select **Review pharmacy order**. A refill request alone cannot authorize a prescription.
2. Select **Paper for owner** if the client wants a written prescription and will choose a pharmacy later. Otherwise choose the client's pharmacy and verify the method. The previous pharmacy is a suggestion for this patient only. Confirm its details again before saving.
3. The **original signing veterinarian** verifies the order is noncontrolled, checks for prior submission, and selects **Start handoff**. If the practice already submitted this exact order, use **Record earlier submission** with its reference. Never repeat a submission just to create a record.
4. Select **Review handoff details** to check current authorization and see the signed values. Complete the handoff separately. Return and choose **Record submission** or **Record owner handoff** for a signed paper original.
5. Staff can **Confirm receipt** when the pharmacy acknowledges the order. Filling and remaining outside refills stay unknown. The initial setup authorizes only Dr. Susan Edler to sign. Role and current prescribing credentials are checked by the server.

| Destination | How to proceed |
| --- | --- |
| [Vetsource](https://vetsource.com/log-in/) | After review, choose **Open Vetsource**. Sign in with the practice account and match the client, animal and order in Prescription Management. |
| [Vetcove](https://pharmacy.vetcove.com/clinic) | After review, choose **Open Vetcove**. Sign in to the clinic's Home Delivery portal and verify the client, animal and order. |
| [CVS](https://www.cvs.com/content/pharmacy/pet-meds) | Confirm the [specific location](https://www.cvs.com/store-locator/landing). Verify availability and whether the veterinarian should call, fax or provide a paper original. |
| [Walgreens](https://www.walgreens.com/storelocator/find.jsp) or another pharmacy | Check the exact location and method directly with the pharmacy. Confirm a separate fax number for fax orders. |
| Separate e-prescribing service | Choose this only if the practice already has an authorized service and has verified support for this location and veterinary orders. Record the service name and its submission reference. |

## Give the owner a paper prescription

1. For **Paper for owner** or **Paper original**, the signing veterinarian reviews the active order and chooses **Download PDF to sign**. Keep the file on a private practice device. Only an original created through this step gets a seal. Chart copies, faxes and historical handoffs stay separate.
2. Check the practice contact details, Colorado license, date written, patient and owner, medication, strength, form, route, directions, quantity, refills and valid dates. Check the receiving pharmacy’s requirements. Print one original. Sign and date it by hand. The PDF carries no digital certificate or reusable signature image.
3. Compare the printed **Seal ID** with **Paper verification** before handing over the sheet. Keep the QR and the ten digits private. Give the signed original to the owner to take or mail to the pharmacy.
4. Choose **Record owner handoff**. Document the recipient and time. Confirm the signature and the exact Seal ID, then save. The QR becomes usable when this record is saved. Delete the working file. Printing and checking the QR leave dispensing, stock and billing unchanged.

### What a pharmacy can check

Scan the QR on the original. [Check the web address before entering anything](https://consumer.ftc.gov/consumer-alerts/2023/12/scammers-hide-harmful-links-qr-codes-steal-your-information). The live address must be **thelivingroom.vet/rx**. Enter the ten digits beside the QR, including any leading zero. A scan alone reveals no patient information. Anyone with both parts can see the comparison, so treat photos and copies as private.

Compare the patient, species, owner, medication, strength, form, route, directions, quantity, refills, dates, prescriber, license, practice, order reference and Seal ID with the signed original. Inspect the handwritten signature. Only the first eight characters of the order reference appear online. The comparison omits home addresses, client contact details and the rest of the chart. **Close record** when finished. Leaving the tab closes it, and an open result clears after two minutes.

The result describes the signed order at the displayed time. A photocopy can carry the same QR and digits. A previous check could be a repeat review or a copied sheet. It cannot establish who checked, whether a fill occurred or how many refills remain. If anything differs, a previous check is unexpected or the page is unavailable, call the practice using an independently confirmed number. A logo, screenshot or unavailable result cannot establish validity.

### Reprints, lost paper and callbacks

- **Before handoff** — Use **Refresh QR status** if a download was interrupted. Check where the earlier original is. **Confirm replacement** retires its QR as soon as the practice issues the new one, even if the new download is interrupted. Securely discard the superseded sheet. Printing another copy of an existing file reuses its QR.
- **Written pad** — If the service is off or the full text cannot fit safely, use the practice's approved written process. Preserve all directions. Void any unused QR for this attempt before recording a handwritten original. A written pad does not provide online verification.
- **Lost original** — The signing veterinarian can select **Void latest QR** and **Confirm void**. This stops new checks. It leaves the signed prescription intact and sends no notification. Contact the owner and pharmacy if the original may have left the practice. Follow the cancellation or replacement process separately.
- **Verification call** — Follow the practice's caller verification process. In **Pharmacy orders → All**, search the first eight characters of the order reference. More than one order can share a prefix. Compare the full reference, Seal ID, patient, signed details and current status. **Refresh QR status** shows the latest seal's successful check count and last check time. Cancellation, replacement and expiration prevent further matches.

The practice should confirm its paper format and original-signature process before first use. Colorado's [prescription order definition, § 12-280-103(31)(a)](https://olls.info/crs/crs2026-title-12.pdf#page=1311) addresses practitioner signing, patient identification, date and information for dispensing and labeling. The [veterinary board's prescription rule](https://www.sos.state.co.us/CCR/GenerateRulePdf.do?ruleVersionId=12559&fileName=4+CCR+727-1#page=30) addresses the veterinarian-client-patient relationship and providing requested copies. See also the [pharmacy board's order rules](https://www.sos.state.co.us/CCR/GenerateRulePdf.do?ruleVersionId=12670&fileName=3+CCR+719-1#page=6). The template includes the practice's requested license and callback details. It does not certify pharmacy acceptance.

Follow the practice’s separate approved process for controlled or unclassified medications. This feature does not provide [electronic prescribing of controlled substances](https://www.deadiversion.usdoj.gov/faq/epcs-faq.html).

## Follow-up

- **Uncertain outcome** — Leave the handoff open. Check with the pharmacy before taking another action. Select **Confirm unsent** only after the signing veterinarian verifies the order never went out.
- **Pharmacy declined** — Document who confirmed that the order was never filled and will not be filled. Reconfirm the client's choice before changing the pharmacy. Any change to the medication, quantity, directions or refills requires a separate clinical review.
- **Cancelled or replaced** — Check **Follow-up**. A chart change cannot withdraw an order from a pharmacy. Contact the pharmacy when the prior order may have gone out. A currently authorized veterinarian can close that follow-up after documenting the outcome. A replacement's outside handoff stays blocked while an earlier handoff in the chain is unresolved. Check prior outside use separately before any change to practice stock.
- **Interrupted save** — Recover the original action. If no receipt appears, check again or retry the identical entry. A database retry never submits a prescription to a pharmacy.

## Before direct transmission

The practice has not selected a direct connection. Confirm provider access, cost, practice and signer registration, drug coding, and the capabilities of the exact receiving location. Review [Vetsource Prescription Management](https://vetsource.com/products/prescription-management/) or the [Vetcove integration guide](https://integration.vetcove.com/redoc/) for the selected service. For Vetcove, confirm Home Delivery permissions separately from purchasing.

Use a new, explicit authorization for every future electronic transmission. Keep credentials on the server and bind the submission to the signed order, verified destination and unique request ID. Never feed the manual history to a sender. Test acknowledgement, rejection, duplication, cancellation, replacement and downtime with synthetic data before practice and provider sign-off.
