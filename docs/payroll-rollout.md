# Time, leave and payroll rollout

Status: installed and tried on staging on December 30 and 31, 2026 ([results](launch-evidence/2026-12-31-payroll-staging.md)). Nothing here has been applied to production.

Merging to `main` publishes the live site. Apply the production migrations and functions, with every payroll flag off, before merging.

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
| 239 | `20261226230000_record_care_and_alerts.sql` | Records, not payroll: client communication records cannot be deleted, and messages mentioning self-harm alert staff. Already applied to production | On `main` |
| 240 | `20261227180000_payroll_time_rules.sql` | Breaks, overtime and wage rules | In this branch |
| 241 | `20261227180100_payroll_sick_leave.sql` | Hours-based sick leave, one more paused hourly job | In this branch |
| 242 | `20261227180200_pto_accrual.sql` | PTO earned per hour worked, by group. Replaces three sick leave functions | In this branch |
| 243 | `20261227180300_payroll_handoff.sql` | Adjustments, reimbursements and frozen payroll runs | In this branch |
| 244 | `20261227180400_payroll_codes.sql` | Column names for the Auris file ([guide](auris-payroll-setup.md)) | In this branch |
| 245 | `20261227180500_employer_tax_settings.sql` | The clinic's tax accounts and rates, the second-person rules and the two-step check | In this branch |
| 246 | `20261227180600_employee_tax_profiles.sql` | Each person's withholding forms | In this branch |
| 247 | `20261227180700_sensitive_store.sql` | Encrypted Social Security and bank numbers | In this branch |
| 248 | `20261227180800_approval_lock.sql` | A second person approves payroll before anyone is paid | In this branch |
| 249 | `20261227180900_paystubs_liabilities.sql` | Paystubs and tax owed | In this branch |
| 250 | `20261227181000_deposits_filings.sql` | Tax payments made and returns filed | In this branch |
| 251 | `20261227181100_audit_chain.sql` | A change log that shows tampering | In this branch |
| 252 | `20261227181200_auditor_access.sql` | Read-only access for an outside accountant | In this branch |
| 253 | `20261227181300_special_runs.sql` | Extra, final, contractor and correction runs | In this branch |
| 254 | `20261227181400_payment_records.sql` | Bank files, check lists and when payment started | In this branch |
| 255 | `20261227181500_people_setup.sql` | Contractors, payroll details and deductions | In this branch |
| 256 | `20261227181600_payment_setup.sql` | Payment setup, checks and the "Waiting for you" list | In this branch |
| 257 | `20261227181700_filing_accounting.sql` | Year-end file details and accounting accounts | In this branch |
| 258 | `20261227181800_tax_year_readiness.sql` | Yearly review and two signatures on the tax tables before payroll | In this branch |
| 259 | `20261227181900_older_reads_two_step.sql` | Two-step sign-in for older pay screens, and the daily audit summary job, installed off | In this branch |
| Later | Staff checklists, background checks, team, clinical tools and backups | Not in this branch | Planned |

Release 240 and 241 together: the leave screen expects both. If another migration ships first, move these dates and numbers past it.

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

## In-house payroll go-live

Do these in order, on staging first, then on production after the owner approves. Setting names are explained in the [environment manifest](environment-manifest.md).

1. Apply migrations through 259. Confirm the `payroll-audit-anchor` job exists and is inactive.
2. Deploy `payroll-sensitive`, `payroll-calculate`, `payroll-files`, `payroll-accounting`, `payroll-approvals`, `payroll-due`, `payroll-law` and `payroll-audit-anchor` with the JWT settings in `supabase/config.toml`. Every flag is still off.
3. Set the server secrets: `APP_URL`, `PAYROLL_FIELD_KEYS`, `PAYROLL_FIELD_ACTIVE_KEY_ID`, `PAYROLL_FINGERPRINT_KEY` and `PAYROLL_FUNDING_ACCOUNT`. Keep a safe offline copy of the keys: without them stored numbers cannot be read. Leave `PAYROLL_QBO_POSTING_ENABLED` unset.
4. In the hosted project's sign-in settings, confirm authenticator app (TOTP) enrol and verify are both on. `config.toml` sets this for local stacks only. Keep public sign-up off.
5. **Before any payroll data goes in:** every manager sets up an authenticator app on the Two-step sign-in page and signs in with it. The administrator does this first, then gives pay and time access; giving or removing access now needs it.
6. Turn on `PAYROLL_INHOUSE_ENABLED` and each function's `PAYROLL_*_ENABLED` flag except the audit one.
7. Publish the frontend. Enter the employer setup, the rate notice, the payment setup and the safety settings. A second person approves what asks for it.
8. Complete the yearly tax check for the year of the first payday (below).
9. Turn on the audit summary. Set email delivery and `PAYROLL_AUDIT_ANCHOR_EMAIL`, set `PAYROLL_AUDIT_ANCHOR_ENABLED`, and confirm the Vault secrets in [scheduler.md](scheduler.md). Run it once and confirm the email arrives. Only then activate the job:

   ```sql
   select cron.alter_job((select jobid from cron.job where jobname = 'payroll-audit-anchor'), active := true);
   ```

### Yearly tax check

- From **October 1**, open Payroll setup, "Ready for" the next year. A developer adds that year's tax tables; a person checks each value against its official source; two different people sign, at least one on staff. Without both signatures no payroll with a payday in that year can be frozen or approved.
- The `Tax year watch` workflow runs monthly, and weekly from October through January. It opens a GitHub issue for review. It changes no code and sends nothing into the app.

### Known limits

- A partly paid correction at year-end needs the accountant.
- Someone switched to direct deposit after the bank file was sent is paid as described below.
- January paydays need the new year's rules and two sign-offs first, so finish the yearly check before the December payroll that pays in January.

### Switched to direct deposit after the bank file was sent

They are not in that bank file, and a second file cannot be made for them.

- **A check list with them on it already stands:** do not cancel it. Give them their check for the amount on their paystub, then mark the checks as handed over. No new approval is needed.
- **The list was cancelled:** a new one is refused. Open the payroll and reverse their pay ("Someone's pay never went out"). A second person approves. Then choose "Pay them in a new run", dated the day they are really paid. Everyone else's pay stays as it is.

"Paid another way" does not apply. It records only contractor payments made by card, payment app or transfer abroad.

## What stays off

- **Audit summary:** `payroll-audit-anchor` is installed inactive until step 9 above.
- **Automatic job:** `workforce-hourly` is installed paused. It handles leave accrual and automatic clock-out. A time manager turns it on after the policies are entered and checked.
- **Leave and overtime rules:** 229 and 230 set none. The accountant should confirm the rules before anyone relies on them.
- **Manager access:** nobody has it until an administrator assigns it. The administrator role alone does not show pay.
- **PTO amounts and paid holidays:** wait for the owner.
- **Outside payroll provider:** no longer the plan. The app works out payroll itself. The older provider file appears only while a provider name is saved on Time & leave.
- **Money:** the app does not move money. A person sends each bank file and tax payment.
- **Two-step sign-in:** saving payroll needs an authenticator app code. Each person sets it up on the Two-step sign-in page. Authenticator app (TOTP) sign-in must stay on in the Supabase project; it is on by default.
- **Clinical helpers and backups:** not part of this release.

Social Security and bank numbers are stored encrypted. Screens show the last four digits only. They are entered through one server function, `payroll-sensitive`. Never put them in notes, names or other boxes. Do not upload I-9s here.

## Rollback

1. Pause the jobs first: turn off the Time & leave job there, or have an authorized operator pause `workforce-hourly` and `payroll-audit-anchor`. Turn `PAYROLL_INHOUSE_ENABLED` off.
2. Return the frontend to the previous deployment. The older app does not use the new tables, so they can stay.
3. Do not drop the `workforce` schema, delete the `staff-benefits` files or edit the migration ledger. They may hold pay and leave records that must be kept.
4. Fix database problems with a new reviewed migration.
5. If a migration fails partway, its transaction undoes it. Check the ledger, then fix the cause before trying again.

Clock entries made while the feature was live stay in the existing time clock. Compare open and automatically closed shifts by hand before running payroll.
