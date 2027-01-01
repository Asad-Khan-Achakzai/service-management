# Notification system verification report

Revision 2 of the VSP notification plan is implemented in this workspace. This report records what was verified on 1 January 2027. It does not claim that real phones received a push.

## Implementation

Ordinary notifications use VSP's transactional outbox. `publishNotification` writes `notification.publish` in the same transaction as the business change. The consumer creates inbox rows, applies preferences, and queues one delivery per verified phone. Incoming service alerts use `OfferAlert` and their own dispatcher.

Covered behaviour includes:

- Inbox, unread count, preferences, destinations and read state
- Verified push devices bound to the refresh-token family
- Distinct delivery states, retry, expiry, dead-letter listing and requeue
- Driver offers, atomic accept, reject, expiry and reassignment
- Remaining business events, including document-expiry reminders
- Immutable announcements with resumable fan-out
- Delivery health counts with no tokens, titles or user ids

iOS Time Sensitive uses interruption level only. There is no Time Sensitive entitlement and no Critical Alerts entitlement. The product does not promise to bypass Silent Mode or Focus. Android full-screen intent is optional. Driver readiness is `ready`, `limited`, `stale` or `unavailable`. A phone that has not been opened in 24 hours is not treated as unavailable for that reason alone. Push submission is not proof of display.

Assignment and reassignment stay server-authoritative. A previous driver cannot accept an expired, cancelled or reassigned offer.

## Files and APIs

Shared catalog and preference rules live in `packages/shared`. API notification code lives in `apps/api/src/modules/notifications` and `apps/api/src/modules/offers`. Business publishers were added to ops, access and attendance modules. Web screens are `/admin/notifications` and `/admin/announcements`. Mobile inbox, registration, offer screens and native alert setup are in `apps/mobile`.

Main routes:

- `GET /notifications`, `/unread-count`, `/:id`, `POST /:id/read`, `/read-all`
- `GET` and `PATCH /notifications/preferences`
- `POST /push/devices`, `/confirm`, `DELETE /push/devices/:id`, `POST /push/test`
- `GET /notifications/health`
- Announcement create, edit, publish and withdraw
- `GET /dispatch/alert-readiness`
- Platform dead-letter list and requeue

`announcementsRouter` is mounted before `notificationsRouter` so `/notifications/health` is not captured by `/notifications/:id`.

## External configuration

Still missing, so real push cannot be claimed:

- Expo project id
- Firebase `google-services.json`
- APNs key and Apple Developer membership
- Android release signing
- Physical Android and iPhone test devices
- A real Google Maps key. Local Android config still falls back to `missing-maps-key`.

`PUSH_ENABLED` and `OFFER_ALERTS_ENABLED` stay off until those credentials exist. Automated push tests use a fake Expo transport.

## Migrations

Command: `pnpm --filter @vsp/api migrate:notifications`, then `--apply`, then `--verify`.

Dry-run on the live development database `service_management` reported missing notification indexes, 61 notifications needing categories, 53 dispatched outbox events needing retention, 13 roles needing `services.view`, and 4 owner roles needing `announcements.manage`. That dry-run wrote nothing. `--apply` was not run on `service_management`.

The isolated database `vsp_notify_test` was migrated and verified. After apply, verify reported no remaining steps.

Until the development database is migrated, the live API on port 4000 keeps notifications paused.

## Test results

- API suite: 52 files, 211 tests passed
- Ten end-to-end scenarios in `apps/api/test/notification-e2e.test.ts`: 10 passed
- API typecheck, lint and build passed
- Mobile typecheck passed; 49 mobile tests passed
- Notification web files linted clean. The full web lint command still reports pre-existing issues in unrelated screens.

The ten scenarios were assignment, rejection, review, attendance approval, expense recipients, immutable announcement, push off with in-app on, Expo failure and recovery, tenant isolation, and device revocation.

## Browser evidence

Isolated servers used API `4001`, web `3001` and database `vsp_notify_test`. Live ports 3000 and 4000 were left on `service_management`.

On `http://localhost:3001`:

- Company Admin opened Announcements, created a draft, edited it, published it, and later withdrew it
- After fan-out the card showed 4 delivered and no Edit button
- The published item appeared in the owner inbox and on the driver inbox API
- Withdraw hid the item from both inboxes
- Delivery health showed counts only, including the note that Expo acceptance does not prove display
- A driver received 403 from announcement and health routes

## Device testing

The 22-row urgent-alert matrix was not run. No physical Android or iPhone was available, and emulator results do not count. Real push, lock-screen behaviour, Time Sensitive, Focus, silent mode and full-screen incoming alerts remain unproven.

## Failures and remaining work

- Live development database still needs an authorized `migrate:notifications --apply`
- Real-device urgent-alert matrix is outstanding
- External push and Maps credentials are outstanding
- SSE remains single-process. A second API instance needs a shared change source before live updates are reliable across instances
- Full web lint is not clean because of pre-existing issues outside the notification screens

## Security

Health, dead-letter lists and lock-screen offer text stay free of tokens, customer contact details and other users' ids. Drivers cannot manage announcements or read delivery health. Tenant isolation held in the announcement and offer scenarios. Secrets were not copied from PharmaERP. No production migration was applied.

## Regression

The full API suite includes attendance, tracking, dispatch, services, auth, identity, media, ledger and support tests. Those files passed in the 211-test run. Background location, foreground service, Google Maps wiring and the custom iOS SceneDelegate were not replaced.
