# Testing and acceptance report

Date of execution: 19 December 2026. Environment: local development only. Database: MongoDB replica set, database `service_management`. Nothing here was run against a production host.

Status words mean:

- PASS — the check was executed and the result matched the rule.
- FAIL — the check was executed and the result did not match. None of the product checks below remain in FAIL.
- BLOCKED — the check could not be finished because the required state was no longer present.
- NOT IMPLEMENTED — the product does not have this behaviour.
- NOT APPLICABLE — the item does not apply to this codebase.

## 1. Testing scope

Inspect the repository, create one acceptance tenant and one isolation tenant through the real company API, create eight logins on the four existing roles, populate synthetic data through the API, exercise the service, dispatch, attendance, finance, and isolation paths, fix defects that the runs exposed, and leave the acceptance company in place.

Harbour Tyres (`harbour`) already existed from an earlier browser pass. It was not modified.

## 2. Repository inspection

The application is a pnpm workspace:

- `apps/api` — Express and TypeScript, MongoDB, cookie sessions, tenant plugin, outbox, job queue, idempotency.
- `apps/web` — Next.js and the Vuexy React interface, JavaScript.
- `packages/shared` — service statuses, permission keys, chart-of-account codes.

Company roles created with every company are Owner, Manager, Accountant, Dispatcher, and Driver. This exercise did not add a role and did not create Accountant or Dispatcher users. The four requested roles map as follows: SUPER_ADMIN is the platform seed user, COMPANY_ADMIN is Owner, MANAGER is Manager, DRIVER is Driver.

## 3. Implemented modules and the tests that cover them

| Module | Automated coverage | Acceptance exercise |
|---|---|---|
| Auth, sessions, CSRF, invitations | `apps/api/test/access.test.ts` | Browser login and logout for platform, owner, manager, driver |
| Tenant isolation | `access.test.ts`, `tenant.test.ts`, `operations.test.ts` | Second company `vsp-security-test` |
| Roles and grant ceiling | `access.test.ts` | Manager and driver forbidden routes |
| Catalogue, customers, vehicles, services | `operations.test.ts`, `domain.test.ts` | Seeded through the API and opened in the browser |
| Ledger, payments, refunds, tips, commission | `operations.test.ts`, `money.test.ts` | Opening balances, transfer, expense, trial balance |
| Dispatch and offer timeout | `operations.test.ts` | Recommend in the browser; offer expiry observed |
| Attendance and presence | operations routes, acceptance script | Check-in rules via API; Live drivers count |
| Fleet and assets | acceptance script | Both lists opened in the browser |
| Partners | `operations.test.ts` | Partner created; statement refused while the period is open |
| Outbox, queue, idempotency | `outbox.test.ts`, `queue.test.ts`, `idempotency.test.ts`, `transaction.test.ts` | Not re-driven against the acceptance company |
| Menu filtering | `menu-filter.test.ts` | Sidebar differed by role in the browser |
| Env loading | `load-env.test.ts` | API read `apps/api/.env` and the platform user existed |
| Dashboards | `operations.test.ts` manager case | Owner and manager home pages |

## 4. Test companies

| Company | Slug | Status after testing | Notes |
|---|---|---|---|
| VSP Acceptance Testing Company | `vsp-acceptance` | active | UAE, AED, Asia/Dubai. Left populated |
| VSP Security Isolation Test | `vsp-security-test` | active | One customer, Isolation Probe. Suspended during the login check, then restored |
| Harbour Tyres | `harbour` | active | Pre-existing. Not part of this data set and not changed |

Both new companies were created with `POST /api/v1/platform/companies` by the platform user. The setup script is `apps/api/scripts/acceptance-setup.ts` (`pnpm --filter @vsp/api acceptance`). A later run sees that `vsp-acceptance` exists and does not insert another copy. There is no reset script.

## 5. Accounts

Eight logins. Details and passwords: `docs/TEST_CREDENTIALS.local.md`.

| Person | Conceptual role | Application role | Count |
|---|---|---|---|
| Platform Admin | SUPER_ADMIN | platform realm | 1 |
| Amina Hassan | COMPANY_ADMIN | Owner | 1 |
| Noor Al Falasi, Hadi Rahman | MANAGER | Manager | 2 |
| Rami Nasser, Layla Karim, Omar Saeed, Sara Iqbal | DRIVER | Driver | 4 |

Managers were invited and accepted the invitation. The development API returns the invitation token. Drivers were created with `POST /drivers`, which creates the employee, the driver profile, and the login. Every account authenticated.

Driver characteristics:

- Rami Nasser — checked in, five completed jobs. An open offer was created and later expired (see offer timeout).
- Layla Karim — checked in, completed jobs, and one accepted job (`SRV-000026`), so she is at the live-service limit.
- Omar Saeed — checked in, `SRV-000009` is `in_progress`.
- Sara Iqbal — approved leave and `dispatchable: false`. Leave approval by itself does not remove a driver from dispatch.

## 6. Data left in vsp-acceptance

| Record | Count | Notes |
|---|---|---|
| Customers | 12 | Individuals and businesses. One shared phone stored with `phoneWarning` |
| Customer vehicles | 18 | Plates `D 10000`–`D 10017`. A duplicate plate was rejected |
| Catalogue types | 11 | Seeded types plus oil change, vehicle inspection, battery inspection, emergency breakdown, general maintenance |
| Service jobs | 26 | See the status table below |
| Fleet vehicles | 5 | `DXB 44001`–`DXB 44005`, operational. Recovery truck has maintenance and an incident |
| Assets | 10 | `AST-1`–`AST-10`, `in_store` |
| Ledger | balanced | 2910100 minor units on each side (AED 29101.00) |

Service status after the offer-timeout job ran:

| Status | Count |
|---|---|
| pending_assignment | 9 |
| draft | 3 |
| cancelled | 4 |
| completed | 8 |
| accepted | 1 |
| in_progress | 1 |

While the owner dashboard was first opened, the split was pending 8 and assigned 1. The assigned offer then expired and the pending count became 9. That matches `offerTimeoutMinutes` of 5.

Money already posted, in fils: opening cash 500000, opening bank 2000000, bank-to-cash transfer 100000, fuel expense 18500 on account 5200. One completed job included a tip and one was only partly paid. Trial balance after those posts: debits 2910100, credits 2910100, balanced.

## 7. Automated tests

`pnpm --filter @vsp/api test` on 19 December 2026:

- 12 files, 37 tests, all passed, about 69 seconds.
- Includes the regression `shows a manager the operational dashboard without ledger totals`.
- The suite uses `MongoMemoryReplSet`. It does not read or delete `vsp-acceptance`.

`pnpm --filter @vsp/web build` after the finance-page change completed with exit code 0.

## 8. Browser results

Browser: Cursor tab, `http://localhost:3000`. Desktop, then a 390px-wide override for the driver.

| Check | Result | What happened |
|---|---|---|
| Owner login, slug `vsp-acceptance` | PASS | Landed on `/home` as Amina Hassan |
| Owner dashboard figures | PASS | Dispatchable drivers 3, expenses awaiting approval 0, company owes AED 156.00, drivers owe AED 795.00, services JSON matched the API, trial balance balanced at 29101.00 |
| Customers | PASS | All 12 names and phones rendered |
| Services | PASS | `SRV-000001`–`SRV-000026` with status and net |
| Dispatch recommend | PASS | Eight pending jobs. Recommend listed Rami, Layla, and Omar, each "At the live service limit". Sara was absent |
| Finance | PASS | Debits 29101.00, Credits 29101.00, Balanced |
| Fleet | PASS | Five operational vehicles |
| Assets | PASS | Ten assets, `in_store` |
| Owner logout | PASS | Returned to `/login` |
| Manager login (Noor) | PASS | Operational dashboard, no money cards, sentence about ledger totals |
| Manager sidebar | PASS | No Finance, Settlements, or Partners |
| Manager opens `/finance` | PASS after fix | Warning that finance is limited to people with finance access. Journal form hidden |
| Driver login (Rami), 390px | PASS | My jobs, five completed jobs, Check in, Navigate links. No company-admin menu |
| Platform login | PASS | `/platform/companies` lists the isolation company, the acceptance company, and Harbour Tyres, all active |
| Login dev overlay | PASS with a caveat | One login showed a Next.js hydration warning on the login inputs. Sign-in still completed. A later login did not show the badge |

## 9. API results

Executed by `apps/api/scripts/acceptance-setup.ts` and by follow-up authenticated requests. The evidence file `docs/acceptance-evidence.json` is gitignored and records the second script run.

| Check | Result | Evidence |
|---|---|---|
| Create and list the acceptance company, patch address | PASS | First script run |
| Two manager invitations accepted | PASS | First script run |
| Four drivers created | PASS | First script run |
| Duplicate customer phone | PASS | Stored, with `phoneWarning` |
| Duplicate plate | PASS | HTTP 409 `DUPLICATE` |
| Duplicate check-in | PASS | HTTP 422 |
| Check-out without check-in | PASS | HTTP 422 |
| Assign Sara | PASS | HTTP 422 business rule |
| Complete before the driver has started | PASS | HTTP 409 |
| Invalid service type | PASS | HTTP 404 |
| Two managers assign the same job | PASS | Statuses 200 and 409 |
| Eight verified completions, four cancels, drafts, pending | PASS | First script run; counts still match |
| Opening cash, opening bank, transfer | PASS | Second run saw HTTP 409, the posting key already used |
| Unbalanced journal | PASS | HTTP 422 `UNBALANCED_JOURNAL` |
| Fuel expense on account 5200 | PASS | Created, approved, posted (201/200/200) |
| Unknown account 6200 | PASS | HTTP 400 validation. The first script used 6200 by mistake. The API was right to reject it |
| Recurring expense, supplier, partner | PASS | HTTP 201 |
| Partner statement before lock | PASS | HTTP 422 `PERIOD_NOT_LOCKED` |
| Trial balance | PASS | `{"debits":2910100,"credits":2910100,"balanced":true}` |
| Manager dashboard omits ledger fields | PASS | Keys were services, dispatchable drivers, expenses awaiting approval |
| Manager trial balance and company create | PASS | HTTP 403 |
| Driver customers and ledger | PASS | HTTP 403 |
| Driver job list | PASS | Rami sees his own completed jobs |
| Missing session and wrong password | PASS | HTTP 401 |
| Isolation list | PASS | One customer, Isolation Probe |
| Isolation reads an acceptance service | PASS | HTTP 404 |
| Isolation adds a vehicle to an acceptance customer | PASS | HTTP 404 |
| Suspended company login | PASS | HTTP 401 `COMPANY_SUSPENDED`, then the company was set active again (HTTP 200) |
| Service CSV | PASS | Owner HTTP 200, `text/csv`, 27 lines (header + 26 jobs). Manager HTTP 403 |
| Cross-driver accept | BLOCKED | The only remaining assigned offer expired before a correct second probe. See bugs |

## 10. Financial validation

- Posted journals used in the acceptance company balance.
- An unbalanced journal is rejected and is not stored as a posted document (HTTP 422).
- A repeated posting key does not create a second journal (HTTP 409).
- Expense posting debits the category's chart code and credits cash. Code 5200 is the fuel account in `packages/shared`.
- Driver cash collections increase "drivers owe company". Commission and the recorded tip increase "company owes drivers". The owner dashboard showed AED 795.00 and AED 156.00 from those open items.
- Cancelled jobs stay cancelled and are not in the completed set.
- The partner share rule is operating profit on a locked period, at 200 basis points. The statement was refused because the period is open. The period was left open on purpose.

## 11. Security

| Check | Result |
|---|---|
| No session | PASS, HTTP 401 |
| Wrong password | PASS, HTTP 401, same style of failure as an unknown user |
| Manager cannot create a company | PASS, HTTP 403 |
| Manager cannot read the trial balance | PASS, HTTP 403 |
| Driver cannot list customers or the ledger | PASS, HTTP 403 |
| Cross-tenant read and write | PASS, HTTP 404 |
| Suspended tenant cannot sign in | PASS, HTTP 401, then restored |
| Role change by body field | Covered by `access.test.ts` (delegated manager cannot grow permissions) |
| Login rate limit | Implemented in memory, 20 attempts per 15 minutes per key. Not driven to the limit against the demo users, so the live counter was not exhausted |
| Password policy | Minimum length 10. The acceptance passwords meet it. HIBP is not called |
| Invitation tokens in production | NOT re-tested under `NODE_ENV=production`. Code hides them outside development |

Coordinate range checks are NOT IMPLEMENTED. A heartbeat with latitude 999 is stored. That was recorded on purpose and was not treated as a passing validation test.

## 12. Tenant isolation

Company A (`vsp-acceptance`) and company B (`vsp-security-test`):

- B's customer list returns only Isolation Probe.
- B cannot read A's service (404).
- B cannot attach a vehicle to A's customer (404).
- The automated suite additionally asserts company A cannot read company B.

## 13. Performance

No load test was run. Lists used by the screens request up to 100 rows. The acceptance volumes (26 services, 12 customers, 18 vehicles) rendered without a visible stall in the local browser. Dashboard, customer, service, fleet, and asset pages loaded their API data. N+1 behaviour was not measured. Login throttling and the job runner are in-process. That is a production-readiness limit, not a defect found in this data set.

## 14. Bugs discovered

1. The dashboard route and the home page required `finance.reports.view`, so a manager was shown the driver job list instead of the operations dashboard.
2. Customer vehicle plates were not unique per company, so the same registration could be saved twice.
3. The finance screen stayed on "Loading trial balance…" after a 403, and the journal form was still on the page for a manager who opened `/finance` directly. The API already returned 403.
4. The first acceptance script posted fuel to account `6200`. The chart has no such code. The API correctly returned validation 400. The expense row existed but was not posted until the script used `5200`.
5. A security probe selected "any assigned service" and then called accept as Layla. The service was her own offer, so HTTP 200 was correct. The script marked it FAIL. That result is an invalid test, not a product defect. `SRV-000026` remains accepted because of that call.
6. Login can show a Next.js hydration warning on the MUI inputs. Authentication still succeeds. This was not changed in this pass.

Earlier, already fixed before this acceptance pass: the API did not load `apps/api/.env`, the theme could mismatch on first paint, and the finance page could flash "Not balanced" while the trial balance was still loading.

## 15. Bugs fixed in this pass

1. `GET /dashboard` allows `services.create`, `dispatch.assign`, or `finance.reports.view`. Ledger totals are included only when the caller has `finance.reports.view`. The home page follows the same split. Regression: `operations.test.ts` ("shows a manager the operational dashboard without ledger totals").
2. Unique index `company_plate_unique` on company and plate. Duplicate creates return `DUPLICATE`.
3. `FinanceView` does not call the trial balance or render the journal form unless the session has the matching permission. A forbidden user sees an explanation instead of a stuck loading line.
4. The acceptance script posts fuel to `5200` and, when `vsp-acceptance` already exists, exits without inserting more journals, expenses, or partners.

## 16. Remaining defects

- Login hydration warning in development (item 6 above). It does not block sign-in.
- The driver My jobs page does not show an offer after the five-minute timeout, which is the intended timeout, but it means the demo no longer has an Accept/Reject button unless a new assignment is made.
- Rami, Layla, and Omar are each at the live-service limit, so Recommend will not offer an eligible driver until one live job ends or is rejected. Sara stays excluded.
- Profile, Settings, Pricing, and FAQ in the avatar menu are still the template entries. They were not part of the product flows under test.

## 17. Unsupported or only partly present

| Item | Status |
|---|---|
| Pre-assignment approval status | NOT IMPLEMENTED. Submit moves a draft to `pending_assignment`. Verification is after completion when policy requires it |
| Failed-service status | NOT IMPLEMENTED. Cancel is the terminal path |
| Reschedule action | NOT IMPLEMENTED |
| Excel and PDF export | NOT IMPLEMENTED. CSV of services is implemented |
| Invoice document | NOT IMPLEMENTED. Pricing is on the service; money is in the ledger |
| Chart-of-accounts CRUD | NOT IMPLEMENTED. The system chart is fixed |
| Customer archive or delete | NOT IMPLEMENTED |
| Fleet mileage and insurance fields | NOT IMPLEMENTED. Registration, status, maintenance, and incidents exist |
| Asset assignment and condition workflow | NOT IMPLEMENTED. Create and list exist |
| Coordinate validation | NOT IMPLEMENTED |
| Leave blocks dispatch by itself | NOT IMPLEMENTED. Set `dispatchable` false as well |
| Native offline driver app | NOT IMPLEMENTED. Phone browser only |
| SMS and WhatsApp | NOT IMPLEMENTED |
| Email delivery to a mailbox | NOT IMPLEMENTED. The job logs the message. Development responses include invitation and reset tokens |
| Backup restore drill and load test | NOT EXECUTED. Documented in `docs/OPERATIONS.md` only |

## 18. External integrations not verified

- No mailbox provider. No message was received in an inbox.
- No SMS provider.
- No live GPS device. Coordinates used by the script were synthetic.
- OpenStreetMap and Google Maps links are ordinary URLs. They were not required to load a map tile for the verdict.

## 19. Production-readiness risks

- Login rate limiting is in memory and does not span processes.
- Email is log-only until an `email.send` provider is attached.
- Offer timeout is 5 minutes. A worker must be running or offers sit in `assigned`.
- Do not lock the acceptance period if the company is still for demonstrations.
- The platform seed password lives only in the local env file and the gitignored credentials file. Change it before any shared environment.
- Replica-set backup and a restore drill have not been executed.
- Journal and audit collections must not be writable by an update or delete at the database role. The API does not expose those operations.

## 20. Acceptance assessment

The local platform runs the company, people, catalogue, vehicle, service, dispatch, attendance, fleet, asset, and ledger paths that are actually built. Role separation and tenant isolation held for the cases that were executed. The acceptance company and its records are still in the local database.

The product is not a finished commercial rollout: mail is not delivered, several requested report and asset workflows are absent, coordinate checks are absent, and backup and load tests were not run. Those gaps are listed above as not implemented or not executed. They were not papered over with extra screens.

## 21. Support requests and background jobs

This pass was executed on 19 December 2026 against the same local database. The acceptance company, isolation company, Harbour Tyres, and the existing test accounts were left in place. Credentials stay in `docs/TEST_CREDENTIALS.local.md`.

### Why the pages looked empty

Support requests was empty because no support-access record existed yet. The create action lives on the company detail page, not on the Support requests list.

Background jobs was empty because the page defaulted the status filter to `dead`. The API already had succeeded jobs. After the filter defaulted to all, the jobs appeared.

### Support requests

| Check | Result | Evidence |
|---|---|---|
| Super Admin creates a request from the acceptance company | PASS | UI request with reason `Testing customer service issue and investigating a driver assignment problem.` Status pending |
| Company owner sees requester, company, reason, and date | PASS | Administration → Support access |
| Owner approves | PASS | Status approved, grant active for two hours |
| Super Admin enters the company and inspects customers, vehicles, services, drivers, and finance | PASS | Support banner, customer list, `SRV-000028`, driver list, trial balance 29101.00 balanced |
| Create customer during support | PASS | UI showed `Support access is read-only`. Customer count stayed 14. Probe name was not stored |
| Direct API writes during support | PASS | Customer create, customer patch, driver check-in, and journal post returned 403 |
| Customer delete | NOT IMPLEMENTED | No delete route exists |
| Decline a second request | PASS | Status declined. Entering that grant returned 403 |
| Expiration | PASS | Production lifetime stayed two hours. A local fixture set `expiresAt` in the past. List status `expired`. Enter and customer read returned 403 |
| Revocation before expiry | PASS | Status `revoked`. Later reads failed. Audit `support.revoke` recorded |
| Manager or driver approves | PASS | HTTP 403 |
| Super Admin reads company data with no grant | PASS | HTTP 403 |
| Forged or other-tenant customer id during a grant | PASS | HTTP 404 |
| Audit history | PASS | `support.request`, `support.decide`, and `support.revoke` present |

### Background jobs

Registered handlers: `email.send`, `dispatch.offer_timeout`, `tracking.purge`, `ledger.integrity`, `expenses.recur`. The worker and scheduler start with the API. There is no separate worker command. Jobs persist in MongoDB collection `jobs`. The worker polls about once a second. The scheduler enqueues daily company jobs on boot and then every hour.

| Check | Result | Evidence |
|---|---|---|
| Invitation email job | PASS | `email.send` succeeded. Delivery is log-only. API log `You have been invited` |
| Password-reset email job | PASS | `email.send` succeeded. Jobs API and UI did not return the token or payload |
| Dispatch offer expiry | PASS | `SRV-000028` assigned to Rami, not accepted. Job `runAt` moved earlier in the local database. Assignment `expired`. Service `pending_assignment`. Manager dispatch listed it as waiting. Driver My jobs showed only completed jobs and no Accept button |
| Recurring expense | PASS | Probe definition created one submitted expense `EXP-000004`. A second `expenses.recur` run left the count at 1 |
| Ledger integrity | PASS | Job succeeded. Details showed integrity result `ok`. Trial balance 2910100 / 2910100 |
| Location cleanup | PASS | A 40-day-old labelled point was removed. A point recorded today remained |
| Failure, retry, dead, requeue | PASS | `test.missing_handler` failed, retried, became dead at 2/2, was requeued from the UI, and the worker processed it again. Recurring expense count stayed 1 |
| Super Admin jobs page | PASS | 41 jobs visible with type, status, company, created, last attempt, retries, and error |
| Company owner, manager, and driver job administration | PASS | API 403. Manager and driver pages showed Forbidden |
| Lease reclaim and scheduled dedup | PASS | Covered by `jobs-admin.test.ts` and `queue.test.ts` |

### Automated tests and builds

`pnpm --filter @vsp/api test`: 14 files, 49 tests, all passed.

There is no frontend test runner in `apps/web`. Frontend checks were done in the browser.

`pnpm --filter @vsp/api build`: exit 0.

`pnpm --filter @vsp/web build`: exit 0.

### Remaining limits

- Email is still log-only. A succeeded `email.send` job is not mailbox delivery.
- Customer delete is not implemented.
- The production support grant still lasts two hours. Expiration was tested with a local clock fixture.
- Offer timeout remains 5 minutes. The live expiry run moved the job `runAt` earlier instead of waiting.
- About is still the placeholder page.
