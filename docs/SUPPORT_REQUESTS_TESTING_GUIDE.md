# Support requests testing guide

Local app: `http://localhost:3000/login`. Use `localhost`, not `127.0.0.1`. Passwords are only in `docs/TEST_CREDENTIALS.local.md`.

The platform seed user is the Super Admin for this product. Sign in with that email and password.

## How Super Admin creates a request

1. Sign in as the platform administrator.
2. Open **Companies**.
3. Open **VSP Acceptance Testing Company**.
4. Enter a reason of at least three characters.
5. Click **Request read-only support access**.
6. Open **Support requests**. The new row is **pending**.

The Support requests page does not create requests. It lists them. An empty page means no request has been submitted yet.

## How Company Admin approves it

1. Sign out.
2. Sign in as the Company Admin of `vsp-acceptance`.
3. Open **Administration → Support access**.
4. Check the company, requester, reason, and request date.
5. Click **Approve** or **Decline**.

Managers and drivers do not have `support_access.decide`. The API returns 403 if they try.

## How temporary access works

Approval sets `expiresAt` to two hours after the decision. The Super Admin then clicks **Enter company** on the approved row. The API sets an HTTP-only `vsp_support` cookie. Company screens open in a read-only support session. A banner shows the company and the expiry time. **Leave support** clears the cookie and returns to the platform pages.

The grant is bound to the request id, the requesting platform user, status `approved`, and an unexpired `expiresAt`. A forged company id cannot move the session into another tenant. Reads stay inside the granted company.

## How read-only access is enforced

The API marks the session `supportReadOnly`. Any company request that is not GET or HEAD is rejected with `Support access is read-only`. That check runs for permissioned routes and for routes that only require a login, such as driver check-in. Direct API calls are rejected the same way. The company screens also hide add, edit, assign, and similar write actions during the support session. Those hidden buttons are a convenience. The API remains the control.

Without an approved active grant, the platform user cannot read company customers, services, drivers, or the trial balance.

## How to test expiration

Do not wait two hours, and do not shorten the production two-hour lifetime.

1. Approve a request.
2. Confirm **Enter company** works.
3. In the local database only, set that request's `expiresAt` to a time in the past.
4. Reload. The row shows **expired**. Entering the company fails. A request that sends `x-support-access` for that id receives 403.
5. Confirm the production approval path still writes `Date.now() + 2 hours`.

## How to test rejection

1. Create a second request.
2. Sign in as the company owner and click **Decline**.
3. The Super Admin list shows **declined**.
4. **Enter company** is not offered. Company reads with that request id fail.

## How to revoke access

On an approved, unexpired row:

- The company owner clicks **Revoke** under **Administration → Support access**.
- The Super Admin can also click **Revoke** on **Support requests**.

Revocation sets status `revoked` and ends the grant immediately. Later company reads fail. The company audit log records `support.request`, `support.decide`, and `support.revoke`.
