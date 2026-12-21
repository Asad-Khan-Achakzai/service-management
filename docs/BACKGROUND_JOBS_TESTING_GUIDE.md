# Background jobs testing guide

## How background jobs work

Jobs are stored in MongoDB collection `jobs`. The API process claims due jobs, runs the registered handler, and marks the job `succeeded`, or requeues it with backoff, or marks it `dead` after `maxAttempts`.

The worker starts inside the API process. There is no separate worker package script.

```bash
pnpm --filter @vsp/api dev
```

Production start, after `pnpm --filter @vsp/api build`:

```bash
pnpm --filter @vsp/api start
```

On boot the API logs `work queue worker started` and `scheduler started`. The scheduler enqueues daily company jobs immediately, then once an hour. Duplicate enqueues for the same company and day are ignored.

Email is log-only. A succeeded `email.send` job means the worker handled the message. It does not mean a mailbox received it.

## Available job types

| Job type | Trigger | Purpose | Expected behavior |
|---|---|---|---|
| `email.send` | Invitation or password reset | Deliver invitation or reset mail | Succeeds after the log-only sender runs; retries on failure |
| `dispatch.offer_timeout` | Driver offer created | Expire an unaccepted offer | Assignment expires and the service returns to `pending_assignment` |
| `tracking.purge` | Hourly scheduler, once per company per day | Delete location points older than `locationRetentionDays` (default 30) | Old points removed; recent points kept |
| `ledger.integrity` | Hourly scheduler, once per company per day | Check trial balance, journal balance, and open-item reservations | Job succeeds and stores a non-secret result `{ ok, checks }` |
| `expenses.recur` | Hourly scheduler, once per company per day | Create this month's due recurring expenses | Each due definition creates one submitted expense; a second run does not duplicate it |

## How to generate jobs

- Invitation: Company Admin invites a user. An `email.send` job is created.
- Email change: request a new address from the user edit dialog. Jobs are queued for the new address and the current address.
- Password reset: use **Forgot password?** on the login page. An `email.send` job is created. The Super Admin jobs list does not include the reset token or the email body.
- Dispatch expiry: assign a checked-in driver and do not accept. The timeout job is queued with `runAt` five minutes later by default.
- Recurring expenses, location cleanup, and ledger integrity: start the API and wait for the scheduler, or leave the API running across the hour tick.

## How to inspect job statuses

Sign in as the platform administrator and open **Background jobs**. The default filter is **all**. The table shows type, status, company, created time, last attempt, retry count, and error. Payloads are not returned.

Company owners, managers, and drivers cannot open `/api/v1/platform/jobs`.

## How to test failures

Use a job type that has no handler, in the local database only. Do not point the mail job at a real provider to force a failure.

1. Insert a queued job with type `test.missing_handler` and `maxAttempts: 2`.
2. The worker marks the first failure and requeues with backoff.
3. After the second failure the job is `dead`.
4. The Background jobs page shows the error.
5. **Requeue** puts a dead job back to `queued` and resets the attempt count.
6. Requeueing does not create a second business record. Recurring expenses stay unique per definition and month.

## How to requeue jobs

Filter **Background jobs** to `dead`, open the row, and click **Requeue**. Only `failed` or `dead` jobs can be requeued.

## How to verify successful execution

- Invitation or reset: job status `succeeded`, API log line `email.send`.
- Dispatch: service status `pending_assignment` after the timeout job runs.
- Recurring expense: one submitted expense whose description starts with `recurring:`.
- Ledger integrity: open the succeeded job and read the integrity result.
- Location cleanup: points older than the retention window are gone; newer points remain.
