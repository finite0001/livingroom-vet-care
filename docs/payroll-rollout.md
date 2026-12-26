# Time, leave and payroll rollout

Status: source only. Nothing here has been applied to staging or production.
Follow the [deployment runbook](deployment-runbook.md) for targets, authority and evidence. This page adds only what is specific to this feature.

## Migration order

Main ends at 228, `20261213170000_prescription_seals.sql`. Apply these after it, in this order:

| No. | Migration | Adds | State |
| --- | --- | --- | --- |
| 229 | `20261223100000_workforce_time_and_leave.sql` | Private `workforce` schema, time and leave records, `workforce_read` and `workforce_command`, one paused hourly job | In this branch |
| 230 | `20261223100100_workforce_people.sql` | Pay rates, bonuses, payroll snapshots, benefit forms, peer reviews, private `staff-benefits` file bucket | In this branch |
| 231 | `20261224100000_scheduling_safety.sql` | Scheduling, not payroll: client confirmations, text opt-out review, automated message hours. Moves after the payroll steps if they land first | In this branch |
| 232 | `20261224150000_recorded_payments.sql` | Billing, not payroll: payments taken in person, and fixing a draft invoice. Moves after the payroll steps if they land first | In this branch |
| 233 | `20261224160000_clinic_settings.sql` | Clinic settings, not payroll: saved clinic details, who may change prices, staff departure list. Applied together with 232, 234 and 235; for the order, see [Clinic settings](clinic-settings.md) | In this branch |
| 234-238 | `20261224165000` to `20261224169000` | Clinic day fixes, security, recovery, sign-off and role limits, not payroll | In this branch |
| 239 | `20261224180000_payroll_time_rules.sql` | Breaks, overtime and wage rules | In this branch |
| 240 | `20261224180100_payroll_sick_leave.sql` | Hours-based sick leave, one more paused hourly job | In this branch |
| 241 | `20261224180200_pto_accrual.sql` | PTO earned per hour worked, by group. Replaces three sick leave functions | In this branch |
| 242 | `20261224180300_payroll_handoff.sql` | Adjustments, reimbursements and frozen payroll runs | In this branch |
| 243 | `20261224180400_payroll_codes.sql` | Column names for the Auris file ([guide](auris-payroll-setup.md)) | In this branch |
| Later | Staff checklists, background checks, team, clinical tools and backups | Not in this branch | Planned |

Release 239 and 240 together: the leave screen expects both. If another migration ships first, move these dates and numbers past it.

229 and 230 do not replace existing tables or functions. 230 adds policies to `storage.objects` that limit only the `staff-benefits` bucket. Each planned migration needs its own review before it joins this list as built.

## Add a migration to the release checks

Do this once per migration, in timestamp order. Numbers must be continuous: 231, then 232, and so on.

1. Add the file name to `sources` in `scripts/workforce/frame-migrations.mjs`.
2. Add `number: "file name"` to `WORKFORCE_STEPS` in `scripts/narcotics-log/prefix_view.py`.
3. Add the number to `WORKFORCE_EFFECTS` in `scripts/narcotics-log/beta_rehearsal.py`:
   - `additions`: every new table and the number of rows the migration puts in it.
   - `appended`: rows added to tables that already existed, such as `storage.buckets` or `cron.job`.
   - `sequences`: only if it adds an identity column or schedules a job. Copy `workforce_sequences`.
4. In `tests/restore/current-migration-guards.test.ts`, raise the count and add the file name to the end of the list.
5. If the migration schedules another job, add its paused state to the check in `install_workforce`.

After every migration and every source change is in place, build the receipts once:

```sh
node scripts/narcotics-log/frame-cli.mjs --write-candidate
node scripts/narcotics-log/frame-hosted-history.mjs --write-candidate
node scripts/workforce/frame-migrations.mjs --write-candidate
rm scripts/narcotics-log/accessibility-20261201-candidate-source.json
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --capture-source
```

Then check them:

```sh
node scripts/workforce/frame-migrations.mjs --check
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --check-source
python3 -B -m unittest discover -s scripts/narcotics-log -p 'test_*.py'
node --experimental-strip-types --test tests/restore/current-migration-guards.test.ts
```

- The first two commands write ignored local files that the source list includes. Run them before `--capture-source`, or CI will disagree with the list.
- The source list covers all of `src`, the migrations and `scripts/narcotics-log`. Any later edit there means repeating the `rm` and `--capture-source` steps. Remove `.DS_Store` files first.
- A receipt is never overwritten. If an unreleased migration changed, or its number moved, delete its old `scripts/narcotics-log/*-migration<number>.json` before writing. Never do this for a migration that has been applied anywhere hosted.
- CI runs `scripts/workforce/verify.py` and every `scripts/workforce/verify_*.py` automatically.

## Staging first

Staging is `kothoqicubowyhwfsrte`. Production is `mgadheotkdnrsatfivjy`. Confirm the project reference before every command.

1. Pin the exact release commit and confirm all required checks passed on it.
2. Read the staging migration ledger. It must match the repository through 228. If it does not, stop and settle the gap first; the runbook has separate steps for migrations 206-209.
3. Confirm a current backup and that it can be restored.
4. Apply the new migrations in order with the reviewed rollout process.
5. Check on staging:
   - Signed-out users cannot call the new functions, and no app role can read a `workforce` table directly.
   - An employee sees only their own requests, balances and pay. Coworkers see who is off, never the reason.
   - A manager without pay access cannot see pay.
   - A benefit form can be opened only by its owner and an assigned pay manager.
   - The `workforce-hourly` job exists and is paused.
6. Publish the matching frontend to a staging preview. Without the migrations, the new pages show a load error.
7. Try a leave request, approval, cancellation, time submission and period close with test staff.
8. Record the commit, ledger, results and time under `docs/launch-evidence/`.

Production repeats these steps, backend before frontend, only after the owner approves that release. This page does not authorize it.

## What stays off

- **Automatic job:** `workforce-hourly` is installed paused. It handles leave accrual and automatic clock-out. A time manager turns it on after the policies are entered and checked.
- **Leave and overtime rules:** 229 and 230 set none. The accountant should confirm the rules before anyone relies on them.
- **Manager access:** nobody has it until an administrator assigns it. The administrator role alone does not show pay.
- **PTO amounts and paid holidays:** wait for the owner.
- **Payroll provider:** none is connected. A person submits every payroll with the provider.
- **Clinical helpers and backups:** not part of this release.

Never store Social Security numbers, bank details, W-4s or I-9s here.

## Rollback

1. Pause the job first: turn it off on the Time & leave page, or have an authorized operator pause `workforce-hourly`.
2. Return the frontend to the previous deployment. The older app does not use the new tables, so they can stay.
3. Do not drop the `workforce` schema, delete the `staff-benefits` files or edit the migration ledger. They may hold pay and leave records that must be kept.
4. Fix database problems with a new reviewed migration.
5. If a migration fails partway, its transaction undoes it. Check the ledger, then fix the cause before trying again.

Clock entries made while the feature was live stay in the existing time clock. Compare open and automatically closed shifts by hand before running payroll.
