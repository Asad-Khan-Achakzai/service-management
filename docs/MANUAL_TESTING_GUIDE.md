# Manual testing guide

This is the path for checking the Vehicle Service Platform by hand against the local acceptance company. Passwords are not in this file. They are in `docs/TEST_CREDENTIALS.local.md`, which is listed in `.gitignore`.

The acceptance company and the security-isolation company are already in the local MongoDB database `service_management`. Do not run a reset. `pnpm --filter @vsp/api acceptance` refuses to create `vsp-acceptance` again when that slug already exists.

## Start the application

1. MongoDB must already be a replica set. The API URI in `apps/api/.env` is the local set (`replicaSet=rs0`).
2. From the repository root:

```bash
pnpm --filter @vsp/api dev
pnpm --filter @vsp/web dev
```

3. Open `http://localhost:3000/login`.
4. Use `localhost`. A login started at `http://127.0.0.1:3000` is rejected because `WEB_ORIGIN` is `http://localhost:3000`.

The API listens on port 4000. The browser talks to it through the Next.js rewrite at `/api/v1`.

## Sign in and sign out

Company accounts:

1. Email and password from the credentials file.
2. A company user lands on `/home`.

Platform administrator:

1. Email and password from the credentials file.
2. The browser goes to `/platform/companies`.

Sign out from the avatar at the top of the bar. The menu shows the person's name. Choose Logout. The browser returns to `/login` and the session cookie is cleared.

## The four roles

The product seeds Company Admin, Manager, and Driver. Accountant and Dispatcher templates are retired and are not offered for assignment.

| Conceptual role | Application role | Who | What you should see |
|---|---|---|---|
| SUPER_ADMIN | Platform user | Platform Admin | Companies, platform users, support requests, background jobs |
| COMPANY_ADMIN | Company Admin | Amina Hassan | Full company menu, including Finance, Settlements, Partners, Users, Roles, Audit log |
| MANAGER | Manager | Noor Al Falasi, Hadi Rahman | Operations menu. No Finance, Settlements, or Partners item. Dashboard has no ledger totals |
| DRIVER | Driver | Rami Nasser, Layla Karim, Omar Saeed, Sara Iqbal | Dashboard and My jobs. Approvals and Notifications under Administration |

## Platform administrator

1. Sign in as the platform administrator.
2. Confirm the company table contains VSP Acceptance Testing Company (`vsp-acceptance`, active), VSP Security Isolation Test (`vsp-security-test`, active), and Harbour Tyres (`harbour`, active).
3. Do not suspend `vsp-acceptance` or `harbour` while you are using them. Suspending a company makes its users unable to sign in (`COMPANY_SUSPENDED`, HTTP 401). The isolation tenant was suspended and restored during the automated pass; it is active again.
4. A company user who calls company-creation is rejected. This was verified for the manager account (HTTP 403).

## Company administrator

Sign in as the Company Admin of `vsp-acceptance`.

Dashboard (`/home`):

- Dispatchable drivers: 3. Sara Iqbal is excluded because her driver profile is not dispatchable. Approved leave alone does not do that.
- Expenses awaiting approval: 0. The fuel expense was approved and posted.
- Company owes drivers and Drivers owe company are AED amounts from open items.
- Services by status come from stored jobs, not sample numbers.
- The trial-balance sentence says the books are balanced. The checked total was 29101.00 debits and 29101.00 credits.

Customers (`/customers`): twelve people and businesses, including Fatima Al Maktoum and Desert Logistics LLC. Phone Twin shares a phone number with Fatima; the API allows that and returns a warning. Saving a customer needs a name.

Services (`/services`): twenty-six jobs, `SRV-000001` through `SRV-000026`. Statuses include draft, pending assignment, accepted, in progress, completed, and cancelled. Amounts are AED with two decimals (the API stores fils).

Dispatch (`/dispatch`): pending jobs have Recommend. Choosing Recommend lists Rami Nasser, Layla Karim, and Omar Saeed. Sara does not appear. At the time of the browser check all three listed drivers were "At the live service limit" because each already has a live job (`maxLiveServices` is 1). Assignment stays disabled until a listed driver is eligible.

Fleet (`/fleet`): five vehicles, registrations `DXB 44001` through `DXB 44005`, status operational.

Assets (`/assets`): `AST-1` through `AST-10`, status `in_store`.

Finance (`/finance`): debits and credits match, and the page says Balanced. Download service report returns a CSV (26 data rows plus a header) for a user who can view financial reports. A manager receives HTTP 403 for that file.

People, Attendance, Live drivers, Expenses, Settlements, Partners, and Company settings are on the Company Admin menu. Partners includes Harbour Partner at 200 basis points. A partner statement for an unlocked period is refused (`PERIOD_NOT_LOCKED`). Do not lock the current period; later postings would then be frozen.

## Manager

Sign in as Noor Al Falasi or Hadi Rahman.

1. The home page is an operations dashboard: dispatchable drivers, expenses awaiting approval, and services by status.
2. The page says ledger totals are limited to people who can view financial reports. It does not show the trial balance or driver money cards.
3. The sidebar has no Finance, Settlements, or Partners link.
4. Opening `/finance` directly shows: "Financial reports and journals are limited to people with finance access." The journal form is not shown.
5. The manager can open Customers, Services, Dispatch, People, Attendance, Fleet, Expenses, and Assets.
6. Creating a platform company is rejected by the API.

## Driver

Sign in as one of the four drivers. A narrow window (about 390px) still shows My jobs.

Rami Nasser: five completed jobs (`SRV-000001` to `SRV-000005`) with addresses in Dubai and a Navigate link. The offer that was open for him returned to pending assignment after the five-minute offer timeout, so Accept and Reject are not on the page unless a new job is assigned.

Layla Karim: completed work, and she accepted one of her own offers during the automated pass (`SRV-000026` is accepted). That acceptance is why she is at the live-service limit.

Omar Saeed: one job is `in_progress` (`SRV-000009`).

Sara Iqbal: approved leave, and her profile is not dispatchable. Recommend does not list her. Assigning her returns a business-rule error.

Check in is the button on My jobs. A second check-in while a session is open is rejected. Check-out with no open session is rejected. Those two cases were executed through the API.

A driver calling the customer list or the ledger receives HTTP 403.

## Create a customer and a vehicle

As Company Admin or Manager:

1. Open Customers. Enter a synthetic name and a `+971` phone. Save customer.
2. A repeated phone is stored and the response includes `phoneWarning`. It is not a duplicate-key error.
3. Add the customer's vehicle from the customer or vehicle flow the screen exposes. Registration numbers are unique inside the company. A second save of the same plate returns HTTP 409 `DUPLICATE`.

## Create a service and assign a driver

1. Open Services. Choose a catalogue type and a customer, enter a pickup address, and create the draft.
2. Submit the draft so it becomes `pending_assignment`. There is no separate approval status before assignment. Review happens after the driver finishes, when company policy requires verification.
3. Open Dispatch, choose the new reference, and Recommend.
4. A driver who is not checked in, not dispatchable, or already at `maxLiveServices` is not a valid assignment. The API returns a business-rule or conflict error.
5. Assignment of the same job by two people at once produces one success and one conflict. That race was executed through the API.

To see Accept and Reject, assign a checked-in driver who has no live job, then sign in as that driver before the offer expires. The default offer timeout is 5 minutes. After that the job returns to pending assignment.

## Complete a service

As the assigned driver, on My jobs:

1. Accept the offer.
2. Mark en route, then arrived, then in progress. Each step sends the job's current version. If someone else updated it, the API returns a stale-version conflict.
3. Complete. The screen posts the catalogue net as cash collected by the driver. That creates a driver-owes open item. It does not post revenue twice. Completing the same job again is HTTP 409.

A manager or the owner then sees the new status on Services and on the dashboard.

## Cancel a service

Cancel is available from a non-terminal status. Four jobs in the demo company are already `cancelled`. A cancelled job does not become completed revenue. There is no separate "failed" status.

## Attendance and location

1. As a driver, Check in on My jobs.
2. A manager opens Attendance and Live drivers.
3. Heartbeats accept a latitude and longitude. The API does not reject an impossible latitude such as 999. That check is not implemented. Use only synthetic coordinates, for example 25.20, 55.27 (labelled test data, not a person's location).
4. A browser tab does not keep sending location after the screen locks. The product does not include a native driver app.

## Financial checks

As the Company Admin, on Finance:

1. Confirm Debits and Credits are equal and the line says Balanced.
2. Posting a journal requires an Idempotency-Key. The screen sends one. An unbalanced journal is HTTP 422 `UNBALANCED_JOURNAL`. Reusing a posting key is HTTP 409.
3. An unknown account code is HTTP 400. Fuel is account `5200`, not `6200`.
4. Download service report and confirm 26 job rows.
5. Do not lock the fiscal period if you still want to post.

Expenses: create a category that uses a real chart code, submit, approve, then post. Only the posted expense hits the ledger.

## Tenant isolation

1. Sign in as the owner of `vsp-security-test` (credentials file).
2. Customers shows Isolation Probe only. Acceptance customers are absent.
3. A request that uses an acceptance customer id or service id returns HTTP 404, not the other tenant's record.
4. Sign back into `vsp-acceptance` and confirm its customers are unchanged.

## What not to expect

These are not in the product, so a missing screen is not a failed test:

- Excel or PDF export. CSV of services is the export that exists.
- A separate invoice document. Charges live on the service and in the ledger.
- Creating or editing chart-of-accounts rows beyond the system chart.
- Archiving or deleting a customer.
- Mileage and insurance fields on fleet vehicles.
- Assigning an asset to a person or recording a condition workflow beyond create.
- Native offline mode, SMS, or WhatsApp.
- A real mailbox. Password-reset and invitation email is logged by the `email.send` job. In development, invitation and reset tokens are returned by the API. In production they are not.
- Quotations, a customer portal, polygons, tax filing, or statutory payroll.
