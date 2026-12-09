# Signed webhooks

Paid organisations can ask No Fries to call their own HTTPS endpoint when their dashboard changes, so a reporting tool or service desk can refresh from [API v1](api-v1.md) without polling. Delivery follows the [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) signature scheme that the sandbox in `examples/evidence-webhooks` rehearsed (#1289, #1323).

## Events

An event says what changed, never the content. The body is:

```json
{ "type": "assessment.updated", "timestamp": "2026-12-09T05:00:00.000Z",
  "data": { "organisationId": "…", "module": "cyber_security" } }
```

| Type | Sent after |
|---|---|
| `webhook.test` | the admin presses Send test (also how an endpoint is verified); one unsent test per endpoint at a time, a second is refused with `webhook_test_pending` |
| `assessment.updated` | a saved NCSC, NIST or ISO answer or confirmation |
| `evidence.updated` | an evidence upload or review |
| `actions.updated` | an improvement plan change |
| `registers.updated` | a saved register or tool record |
| `obligations.reviewed` | a saved monthly obligations review |
| `health.updated` | a confirmed Health proof pack or supplier request |

The receiver then calls `GET /api/v1/summary` with its API key to read the current state.

## Storage (migration 0058)

- `dashboard_webhook_endpoints`: up to three live endpoints per organisation. The URL is HTTPS on the default port to a DNS name, with no user, port, IP literal or fragment. The address and creator never change; the owner may change the event list, rotate the secret (`secret_version` + 1) or switch the endpoint off, which is final.
- `dashboard_webhook_events`: the outbox. A dashboard write queues one row per live endpoint of the same organisation that asked for that type, in the write's own transaction. Dashboard events need a verified endpoint (one that answered a signed `webhook.test` with 2xx); a test can go to any live endpoint.
- `nofries_webhook_dispatcher`: a new NOLOGIN capability, granted to the application login SET-only by bind-runtime. It reads endpoints and events across tenants, records attempts, verifies an endpoint once, switches an endpoint off after repeated failures, and prunes finished events after 30 days. It cannot queue events or change an address, owner or event list.
- Reset and delete remove both tables (events first). Inverse: `database/proposals/0058-webhooks-rollback.sql`.

## Signing secrets

No secret is stored in the database. The application derives each endpoint's secret as `whsec_` + base64 HMAC-SHA256 of `endpoint_id:secret_version` under `NOFRIES_WEBHOOK_SIGNING_KEY`, an App Service setting of at least 32 random bytes. The admin sees the secret once, when the endpoint is created or rotated. Without the setting, registration and delivery stay off.

Each delivery carries `webhook-id` (the event id), `webhook-timestamp` (seconds) and `webhook-signature` (`v1,` + base64 HMAC-SHA256 of `id.timestamp.body`). Receivers should reject timestamps more than five minutes old and repeat ids.

## Delivery

The dispatcher runs in the app every minute when `NOFRIES_WEBHOOKS_ENABLED` is `true` and the signing key is set. It starts only after the app login is confirmed to hold the dispatcher role; if the database can't be reached for that check at startup, it tries again after 5, 15, 30 and 60 seconds, then every 5 minutes. For each due event it:

1. resolves the host, refuses any private, loopback, link-local, shared, multicast, documentation or reserved IPv4 or IPv6 answer, and connects only to the checked address (no second lookup);
2. sends one HTTPS POST with a 10 second timeout, no redirects and no cookies, and reads at most 4 KB of the answer;
3. treats 2xx as delivered; anything else is retried after 1, 5, 30 and 120 minutes, then 12 hours, and marked failed after the last attempt.

Twenty consecutive failed attempts switch the endpoint off (`disabled_reason = 'failures'`); the admin can register it again. Logs carry the event id, type, outcome and status code only, never the URL, body or secret.

## Access

Endpoints are managed in Settings by organisation admins on the NZ$9.90 plan, behind the per-organisation switch `webhooks`, through `GET/POST /api/dashboard/webhooks`.
