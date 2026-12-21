# Running the Vehicle Service Platform

## Local

1. Copy `.env.example` to `apps/api/.env` and `apps/web/.env.local`.
2. Start a single-node MongoDB replica set. Transactions and the event stream require it. The example URI is `mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true`.
3. `pnpm install`
4. `pnpm --filter @vsp/api migrate:identity -- --apply` on a new database, after a dry-run.
5. `pnpm --filter @vsp/api dev`
6. `pnpm --filter @vsp/web dev`
7. Open `http://localhost:3000/login`. Use `localhost`, not `127.0.0.1`. The API rejects a state-changing request whose `Origin` is not `WEB_ORIGIN`.

The API reads `apps/api/.env` on startup and does not override variables the process already has. The first boot creates a platform user when `SEED_PLATFORM_EMAIL` and `SEED_PLATFORM_PASSWORD` are both set. The example password is a placeholder, not a committed secret. Change it before any shared environment.

Sign in with email and password. The API resolves the company from the user record. Email is unique across companies and the platform. After a new environment is created, run `pnpm --filter @vsp/api migrate:identity -- --apply` so the unique email indexes exist. The API does not create those indexes on startup. Details are in `docs/UNIFIED_AUTHENTICATION_AND_GLOBAL_EMAIL_IDENTITY.md`.

## What a browser can and cannot do

Drivers use the phone browser at `/driver`. Check-in can send a GPS reading from the page. A browser tab cannot keep sending location after the screen locks, and the live map marks a driver offline when the last heartbeat is older than the company policy (`offlineAfterSeconds`, default 180). Do not treat a logged-in driver as checked in.

## Money

Amounts are integer minor units. Journals are insert-only. A correction is a reversal. Revenue stays unrecognised until the company policy says so. The default is manager verification, and tax is off until `taxMode` is set to `exclusive`. Partner statements use operating profit for a locked period, at the partner's basis points (default 200, which is 2 percent). They are refused while the period is open.

## Daily jobs

The worker and the scheduler start with the API process (`pnpm --filter @vsp/api dev` or `pnpm --filter @vsp/api start`). There is no separate worker command. On boot, and then once an hour, the API enqueues, per active company, a location purge, a ledger integrity run, and due recurring expenses. Duplicate enqueues for the same company and day are ignored. Location points older than `locationRetentionDays` (default 30) are deleted for that company only.

## Production

- Set `NODE_ENV=production`. Session cookies are then `Secure`, and invitation or reset tokens are not returned in API responses.
- Put the web app and the API behind one origin, or keep `WEB_ORIGIN` equal to the browser origin. A foreign `Origin` on a state-changing request is rejected.
- Run one API process per rate-limit window. Login throttling is in memory.
- Take a replica-set backup. Restore it into a scratch database and run `POST /api/v1/ledger/integrity` as a user with `finance.integrity.run`. A restored company must still fail cross-company reads.
- Do not grant the application role update or delete on `journalentries` and `auditlogs` in production. The API does not expose those operations. The database user should not have them either.
- Email delivery logs the recipient and subject. It does not call a provider. Attach a provider to the `email.send` job before relying on password reset outside a development machine.
