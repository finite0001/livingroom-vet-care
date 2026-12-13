# Outside pharmacy workflow · local verification

On December 13, 2026, the revised pharmacy candidate with independent portal settings based on `f48872f1` was rehearsed on synthetic records. Migration 226, `20261213150000_external_pharmacy_routing.sql`, had SHA-256 `d8581655dff6132493552dbf805128c813dc17b66fd6fc5a80b2dc72cfe5ff1f`.

| Check | Result |
| --- | --- |
| Restore and source checks | All 11 restore checks passed. The pinned CLI recognized 28 statements. The clinical rehearsal verified the complete 226-migration ledger, preserved controlled records and sequences, and cleaned up its database. |
| Clinical rehearsal | All 11 rollback scenarios completed. The staff response parsers accepted actual database responses for seven workflows, including the pharmacy worklist, event receipt and order history. The pharmacy fixture left inventory, dispensing, billing, releases and outbound messages unchanged. The rehearsal made zero provider requests. |
| Simultaneous actions | Nineteen two-session checks on a separate local PostgreSQL 17.11 instance used reduced clinical and booking fixtures. A retry returned the same receipt. Competing updates to one revision yielded a single new event. A cancellation that committed first prevented handoff. A handoff that committed first stayed visible for cancellation follow-up. Disabling one portal left the other available. A change to a portal blocked stale selections, including after reactivation. The scratch instance was removed. |
| Application | The production build, type checks and all 2,856 Node tests passed. Lint reported seven warnings in unchanged files. |
| Browser | 679 tests passed. The existing CloudTalk case was skipped with its provider disabled. Eleven pharmacy cases covered independent switches, administrator restrictions, rejection of excluded providers, both sign-in destinations without patient data or referrers, save recovery, other destinations, earlier submissions, stale and cancelled orders and fresh print copies. Synthetic browser checks intercepted each provider request. |

## Reproduction

Use the [release runbook](../deployment-runbook.md) in an isolated checkout with the required local tools. Keep live configuration and credentials out of the test environment.

```sh
node scripts/narcotics-log/frame-procedure-operations.mjs --check
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --check-source
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --run-synthetic-local --profile clinical
npm run check
npm run test:e2e
```

This record covers local behavior. The [staff guide and partner checklist](../features/pharmacy-orders.md) describe the separate provider verification work. No external pharmacy received an order during testing.
