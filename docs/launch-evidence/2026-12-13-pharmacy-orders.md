# Outside pharmacy workflow · local verification

## Initial portal checks

These results describe the earlier local portal revision. The paper and reporting revision below supersedes it before any hosted installation.

On December 13, 2026, the revised pharmacy candidate with independent portal settings based on `f48872f1` was rehearsed on synthetic records. Migration 226, `20261213150000_external_pharmacy_routing.sql`, had SHA-256 `d8581655dff6132493552dbf805128c813dc17b66fd6fc5a80b2dc72cfe5ff1f`.

| Check | Result |
| --- | --- |
| Restore and source checks | All 11 restore checks passed. The pinned CLI recognized 28 statements. The clinical rehearsal verified the complete 226-migration ledger, preserved controlled records and sequences, and cleaned up its database. |
| Clinical rehearsal | All 11 rollback scenarios completed. The staff response parsers accepted actual database responses for seven workflows, including the pharmacy worklist, event receipt and order history. The pharmacy fixture left inventory, dispensing, billing, releases and outbound messages unchanged. The rehearsal made zero provider requests. |
| Simultaneous actions | Nineteen two-session checks on a separate local PostgreSQL 17.11 instance used reduced clinical and booking fixtures. A retry returned the same receipt. Competing updates to one revision yielded a single new event. A cancellation that committed first prevented handoff. A handoff that committed first stayed visible for cancellation follow-up. Disabling one portal left the other available. A change to a portal blocked stale selections, including after reactivation. The scratch instance was removed. |
| Application | The production build, type checks and all 2,856 Node tests passed. Lint reported seven warnings in unchanged files. |
| Browser | 679 tests passed. The existing CloudTalk case was skipped with its provider disabled. Eleven pharmacy cases covered independent switches, administrator restrictions, rejection of excluded providers, both sign-in destinations without patient data or referrers, save recovery, other destinations, earlier submissions, stale and cancelled orders and fresh print copies. Synthetic browser checks intercepted each provider request. |

## Printable originals and prescription audit

This earlier candidate added a paper handoff without a preselected store, chart history and the Whogot prescription report. It was superseded locally by the sealed paper revision below. Retain these hashes only to identify the earlier rehearsal.

| Migration | CLI statements | SHA-256 |
| --- | ---: | --- |
| `20261213150000_external_pharmacy_routing.sql` | 28 | `ae281599806e630e7805eb213c7205e69008ef21dbd9940f364dd7ef94b22d5c` |
| `20261213160000_prescription_report.sql` | 3 | `fc33fca43b0ee9f93685d5ff47bb707c4c57dff60430da7818dcea1f7f61a5a4` |

| Check | Result |
| --- | --- |
| Database | The complete 227-migration rehearsal preserved controlled records and sequences across both migrations. All 11 rollback scenarios and seven staff response checks passed, including a real report response with a cancelled order, a paper handoff and a signed stock order awaiting dispensing. The owned project was cleaned up and made zero provider requests. |
| Stock | The native pickup and correction profile and both native return profiles passed under synthetic local sign-in. The same order at dispensing time showed one dispense and no later actions. At the end, the pickup profile showed one pickup and one correction. Each return profile showed one intake, including the one with a separately recorded discrepancy. The staff parser verified each response. |
| Search | An earlier technician remained searchable after another employee resolved the order. A lookup by full reference or eight-character prefix found a cancelled prescription. Drafts stayed out of the report. New orders did not change earlier results when the search crossed the 100-row page boundary. |
| Application | Type checks, the production build and 2,865 Node tests passed. Lint reported seven warnings in unchanged files. The barcode scanner simulation passed. The package audit still reported pre-existing dependency alerts. No new alert involved the PDF writer. |
| Browser | 690 scenarios passed. The disabled CloudTalk case was skipped. A 101-order CSV export included the final page. The download stopped on changed records, staff identity or page exit. The browser verified the exact patient and prescription on a chart link, including an older order. |
| Paper | A fictional Letter-size original rendered on one page. Both the rendered page and extracted text were checked. The download required fresh signer, order and handoff checks. An unsupported character or text too long for one sheet required a written original. A paper handoff recorded neither an external fill nor a practice pickup. |
| Reproducibility | All 11 restore checks, 151 local database tooling tests and two CLI framing tests passed. The offline call test confirmed the ten synthetic cases reproduced the prior bundle exactly after substituting the previous lockfile hash. Provider admission stayed off. |

The paper review verifies layout and software behavior only. The practice still needs to review its signed originals with receiving pharmacies before use.

## Sealed paper originals

The following files supersede the earlier local versions before any hosted installation. The added field on 226 carries the exact paper seal at handoff. Migration 228 checks it under the same lock used to record the handoff. The report in 227 is unchanged.

| Migration | CLI statements | SHA-256 |
| --- | ---: | --- |
| `20261213150000_external_pharmacy_routing.sql` | 28 | `00be21386fcef673f661d0953ced95eee98ce32d6ca8218be34dca6a30214c6b` |
| `20261213160000_prescription_report.sql` | 3 | `fc33fca43b0ee9f93685d5ff47bb707c4c57dff60430da7818dcea1f7f61a5a4` |
| `20261213170000_prescription_seals.sql` | 21 | `ebe059f4628c3eba7521639a78fa481cac593ab13c685f0a247b186ec02db257` |

| Check | Local result |
| --- | --- |
| Clinical rehearsal | Supabase CLI 2.118.0 verified all 228 migrations. Migration 226 through 228 preserved controlled records and sequences. All 11 rollback scenarios and seven response checks passed, including the seal receipt and limited public projection. The disposable database was cleaned up with zero provider calls. |
| Pickup and returns | The native pickup and annotation profile and both return profiles, including the discrepancy case, each verified the full 228-migration installation and the prescription report under synthetic staff sign-in. All three cleaned up with zero provider requests. |
| Printed record | A fictional one-page PDF used the reviewed practice mark and an unregistered QR. An additional 16 random QR patterns each decoded to the exact expected link at 96, 150, 200 and 300 dpi. Apple Vision matched all 64 grayscale renders. A portable test independently decodes the vector runs in the finished PDF and checks the margin, error correction and separate ten digits. No physical printer was tested. |
| Handoff | A separate PostgreSQL 17 fixture connected the HTTP handler to the native procedures through a local adapter with synthetic staff identity. Two new PDFs were rendered and read back with Apple Vision at 150 dpi. Both were unavailable before handoff. After handoff the superseded original and incorrect code failed. The current record matched the signed patient, owner, drug, directions, license and references. Two successful checks advanced the count. Voiding the QR stopped the next check. The fixture and private socket were removed. |
| Simultaneous actions | Five two-session checks serialized competing reprints, either order of reprint and delivery, two successful checks and withdrawal during a check. The checks reported zero and one previous check respectively. A stale review could not activate a newer original. |
| Privacy | A scan alone, an absent or wrong code, a cancelled or replaced order, an inactive signer, an archived patient, an expired or revoked seal and a malformed response exposed no comparison. A correct pair discloses the names and signed details necessary to compare with the sheet. A copy bearing both credentials can also be checked. The result gives no fill history or authorization to dispense. |
| Message handling | Six inbound function bundles built with the frozen lock. The compiled Twilio, CloudTalk and inbound processing handlers included the new prescription link redaction. The other three imported shared utilities without compiling the message text path. Tests covered redaction in message history and the preservation of other private link rules. |
| Application | Node 22.23.3 passed all 2,881 tests. Type checks, lint and the production build passed with seven existing lint warnings. The local inventory scanner passed 16 simulated checks. The locked Deno 2.9.6 check and all four isolated procedure bundles passed. The root Deno lock now lists the previously added PDF writer. |
| Browser | 713 Chromium scenarios passed. The existing disabled CloudTalk case was skipped. WebKit formats the date with “at” instead of a comma. After accepting either separator while checking the exact Colorado timestamp, all 42 focused WebKit and Firefox scenarios and all 36 Chromium pharmacy and verification scenarios passed. The built site separately displayed the matching fictional record without using browser storage. |
| Source controls | All 11 restore checks, 151 database tooling tests and two CLI framing tests passed. The pinned source check includes the staff and public code, local logo, verification function, shared dependencies and hosting headers. |

The comparison tests used synthetic data. They do not establish pharmacy acceptance, a physical signature or the uniqueness of a paper sheet. Keep both switches off until the [staged commissioning checks](../procedure-operations.md#commission-paper-verification) and practice approval.

## Reproduction

Use the [release runbook](../deployment-runbook.md) in an isolated checkout with the required local tools. Keep live configuration and credentials out of the test environment.

```sh
node scripts/narcotics-log/frame-procedure-operations.mjs --check
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --check-source
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --run-synthetic-local --profile clinical
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --run-synthetic-local --profile native_pickup_annotation
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --run-synthetic-local --profile native_return_v1
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --run-synthetic-local --profile native_return_v2_discrepancy
npm run check
npm run test:e2e
python3 -B scripts/verify-procedure-edge-isolation.py
SCANNER_RUN_SYNTHETIC_LOCAL=true node tests/inventory/scanner-browser.mjs
```

This record covers local behavior. The [staff guide and partner checklist](../features/pharmacy-orders.md) describe the separate provider verification work. No external pharmacy received an order during testing.
