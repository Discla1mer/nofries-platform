# Read-only API v1

Issue [#1409](https://github.com/Discla1mer/nofries-platform/issues/1409). Production follow-up to the synthetic sandbox in `examples/evidence-api-v1`.

## Storage (migration 0056)

`nofries.dashboard_api_keys` holds one row per key: key id, tenant, organisation, the SHA-256 digest of a 256-bit token (the token itself is shown once and never stored), a label, the fixed scope `summary.read`, the creator (stamped by the database from `nofries.subject_key`), and created, expiry (at most 366 days), revoked and last-used times.

- Organisation members, inside their selected tenant and organisation, list, create and revoke keys. Revocation is one-way.
- A key holder runs with no tenant and sets only `nofries.api_token_sha256`; it sees exactly one live, unexpired row and may only stamp `last_used_at`.
- A guard trigger fixes every other column after insert.
- Staff reset and delete remove the organisation's keys (account wipe role, `RESET_TABLES`).

The inverse is `database/proposals/0056-api-keys-rollback.sql`; it refuses while any key exists.

## Issuance (signed-in route)

`/api/dashboard/api-keys` (customer sessions, paid frameworks on, current generation header):

- `GET` lists the organisation's 20 most recent keys, live first: id, label, status (`live`, `expired`, `revoked`), created, expiry, revoked and last-used times, and whether you created it. Tokens and digests are never returned.
- `POST {action:'create', label, expiresInDays}` with `expiresInDays` of 30, 90 or 365 creates a key and returns its token once in `token`. At most five live keys.
- `POST {action:'revoke', keyId}` revokes a live key.

Only organisation admins (`organisation.manage`) on the paid plan (both paid profiles current) whose organisation has not switched `api_access` off may use the route; the request guard runs it as `api.key.read` / `api.key.write`, pins the product term and repeats the rule at disclosure. Creating and revoking take the exclusive tenant lock and record an `organisation.manage` audit event.

## Read route

`GET /api/v1/summary` with the header `X-NoFries-Key: nfk_…` (the Static Web App in front of the app replaces `Authorization`, so keys use their own header). No cookies, no CORS.

- The key is found by its digest alone. The request then runs as the key's creator in that organisation, and the creator's current authority is checked on every call: still an admin, the paid plan, `api_access` not switched off. A removed or demoted creator stops their keys.
- `200` returns `{ schemaVersion: 1, organisationId, asOf, latestCheck }`. `latestCheck` is the share-link projection (`buildShareSummary`) of the latest submitted NCSC check, or `null`.
- `401 api_key_invalid` for a missing, malformed, unknown, expired or revoked key; `403 api_key_denied` when the creator may no longer use it; `405` for anything but GET; `429` after 10 failed keys a minute from one client, 60 requests a minute from one client or 30 a minute for one key; `503` otherwise. Errors never include detail.
- `last_used_at` is stamped at most once an hour.
