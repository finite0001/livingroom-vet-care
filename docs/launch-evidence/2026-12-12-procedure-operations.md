# Procedure visits · local rehearsal, December 12, 2026

[Staff walkthrough](../procedure-operations.md) · [Additional services and lab review](../../plans/2026-12-11-procedure-workflows/susan-billing-additions.md) · [Candidate #331](https://github.com/finite0001/livingroom-vet-care/pull/331)

This is engineering evidence for the procedure candidate through migration 223, including the CloudTalk payment review fix. The app source is identified by the [candidate manifest](../../scripts/narcotics-log/accessibility-20261201-candidate-source.json). The [staging scenarios](../../plans/2026-12-11-procedure-workflows/phase-04-client-workflows.md#staging-acceptance) and practice approvals remain separate.

## What ran

The supplementary browser exercise used a local build, disposable Supabase Auth, PostgREST and PostgreSQL, synthetic patients and a DVM with administrator permissions. A separate 390-pixel client browser reviewed private links. The browser harness routed the relevant Edge handlers locally and blocked external requests. A test transport returned simulated CloudTalk acceptance. A simulated checkout returned matching test payment evidence. The real database functions recorded the results. Scheduled workers were disabled. The test advanced selected reminder jobs directly and invoked the queue and dispatcher explicitly.

| Exercise | Observed result |
| --- | --- |
| Staff access | Typed sign-in returned to the protected procedures page. This covers a local synthetic account only. |
| Estimate and procedure | The owner accepted the published estimate. The clinical form still required a separate response. Incorrect code entry failed. The reviewed procedure text contained the private link and omitted the verification code. |
| Signature | The client reviewed separate consent, waiver and liability sections. None started checked. Submission required all responses. The chart reflected the signed decision. A separate withdrawal exercise preserved the decision history and highlighted it for staff. |
| Charge and settlement | Staff recorded the performed outcome, expanded **Estimates and payment**, reviewed the linked procedure and issued a single test invoice for $12.34. The balance stayed outstanding after the payment text and when the owner opened its link. One simulated checkout settled the balance. The chart retained the estimate acceptance and clinical approval independently. The test price has no connection to practice fees. |
| Teleconsult | Staff reviewed a dedicated SMS policy, booked a remote visit, saved private instructions and previewed two reminders. Moving the visit by 30 minutes retired both original jobs. The replacement jobs moved by 30 minutes. The first test message matched the updated Denver-time preview and excluded the private instructions and clinic street address. A second queue run added zero duplicates. |
| Additional pet and cancellation | Staff linked a separate appointment for the other household pet. Canceling the teleconsult prevented the second queued reminder from reaching the test transport. The other pet stayed scheduled. |
| Manual lab order | A reviewed synthetic Antech mapping populated a new manual order and retained the selected test name. A due reminder was optional and started off. No electronic lab order or live result exchange occurred. |

## Findings and repeatable checks

The administrator menu originally placed **Sign out** below the phone screen. At 320 × 568, **Procedures** was also out of reach. The [mobile navigation test](../../e2e/hub-linkage.spec.ts) failed before the fix and passed with a scrollable menu and a fixed sign-out button. A synthetic administrator signed in through the protected route, reloaded it, opened it in a second tab, navigated between Care reminders and Procedures, signed out, verified the second tab required authentication on reload and signed in again. This used local Auth and a mobile Chromium viewport.

An additional disposable install began at migration 214 with scheduled workers paused. Supabase CLI 3.4.0 applied the nine pending files. Their stored SQL matched the independently tested 223-migration build. A rollback-only rehearsal included the 99 opening services and seven additions, appointment changes, manual lab mapping, clinical and financial decisions, a reviewed invoice, external prescribing and a deferred follow-up. Entering the owner's address before the signature preserved approval through visit completion. Editing the address after signing required a fresh review. No test user, appointment, invoice or outbox entry remained.

The original browser payment review hashed every text as a Twilio form. A CloudTalk capture uses JSON, so the exact-message review rejected it. The browser now selects the serializer from the saved sender. The [unit test](../../tests/payments/delivery.test.ts) failed before this change and passed afterward. It rejects substitution of a Twilio digest for a CloudTalk message. The [browser recovery test](../../e2e/payment-delivery.spec.ts) exercises both providers after lost preparation and queue responses.

The [rollback scenarios](../../tests/procedure-operations/) exercise appointment changes, linkage across patients, treatment reconciliation, external prescriptions, stale and withdrawn consent, wrong recipients, repeated actions and settlement. Run the owned clinical rehearsal and the [release checks](../deployment-runbook.md) on the candidate before installation. The supplementary browser exercise above used a disposable harness. Its local transport receipt provides no evidence of handset delivery, payment processing by a live provider, hosted configuration, staff review of wording or legal approval.

No production configuration, hosted patient records or provider settings were changed by these exercises. Keep provider delivery and live charging disabled until their own commissioning decisions.
