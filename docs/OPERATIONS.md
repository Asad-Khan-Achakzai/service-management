# Running the Vehicle Service Platform

## Local

1. Copy `.env.example` to `apps/api/.env` and `apps/web/.env.local`.
2. Start a single-node MongoDB replica set. Transactions and the event stream require it. The example URI is `mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true`.
3. `pnpm install`
4. `pnpm --filter @vsp/api migrate:identity -- --apply` on a new database, after a dry-run.
5. `pnpm --filter @vsp/api migrate:notifications -- --apply` after a dry-run. Until that finishes, notification publishing stays paused. Details are in `docs/NOTIFICATIONS.md`.
6. `pnpm --filter @vsp/api migrate:indexes -- --apply` after a dry-run. The API keeps `autoIndex` disabled, so unique and TTL indexes are not created on startup.
7. `pnpm --filter @vsp/api dev`
8. `pnpm --filter @vsp/web dev`
9. Open `http://localhost:3000/login`. Use `localhost`, not `127.0.0.1`. The API rejects a state-changing request whose `Origin` is not `WEB_ORIGIN`.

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
- Production requires Atlas `MONGODB_URI` and `MONGODB_DB=service_management`. A missing URI, a localhost URI, or any other database name fails startup. The API does not fall back to local MongoDB.
- Production requires `MEDIA_STORAGE_PROVIDER=r2`, `R2_BUCKET=vps`, R2 credentials, and either `R2_ENDPOINT` or `R2_ACCOUNT_ID`. Missing R2 config fails startup. The API does not fall back to local disk.
- Keep Atlas and R2 secrets in the host environment only. Do not commit them, and do not log `MONGODB_URI` or R2 secret values.
- Put the web app and the API behind one origin, or keep `WEB_ORIGIN` equal to the browser origin. A foreign `Origin` on a state-changing request is rejected. An API-only Render deploy will not make a localhost web app work, because production cookies are `Secure` and `SameSite=lax`.
- Run one API process per rate-limit window. Login throttling is in memory.
- Take a replica-set backup. Restore it into a scratch database and run `POST /api/v1/ledger/integrity` as a user with `finance.integrity.run`. A restored company must still fail cross-company reads.
- Do not grant the application role update or delete on `journalentries` and `auditlogs` in production. The API does not expose those operations. The database user should not have them either.
- Email delivery logs the recipient and subject. It does not call a provider. Attach a provider to the `email.send` job before relying on password reset outside a development machine.
- `UPLOAD_DIR` is for short-lived multipart temp files in production. Durable media lives in the private R2 bucket `vps`. Reads stay on authenticated `GET /api/v1/files/:id`, including Range requests.

### Fresh Atlas database

Do not copy the local development database. Initialize a new `service_management` database in this order:

1. Create the Atlas user and network access. Confirm the cluster is a replica set so transactions work. Allow the API host outbound IPs.
2. Set the production environment variables. Do not serve traffic until migrations finish.
3. Dry-run, then apply `pnpm --filter @vsp/api migrate:identity` and `pnpm --filter @vsp/api migrate:identity -- --apply`.
4. Dry-run, then apply `pnpm --filter @vsp/api migrate:notifications`, `pnpm --filter @vsp/api migrate:notifications -- --apply`, and `pnpm --filter @vsp/api migrate:notifications -- --verify`.
5. Dry-run, then apply `pnpm --filter @vsp/api migrate:indexes` and `pnpm --filter @vsp/api migrate:indexes -- --apply`. This uses `createIndexes()` only.
6. Start the API. Boot creates job, attendance, and tracking indexes, runs attendance and document migrations, and seeds the platform user when both seed variables are set.
7. Create the first company through the platform admin.

`GET /api/v1/health` reports process and Mongo connection state. It does not prove indexes or R2.

### Render API service

Use these commands from the repo root. Do not use a full `pnpm install` or root `pnpm build` on the API service: those install or build web and mobile as well.

Build command:

```bash
pnpm install --frozen-lockfile --filter @vsp/api... --prod=false && pnpm build:api
```

`--filter @vsp/api...` installs only `@vsp/api` and `@vsp/shared`. `--prod=false` is required because Render sets `NODE_ENV=production` during build, and compilation still needs TypeScript. `pnpm build:api` builds `@vsp/shared` first, then `@vsp/api`.

Start command:

```bash
pnpm --filter @vsp/api start
```

Migrations currently run through `tsx`, so a one-off job must install with `--prod=false` as well.

Mandatory Render variables: `NODE_ENV=production`, `PORT`, `MONGODB_URI`, `MONGODB_DB=service_management`, `WEB_ORIGIN`, `MEDIA_STORAGE_PROVIDER=r2`, `R2_ACCOUNT_ID`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET=vps`, `R2_REGION=auto`. Supply the Atlas URI, R2 secrets, production web origin, and first platform admin credentials manually. After first boot, rotate the seed password.
