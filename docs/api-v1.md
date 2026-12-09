# Read-only API v1

Issue [#1409](https://github.com/Discla1mer/nofries-platform/issues/1409). Production follow-up to the synthetic sandbox in `examples/evidence-api-v1`.

## Storage (migration 0056)

`nofries.dashboard_api_keys` holds one row per key: key id, tenant, organisation, the SHA-256 digest of a 256-bit token (the token itself is shown once and never stored), a label, the fixed scope `summary.read`, the creator (stamped by the database from `nofries.subject_key`), and created, expiry (at most 366 days), revoked and last-used times.

- Organisation members, inside their selected tenant and organisation, list, create and revoke keys. Revocation is one-way.
- A key holder runs with no tenant and sets only `nofries.api_token_sha256`; it sees exactly one live, unexpired row and may only stamp `last_used_at`.
- A guard trigger fixes every other column after insert.
- Staff reset and delete remove the organisation's keys (account wipe role, `RESET_TABLES`).

The inverse is `database/proposals/0056-api-keys-rollback.sql`; it refuses while any key exists.
