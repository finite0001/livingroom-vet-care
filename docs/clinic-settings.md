# Clinic settings

One place for each fact about the clinic. An administrator saves it once and every
screen, page and new document reads it from there.

Administrators change the details under Setup, Clinic settings. Everyone else on staff can
read them there. `src/config/practice.ts` holds the built-in copy, which shows only until
the saved details arrive or when they cannot be read.

## What lives where

| Fact | Its one place | Who can change it |
| --- | --- | --- |
| Client-facing name, legal name, phone, email, address, emergency instructions, opening stages | `clinic_details_versions`, through `save_clinic_details` | Administrators |
| Prices of services and stock | `catalog_products`, through `save_catalog_product` and `create_inventory_product` | Administrators, and people an administrator approves |
| Which service a procedure bills | `procedure_billing_reviews`, through `save_procedure_billing_review` | Same as prices |
| Who may change prices | `price_permission_versions`, through `save_price_permission` | Administrators |
| Whether records packages may be confirmed and sent | `record_release_policy`, through `save_record_release_signoff`; history in `record_release_signoffs` | A veterinarian an administrator has named. Any veterinarian or an administrator can withdraw |
| Who may sign off records release | `record_release_signer_versions`, through `save_record_release_signer` | Administrators, who can name only active veterinarians |
| Whether reminders are running, and why not | Worked out by `read_reminder_delivery_status`; nothing is stored | |
| What depends on a staff member | Worked out by `read_staff_departure`; nothing is stored | |

Clients see the client-facing name, "The Living Room Vet", everywhere. The legal name
starts empty and waits for an administrator.

Every save keeps the old version, the person and a reason. Two people editing at once
get a conflict instead of overwriting each other. Repeating a save after a lost reply
does not save twice.

## Screens

| Screen | What it does |
| --- | --- |
| Clinic settings | Edit with a reason, history, conflict message, and where each change appears |
| Clinic settings, Records release sign-off | Shows what is signed off, who signed and when, history, signing and withdrawing. Blocked records packages link to it |
| Staff accounts, Who can change prices | Approve or stop one person at a time, with a reason |
| Staff accounts, turning off access | Lists what stops first. It never blocks turning access off |
| Staff accounts and Care reminders, Automatic reminders that stopped | An administrator reads and approves each reminder separately |
| Reminder setup | "Stopped: approver no longer active" beside a reminder that is on but not sending |
| Inventory and procedure billing | Prices are read only, with the reason, for people without permission |

The components are in `src/hub/features/clinic-settings/`.

## Reading and saving in the app

- Any page: `usePracticeFacts()` in `src/shared/use-practice-facts.ts` gives the saved
  details and every phrase built from them. `currentClinicDetails()` in
  `src/shared/clinic-details-store.ts` gives them once, for draft wording.
- Edge functions: `practiceDetailsAt(db, issuedAt)` in
  `supabase/functions/_shared/practice-details.ts`. It uses the built-in copy only when the
  database has no clinic settings yet. Any other failure stops the document.
- Settings screens: the functions in `src/shared/clinic-settings-api.ts`. Reuse the save id
  when retrying.
- After any save: `refreshClinicSettings(queryClient)`. Keep every related query under
  `clinicSettingsKey` so that one call refreshes them all.
- The website can only call `public_clinic_details()`. It returns the public facts and a
  version number, never people, reasons or times.

## What stays frozen

- **Published estimates** keep the clinic name and address they were issued with. The
  database accepts any version ever saved, plus the one name used before clinic settings
  existed (`native_estpub_practice_issued`). Never remove either, or old estimates stop
  opening.
- **Documents already sent by secure link** are stored files. They are never made again.
- **Issued invoices** keep their lines and totals. A reprint must use the clinic details
  from its issue date: `clinic_details_at(issued_at)`. An invoice older than the first
  saved version uses that first version.
- **Reminder approvals** stay with the person who gave them. When that person leaves,
  reminders stop until another administrator approves them again. Nothing is transferred.

## Prices

- Anyone on staff can put an existing service on an invoice, receive stock, and add a new
  stock item without a price. They can also rename, describe or retire a stock item.
- Changing a price, adding a priced item, or adding or editing a service needs permission.
- Manual invoice credits and controlled-drug rules did not change.
- The rule is inside the two save functions, not a trigger. The controlled-drug module
  stops working if the triggers on `catalog_products` change.

## Records release sign-off

- Nothing signs it, and nobody is named, by default. A migration, seed or script must never do either.
- The signer must be named, active and a veterinarian at the moment of signing. Being an
  administrator does not allow it.
- Release checks read only `record_release_policy`; they never ask who signed. So a sign-off
  still counts after its signer is removed, turned off or changes role, until someone
  withdraws it or a newer package form arrives. The screen says so.
- A migration that adds a package form raises `record_release_form_version()` together with
  the limit on `record_release_policy`. The earlier sign-off then stops covering the newest
  form and the screen asks for a new one.
- The statement shown is the database's own wording. Do not reword it without the veterinarian.
- Sending records to anyone other than the client has a separate review,
  `record_request_disclosure_policy`, which still has no screen.

## Adding a fact

1. Confirm it belongs to the clinic as a whole and that clients may read it. Every fact
   in this record is public. Private facts need their own record.
2. In a new migration, replace `validate_clinic_details` and `clinic_details_at`, then add
   one version that copies the current one plus the new fact. Older versions will not have
   it, so `clinic_details_at` must return a value for them.
3. Add it to `ClinicDetails`, its schema and `builtInClinicDetails` in
   `src/shared/clinic-details.ts`.
4. Extend `supabase/tests/clinic_settings.test.sql` and `tests/clinic-settings`.
5. Remove every other copy of the fact.

Do not add booking fees or hours here. They belong to the booking rules.

## What still uses the built-in copy

A saved change does not reach these. If the clinic moves or is renamed, they need a
website update as well.

- Search listings, page titles and structured data, which are made when the website is
  built. They follow at the next release only after `src/config/practice.ts` is updated.
- Visit addresses, driving routes and the starting point for housecalls. The database
  function `save_appointment` also has the address written in it.
- Prescriptions and their seals, signed procedure forms and the text message agreement.
- The first suggested wording of invoice reminders, until that wording is saved once.
- The logo, hours, tagline and website address.
- The clinic name Stripe shows, and fallback wording in the delivery functions.

`tests/clinic-settings/clinic-details.test.ts` fails if the starting version in the
migration or `supabase/functions/_shared/practice-details.ts` drifts from
`src/config/practice.ts`.

## Release order

232 to 235 are one release, because 234 and 235 build on 233.

1. Apply 232, 233, 234 and 235 together.
2. Publish the edge functions straight afterwards. Until they are published, the old
   functions may refuse a new estimate, because it now carries the saved clinic details.
3. Publish the site.
4. Do not publish an estimate or change the clinic name until step 3 has been checked.

The functions and the site also work with 233 missing: they show the built-in details,
leave prices open as before, and hide the new lists.

`e2e/clinic-settings.spec.ts` and `tests/clinic-settings/practice-details.test.ts` prove
both states.

## Refreshing the migration receipts

Run once, after the last change to anything: the last command fingerprints all of `src`
and the browser and database tests it lists, not only migrations. It takes about half a
minute, and the checks about two more. Remove `.DS_Store` files first. If a
migration changes after a receipt exists and it has not been released, delete that
migration's receipt first.

```
node scripts/narcotics-log/frame-cli.mjs --write-candidate
node scripts/narcotics-log/frame-hosted-history.mjs --write-candidate
node scripts/workforce/frame-migrations.mjs --write-candidate
rm scripts/narcotics-log/accessibility-20261201-candidate-source.json
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --capture-source
```

Then check:

```
node scripts/workforce/frame-migrations.mjs --check
python3 -I -B scripts/narcotics-log/beta_rehearsal.py --check-source
python3 -B -m unittest discover -s scripts/narcotics-log -p 'test_*.py'
node --experimental-strip-types --test tests/restore/current-migration-guards.test.ts
```
