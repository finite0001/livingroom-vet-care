# Clinic settings

One place for each fact about the clinic. An administrator saves it once and every
screen, page and new document reads it from there.

Status: the database functions and the shared client code exist. No screen uses them
yet, so the website and documents still read `src/config/practice.ts`.

## What lives where

| Fact | Its one place | Who can change it |
| --- | --- | --- |
| Client-facing name, legal name, phone, email, address, emergency instructions, opening stages | `clinic_details_versions`, through `save_clinic_details` | Administrators |
| Prices of services and stock | `catalog_products`, through `save_catalog_product` and `create_inventory_product` | Administrators, and people an administrator approves |
| Which service a procedure bills | `procedure_billing_reviews`, through `save_procedure_billing_review` | Same as prices |
| Who may change prices | `price_permission_versions`, through `save_price_permission` | Administrators |
| Whether reminders are running, and why not | Worked out by `read_reminder_delivery_status`; nothing is stored | |
| What depends on a staff member | Worked out by `read_staff_departure`; nothing is stored | |

Clients see the client-facing name, "The Living Room Vet", everywhere. The legal name
starts empty and waits for an administrator.

Every save keeps the old version, the person and a reason. Two people editing at once
get a conflict instead of overwriting each other. Repeating a save after a lost reply
does not save twice.

## Reading and saving in the app

- Any page: `useClinicDetails()` in `src/shared/use-clinic-details.ts`. It works signed
  in or out and falls back to `src/config/practice.ts` when the database cannot be read.
  `builtIn` is true while the fallback is showing.
- Settings screen: `readClinicDetails` and `saveClinicDetails` in
  `src/shared/clinic-settings-api.ts`. Reuse the save id when retrying.
- After any save: `refreshClinicSettings(queryClient)`. Keep every related query under
  `clinicSettingsKey` so that one call refreshes them all.
- The website can only call `public_clinic_details()`. It returns the public facts and a
  version number, never people, reasons or times.

## What stays frozen

- **Published estimates** keep the clinic name and address they were issued with.
  `estimateIssuedNames` in `supabase/functions/_shared/estimate-publication-document.ts`
  and `native_estpub_practice_issued` in the database list every name ever issued. Add to
  those lists. Never remove a name, or old estimates stop opening.
- **Documents already sent by secure link** are stored files. They are never made again.
- **Issued invoices** keep their lines and totals. A reprint must use the clinic details
  from its issue date: `clinic_details_at(issued_at)`. An invoice older than the first
  saved version uses that first version. The invoice document does not call this yet.
- **Reminder approvals** stay with the person who gave them. When that person leaves,
  reminders stop until another administrator approves them again. Nothing is transferred.

## Prices

- Anyone on staff can put an existing service on an invoice, receive stock, and add a new
  stock item without a price. They can also rename, describe or retire a stock item.
- Changing a price, adding a priced item, or adding or editing a service needs permission.
- Manual invoice credits and controlled-drug rules did not change.
- The rule is inside the two save functions, not a trigger. The controlled-drug module
  stops working if the triggers on `catalog_products` change.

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

## Copies that remain for now

`tests/clinic-settings/clinic-details.test.ts` fails if any of these drift from
`src/config/practice.ts`:

- the starting version in the migration
- `supabase/functions/_shared/practice-details.ts`, because edge functions cannot import
  from `src`
- `native_estpub_practice()`, which new estimates use

They go away when documents read clinic settings. Until then, a saved change does not
reach estimates, invoices or linked documents.
