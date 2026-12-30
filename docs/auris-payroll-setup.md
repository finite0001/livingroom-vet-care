# Set up Auris for payroll

**An outside provider is no longer the plan.** The app now works out payroll itself. Use this page only while a provider name is saved on Time & leave.

Auris was called Heartland Payroll. It calculates tax, pays people and files. This app prepares the approved hours and pay.

The app makes one Excel file per pay period. A person uploads it to Auris. There is no automatic connection.

**Not yet tested with a real Auris account.** Auris shows an example of its spreadsheet but does not publish a full specification. Do the trial in step 4 before relying on it.

## What to know first

- **Auris pays the overtime hours you enter.** Its guide says to enter all overtime yourself and shows overtime as its own column. It does not promise in writing that an imported number is never changed, so compare the Payroll Register every time.
- **Colorado overtime needs one extra entry.** Auris wants overtime that only Colorado requires entered again under a memo code, for the W-2. It does not change pay. The app lists these hours for you. Ask your tax advisor to confirm the method.
- **Upload to Payroll, not to Auris Time.** Auris Time is a separate time clock with its own overtime rules. Its guide shows daily and weekly limits, but not Colorado's 12-consecutive-hours rule. You do not need it for this file.
- **Keep leave balances in one place.** Auris can also track PTO and sick balances. This app already does. If both run, they can disagree. Choose one, and ask Auris to leave its accrual plans off if you choose this app.

## Set up once

1. **In Auris, get your spreadsheet.** Open Payroll, Schedule, Current Payroll, then View Time Import Spreadsheet. Pick the Regular template and download it. If a column is missing for sick, PTO, holiday or bonus pay, ask your Auris payroll specialist to add it.
2. **In Auris, check the minutes setting.** Open Payroll, Payroll Settings, Time Entry Options. "Time Entry in Minutes" must be **No**. If it is Yes, Auris reads 8.45 as 8 hours 45 minutes.
3. **In this app, fill in setup.**
   - On Time & leave, set the payroll provider to `Auris`.
   - On Payroll, under Employees at your payroll provider, enter each person's Auris employee number. It is on their Employees, General, Summary page. Do not put a Social Security number in this box. The app stores those encrypted, shows only the last four digits, and takes them only on the pay details screens.
   - Under Auris setup, copy the Legal value, the PayGroup value and each column heading exactly. For an amount you would rather type in, choose Enter by hand instead.
   - Anything left blank says "Needs setup". The file stays blocked if this payroll needs it.
4. **Do a trial with your Auris specialist.** Upload one file and choose Validate. Do not process it. If Auris rejects the file, open your own Auris spreadsheet and type the numbers in from the app's review.

## Each payday

1. Finish the steps on the Payroll page and freeze the payroll.
2. Download the file. Do not edit it.
3. In Auris, open Payroll, Time Card Import, New Time Card Import. Choose:

   | Setting | Choose |
   | --- | --- |
   | Import Type | Timecard |
   | Template | Default |
   | File Format | Spreadsheet (Excel) |
   | Default Pay Group | Your pay group |
   | Import Key | Employee Number |

4. Choose Validate, then View Validation Details. Stop if there is any error or warning. The app leaves out the three columns that cause Auris's usual harmless warnings.
5. Choose Import.
6. Type in everything under "Enter in Auris by hand".
7. Compare hours and gross wages in the Payroll Register with the app. Then process payroll in Auris.
8. In the app, mark the payroll as submitted.

**If you already imported an earlier version:** use Undo Time Card Import first, and check that Time Entry is empty. Auris does not say whether a second import replaces or adds to the first.

## What you may enter by hand

- Colorado-only overtime hours, under the memo code. There are three memo codes; ask Auris which applies.
- Everything for a person whose pay rate changed during the period. The spreadsheet has one rate per person.
- Negative amounts, such as a pay correction.
- Any amount you chose to enter by hand.

Missed-rest time is already inside regular and overtime hours. Do not add it again.

## Ask Auris before signing up

1. Will the Time Import Spreadsheet accept a file made by our own software, with only the Legal, PayGroup, Key and earning columns?
2. Are imported regular and overtime hours paid exactly as sent? Does any setting, including "Average Overtime Weeks", change them?
3. Does a second import replace the first, or add to it? What does Undo Time Card Import remove?
4. Which Non FLSA OT memo code do we use, and can it be a column in the import?
5. How do we enter Colorado overtime for more than 12 consecutive hours that cross midnight?
6. Can reimbursements be imported as a non-taxed item? Can a correction be negative?
7. How is overtime paid when someone has two rates, a bonus in the same week, or a salary?
8. Can we keep PTO and sick balances in our own app and leave accruals off?
9. Do you offer an API to a single employer? What does it cost, and can it send hours, leave, bonuses and reimbursements?
10. What is the full written price for our team size, including W-2s, tax filing, new-hire reports, setup and year-end?
11. Do you file Colorado wage withholding, unemployment, FAMLI and any local tax, and who pays if a filing is late?

## Where this comes from

Checked December 23, 2026.

- [Time Import Spreadsheet](https://helpcenter.auris.io/hc/en-us/articles/46793073068315-Importing-Payroll-Time-Import-Spreadsheet): the file this app makes
- [CSV import](https://helpcenter.auris.io/hc/en-us/articles/41675049852315-Importing-Payroll-CSV): Auris gives this layout only on request, so the app does not use it
- [Import warnings and errors](https://helpcenter.auris.io/hc/en-us/articles/46793905619995-Troubleshooting-Import-Warnings-and-Errors)
- [Time entry settings](https://helpcenter.auris.io/hc/en-us/articles/41675735362971-Time-Entry-Options-Templates-Settings)
- [Overtime not required by federal law](https://helpcenter.auris.io/hc/en-us/articles/59124697444123-How-to-Report-Overtime-That-Isn-t-Required-by-Federal-Law)
- [Leave accrual setup](https://helpcenter.auris.io/hc/en-us/articles/41674877299995-Accrual-Setup-Form-Explained)
- [Auris Time overtime rules](https://helpcenter.auris.io/hc/en-us/articles/51269799688987-Configure-Overtime-Rules) and [timesheet import](https://helpcenter.auris.io/hc/en-us/articles/41635734267803-Timesheet-Import-Guide): the separate time clock product
- [Prices and plan features](https://www.auris.io/pricing/)
