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

The final candidate adds a paper handoff without a preselected store, chart history and the Whogot prescription report. The following hashes identify the local migration files for this candidate.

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
```

This record covers local behavior. The [staff guide and partner checklist](../features/pharmacy-orders.md) describe the separate provider verification work. No external pharmacy received an order during testing.
