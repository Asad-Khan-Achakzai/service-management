# Notifications

VSP notifications use the existing transactional outbox. A business write and `notification.publish` commit together. The relay creates inbox rows, then ordinary push deliveries. Incoming service alerts are a separate `OfferAlert` lifecycle and never use inbox preferences or quiet hours.

## Start-up

The API pauses `notification.publish` until the notification migration has been applied to that database. Other routes keep working. Waiting events are delivered within a minute after the migration finishes.

```
pnpm --filter @vsp/api migrate:notifications
pnpm --filter @vsp/api migrate:notifications --apply
pnpm --filter @vsp/api migrate:notifications --verify
```

Dry-run writes nothing. Apply only after reviewing the dry-run. Do not apply against a production database without an explicit decision. The migration adds indexes, backfills notification categories, sets outbox retention, grants `services.view`, and grants `announcements.manage` to owner roles.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `PUSH_ENABLED` | off | Ordinary Expo push. Leave off until Expo, Firebase and APNs credentials exist. |
| `OFFER_ALERTS_ENABLED` | off | Urgent driver alerts. Requires `PUSH_ENABLED=true`. |
| `EXPO_ACCESS_TOKEN` | unset | Needed only when Expo enhanced push security is on. |

Push submission is not proof that a phone displayed the notification. Health counts Expo acceptance and Apple or Google confirmation separately from opens.

## Live updates

The event stream is an in-process SSE hub. One API process can notify the browsers connected to it. A second instance would not see those sockets. Before running more than one API process, each instance must observe committed notification and outbox rows itself, for example with a MongoDB change stream that feeds the hub, and session close must be broadcast the same way. Dispatchers and the job queue already use database leases.

While the stream is down, web and mobile refresh the unread count. Clients also refetch on reconnect.

## Delivery states

Ordinary push rows move through queued, held, sending, retry_wait, accepted, provider_confirmed, skipped, cancelled, expired, failed and outcome_unknown. Temporary Expo errors retry with backoff until `sendDeadlineAt`. Permanent failures stop. TTL deletion uses `deleteAt` only. Platform operators can list and requeue dead letters at `GET /api/v1/platform/notification-failures` and `POST /api/v1/platform/notification-failures/:kind/:id/requeue`.

## Announcements

Company Admin receives `announcements.manage`. Drafts can be edited. After publishing, title, body, audience and priority cannot change. Fan-out writes 200 users per job and resumes from the saved cursor. Withdraw hides inbox items and cancels unsent pushes. Pushes already on a phone cannot be recalled.

## Driver alerts

Readiness is `ready`, `limited`, `stale` or `unavailable`. A phone that has not been opened recently is not treated as unavailable by itself. Android full-screen intent is optional. iOS Time Sensitive uses interruption level only. There is no Time Sensitive entitlement and no Critical Alerts entitlement. Silent Mode and Focus can still hide sound or banners.

## External credentials still required for real phones

- Expo project id
- Firebase `google-services.json` for Android
- APNs key and Apple Developer membership for iPhone
- Android release signing
- A real Google Maps key. Local config currently falls back to `missing-maps-key`.
- At least one Android 14+ phone and one iPhone for the urgent-alert matrix

Until those exist, automated tests use a fake Expo transport. That does not prove real push delivery.
