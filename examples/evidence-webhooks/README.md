# Evidence webhook sandbox

The workshop and studio fixtures belong to distinct synthetic tenants.

Run `node examples/evidence-webhooks/sandbox.js` to see the synthetic receiver accept each event and acknowledge its repeat as a duplicate. It runs in memory. The only endpoint it accepts is the literal `https://receiver.invalid/nofries/events`. It never resolves the name or opens a connection.

Events are `action.overdue`, `evidence.expired` and `setting.changed`. Each envelope carries the synthetic tenant, organisation, event ID, opaque resource ID and occurrence time. It excludes action text, setting values, messages and evidence contents. The example requires explicit confirmation and the organisation's existing paid plan.

A fresh random signing key belongs to each subscription. The producer signs the ID, timestamp and exact body bytes with HMAC-SHA256. The receiver checks the v1 signature, five-minute freshness window, event time, scope and ID before recording acceptance. Its bounded receipt cache rejects new work when full. Disconnect erases the in-memory key. Opaque receipt IDs continue to suppress repeat events across a reconnect during the freshness window. The receiver prunes expired IDs on its next valid delivery. [Standard Webhooks specification](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)

Before real delivery, review encrypted per-endpoint key storage, tenant-scoped event capture, atomic outbox/receiver receipts, bounded retries, wipe and revocation. The egress transport needs a verified customer destination, HTTPS, an explicit egress allowlist, validated public DNS answers pinned through connection and redirects disabled. A registered URL alone cannot authorize delivery.
