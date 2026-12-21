# Implementation report

P0 through P12 of the approved Revision 2 plan are in this workspace. The web app is the Vuexy Next.js application in JavaScript. The API is Express, Mongoose and TypeScript. MongoDB remains the database. The running app does not use the files under `theme/`.

This is not a claim that every deferred product idea is built. Maintenance/handyman as a separate business, import/export, commercial parts inventory, native apps, quotations, a customer portal, statutory payroll, Arabic UI and bulk import stay out, as sections 5 and 24 of the plan require.

## What was verified in this pass

- API typecheck passed.
- API lint passed after an unused import was removed.
- Web production build passed.
- API tests: 11 files, 35 tests, plus `test/load-env.test.ts` (1 passed) after the env loader was added. The operations suite posts a tyre job from a catalogue snapshot through recognition, refuses a second completion, refuses an unbalanced journal, refuses a duplicate posting key, refuses a partner statement on an open period, keeps another company's customers out of the list, records a fleet incident and stores a recurring expense.
- Browser, on `http://localhost:3000`:
  - Platform sign-in reached Companies.
  - A company named Harbour Tyres (`harbour`, status active) was created from the form.
  - Sign-out returned to the login page.
  - The company owner signed in with slug `harbour` and reached the operations dashboard.
  - A driver, Sami Driver (`EMP-000001`), was created and listed as dispatchable.
  - Load default vehicle services listed flat tyre, tyre replacement, battery replacement, jump-start, roadside assistance and vehicle recovery with their seeded prices.
  - A customer, Lina Customer, was saved and listed.
  - Finance posted journal `JNL-000001`. After reload the trial balance read Debits 25.00, Credits 25.00, Balanced. The dashboard then showed 1 dispatchable driver and the same 25.00 trial balance.
  - Company settings showed tax off, revenue recognised on manager verification, selfie not required, and the 2% operating-profit partner note.
  - Services, at a 390px-wide viewport, showed the draft form with no horizontal page overflow. My jobs showed Check in and the locked-screen location limitation.
- A hydration warning on the login button was caused by the theme choosing the OS colour scheme on the first client render. The first render now uses the server mode and applies the OS scheme after mount. Reloading the platform console no longer opened the Next.js error overlay.

The local owner and driver passwords exist only in this development database. They were entered in the browser during this check. The platform user comes from `SEED_PLATFORM_EMAIL` / `SEED_PLATFORM_PASSWORD` in `apps/api/.env`.

## Fixes made while verifying

- The API now reads `apps/api/.env` at startup without overriding variables the process already has. Before this, a dev server started without those variables created no platform user, and the documented seed login failed.
- The finance screen no longer calls an empty trial balance "Not balanced" while the request is still loading.
- Posting a manual journal refreshes the trial-balance query.

## Phase status

| Phase | State |
| --- | --- |
| P0 Foundation | Implemented. Covered by the foundation tests. |
| P1 Access | Implemented. Covered by `access.test.ts` and the browser sign-in. |
| P2 Master data | Implemented. Employees, drivers, compensation, documents, customers, vehicles, versioned catalogue and shifts are in the API. The browser created a driver, a customer and the default catalogue. |
| P3 Ledger | Implemented. Chart, balanced journals, posting keys, reversals, transfers, opening balances, period lock, trial balance and integrity run. The browser posted one balanced journal. |
| P4 Services | Implemented. Draft, snapshot, submit, cancel and stale-version checks are in the API suite. The services screen was opened. A full job was not clicked through in the browser. |
| P5 Service finance | Implemented in the API suite, including recognition on verification, deposits, payments, refunds and commission open items. VAT stays off until a company policy changes it. |
| P6 Attendance and tracking | Implemented. Check-in, leave, heartbeat, presence derived at read time, and the location retention job. The driver page explains that a browser tab cannot keep reporting location after the screen locks. |
| P7 Dispatch and driver console | Implemented in the API suite: ranking, checked-in eligibility, assignment conflict, offer timeout, accept, reject, advance and complete. The driver page was opened. Accept and complete were not clicked because this owner had no assigned job. |
| P8 Driver finance | Implemented: open items, settlements and payroll accrual. |
| P9 Partners | Implemented. 2% of operating profit on a locked period. A statement on an open period is refused by the test. |
| P10 Fleet and assets | Implemented. Vehicles, maintenance, incidents, movements and disposal. The API test created an incident. |
| P11 Intelligence | Implemented. The dashboard numbers above came from the database. Service CSV is linked from Finance. The audit screen is in the administration menu. |
| P12 Operations | Runbook is `docs/OPERATIONS.md`. Hourly jobs purge locations, run ledger integrity and generate due recurring expenses per active company. CI runs lint, typecheck, tests and both builds. |

## Not implemented

- Native driver app, commercial parts inventory, maintenance/handyman as its own business, and import/export.
- A live email provider. Password-reset mail is a log-only job.
- A breach-corpus password check. The API uses a local denylist.
- A backup-and-restore drill and a load test. The runbook says how to restore and re-run integrity. Those steps were not executed in this pass.
- Redis. Login throttling is in memory for one API process.

## Money rules in force

- Amounts are minor units.
- A journal must balance. Reusing a posting key is rejected.
- Journals are not updated. A correction is a reversal.
- A payment taken before recognition is a deposit. Recognition applies deposits to the receivable.
- Completing the same service again is a conflict.
- Commission is an open item the company owes the driver. Cash the driver collected is an open item the driver owes the company.
- Partner share uses operating profit after the period is locked. It is not 2% of gross revenue.
- Tax mode defaults to none. Revenue recognition defaults to manager verification.

## How to run

See `docs/OPERATIONS.md`. Open `http://localhost:3000/login`. `127.0.0.1` is rejected when `WEB_ORIGIN` is `http://localhost:3000`.

Acceptance testing of the local demo company is recorded in `docs/TESTING_AND_ACCEPTANCE_REPORT.md`. Follow `docs/MANUAL_TESTING_GUIDE.md`. Account passwords are only in `docs/TEST_CREDENTIALS.local.md`, which is gitignored.

Acceptance testing of the local demo company is recorded in `docs/TESTING_AND_ACCEPTANCE_REPORT.md`. Follow `docs/MANUAL_TESTING_GUIDE.md`. Account passwords are only in `docs/TEST_CREDENTIALS.local.md`, which is gitignored.
