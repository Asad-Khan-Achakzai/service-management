# Unified authentication and global email identity

This document records the implemented login, identity, and role changes. It replaces the earlier per-company email uniqueness and portal-plus-slug sign-in.

## Previous flow

`POST /api/v1/auth/login` required `portal`, and a company login also required `companySlug`. The API looked up the company by slug, then found a user by email or phone inside that company. Platform users were a separate email namespace. The same address could exist in two companies, or once as a platform user and once as a company user.

The web login page asked for portal, company slug, identifier, and password. Forgot password asked for the company slug.

`PATCH /users/:id` replaced `email` immediately.

## New flow

The web login and forgot-password pages send email and password, or email only. The API normalizes the email (trim, lowercase) and finds one user by `emailNormalized`. Portal, slug, realm, and any client `companyId` are ignored when choosing the tenant. The session is bound to the `companyId` stored on the user document.

After login:

- Super Admin goes to `/platform/companies`.
- Company Admin, Manager, and Driver go to `/home`.
- `/home` already shows the driver console when the session has none of `finance.reports.view`, `services.create`, or `dispatch.assign`.
- `/driver` remains My jobs.
- Refresh restores the session and stays on the current URL.

Unknown email, wrong password, invited, suspended, and deactivated accounts return `Invalid credentials`. A missing, suspended, or deactivated company is rejected after a successful password check.

## Compatibility

`POST /auth/login` and `POST /auth/token` still accept the old body `{ portal, companySlug, identifier, password }`. If `email` is present, it wins. If `identifier` contains `@`, it is treated as email. If `identifier` has no `@`, it is treated as a phone number and succeeds only when exactly one active company user has that `phoneNormalized`. Zero or many matches return `Invalid credentials`.

The web app does not send portal, slug, or phone.

## Global identity

Users stay in one `users` collection.

- `email` is stored trimmed and lowercased.
- `emailNormalized` is the uniqueness key. Gmail dots and plus aliases are not stripped.
- A unique partial index on `{ emailNormalized: 1 }` covers every string value, across companies and the platform realm.
- `pendingEmailNormalized` has its own unique partial index.
- `emailclaims` holds one row per reserved address so an active email and a pending change cannot claim the same value under concurrency.
- Phone uniqueness stays `{ companyId: 1, phoneNormalized: 1 }` for company users.
- Inactive, invited, suspended, and deactivated users keep their email.
- Customer and employee contact emails are not login identities.
- A phone-only account may have a null email. Empty or invalid emails are rejected.

One email cannot belong to two companies. Multi-company membership is not supported.

## Sessions and tenant binding

Sessions remain hashed cookie tokens. `authenticate` loads the user from the session. For a company user it opens tenant context from the stored `companyId`. Tenant models still fail closed when that context is missing. Support access remains a separate approved, read-only, two-hour grant.

Password reset, password change, and a completed email change revoke the appropriate sessions. Logout revokes the current session and clears the support cookie.

## Email change

`PATCH /users/:id` updates name and phone only.

1. The signed-in user, or a manager with `users.manage`, requests a new address.
2. The request must include the current password of the account whose email is changing.
3. The new address is reserved as `pendingEmail`. The active email does not change.
4. A verification message is queued to the new address, and a notice is queued to the current address. Delivery is still the log-only `email.send` job.
5. Confirming the token swaps the addresses, writes an audit row without the token, and revokes the user's sessions.
6. A second request replaces the previous pending token. Cancel clears the pending fields.

The confirmation page is `/confirm-email-change`.

## Password recovery

Forgot password accepts `{ email }`. A missing or inactive identity still returns success and sends nothing. Tokens stay hashed, expire in one hour, are single-use, and revoke every session for that user.

## Roles

Canonical types:

- Super Admin: platform realm, `companyId: null`.
- Company Admin: renamed Owner template, rank 100, `isOwnerRole: true`, every company permission.
- Manager: rank 60, including the existing dispatch keys.
- Driver: rank 10, no company permission keys.

Custom roles remain optional permission bundles under the existing grant ceiling. They are not a fifth canonical type.

New companies seed Company Admin, Manager, and Driver only. Accountant and Dispatcher documents are retired in place, not deleted. Retired roles cannot be assigned or edited. Finance and dispatch permission keys stay in the catalog.

## Uniqueness migration

The running API connects with `autoIndex: false`. Tests may keep automatic indexes on the memory server. Production and local indexes are created by:

```bash
pnpm --filter @vsp/api migrate:identity
pnpm --filter @vsp/api migrate:identity -- --apply
```

Deployment order:

1. `mongodump` the database and record current `users` and `roles` indexes.
2. Dry-run. Abort on duplicate normalized emails, invalid login emails, or a user assigned to Accountant or Dispatcher.
3. Pause identity writes (`IDENTITY_WRITES_PAUSED=1`).
4. Apply: backfill `emailNormalized`, create the unique indexes, verify a duplicate insert is rejected, then drop `companyId_1_email_1` and the platform-only `email_1` index.
5. Rename Owner templates to Company Admin, retire unused Accountant and Dispatcher documents, and rebuild assignable lists.

Do not invent replacement addresses. If a step after the backup fails, restore the dump or recreate the previous indexes.

## Security controls

Login and reset keep the in-memory 15-minute limiter, keyed by IP and normalized email or phone. Password verification still uses a dummy hash when no user exists. Invitation acceptance still requires the hashed token, expiry, and `invited` status.

## Remaining limitations

- The rate limiter does not coordinate across multiple API processes.
- Email verification is only as real as the log-only mailer until a provider is configured.
- A new environment must run the identity migration before relying on unique indexes, because startup no longer creates them.
