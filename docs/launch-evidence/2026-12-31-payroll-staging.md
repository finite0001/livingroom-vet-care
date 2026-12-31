# In-house payroll · staging rehearsal

Staging only, `kothoqicubowyhwfsrte`, December 30 and 31, 2026 (Denver time). Every person, number and account was made up. Production was not changed. No money moved and nothing was filed.

## What was installed

| Item | Result |
| --- | --- |
| Migrations and site preview | Commit `2f677820`. The ledger went from 239 (`20261226230000`) to 259 (`20261227181900`) in 44 seconds. A backup from earlier that day was present; restoring it was not tested. |
| Functions | The eight payroll functions, 66 in total. Redeployed from `dbbcccbd` after the fix below. |
| Access | No app role can read a `workforce` table directly. No new function can be called signed out. Row security is on for every `workforce` table. |
| Scheduled jobs | `workforce-hourly`, `workforce-sick-leave` and `payroll-audit-anchor` exist and are inactive. |

## What was tried

| Step | Result |
| --- | --- |
| Two-step sign-in, clinic setup, new hires, yearly tax tables, accountant sign-off | Passed |
| Hours, payroll saved by one manager and approved by another, paystubs | Passed |
| Direct deposit | Passed. The file was approved, downloaded and marked as uploaded on the screen. Its layout, totals, accounts and payday were checked. It was not sent to a bank. |
| Paychecks and a contractor check | Passed up to handing them over. The app refuses that before the payday, which is in January 2027. |
| Taxes due and QuickBooks files | Passed. Journals balance. Nothing was imported into QuickBooks. |
| Accountant's read-only view, and people without access | Passed |

## Fault found and fixed

One staff account with a blank name made all 17 tax return pages fail. Returns now show "Unnamed" and open. Paying a run that includes someone without a name is refused with a message saying what to add. After the fix all 17 pages opened on staging, and all 3,783 code tests passed. Two of those tests are new and fail on the old code.

## Checks that reported a problem and were wrong

The deposit step expected the quarter's return to hold only that payroll, $1,120.00. It showed $1,280.00 and warned about an unsent paycheck. Both were correct: a separate $160.00 paycheck due January 5 had not been handed over. The app was not changed.

## Not covered here

- Handing over a check, and anything else that needs a 2027 date. These passed in the local rehearsal with its clock set to 2027.
- A bank accepting the deposit file, and any agency accepting a filing.
- The hosted audit fingerprint email, which stayed off.
