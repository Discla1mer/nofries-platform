# Private health workflow storage (0052)

Apply after the scoped obligation links in 0049, supplier records in 0050 and the reserved 0051 migration. Install the schema before deploying the updated account reset/delete order. The child table holds only an editor's confirmed selection for one active supplier-review record. A request uses the pinned supplier proof rule. A pack records fixed topic statuses and an elapsed lifetime of 1, 7 or 30 days.

The runtime must set the authenticated tenant, organisation and subject, plus transaction-local `nofries.health_service_id` and `nofries.health_document_kind`. The future host must derive both from a trusted, generation-bound operation after checking the existing plan, the relevant workflow entitlement, the editor or reader permission, the pinned edition, active service and explicit selection. Store and audit the confirmed action in the same transaction. Read only selected topic labels/statuses and the expiry into the private projection. The database holds the internal IDs and approval actor for scoped operations.

To revoke, additionally bind `nofries.health_revoke_document_id` to the exact pack UUID under the same transaction lock. Execute `UPDATE nofries.dashboard_health_documents SET revoked_at = statement_timestamp()`. The update policy matches all four key components, requires a live pack and consumes the first transition only. Use the affected row count to audit once. Reading from or returning the newly revoked row is denied by its select policy. Requests, expired packs, other targets and subsequent revocations affect zero rows. The service adapter must still cover access loss during operations, confirm/replay conflicts, audit failure and authorised export before enabling the signed-in feature.

Account reset and delete remove document rows before both parents. The wipe role can read only the tenant key. For rollback, stop feature readers and writers, pause account jobs, restore the prior wipe implementation and run the guarded inverse in one migration-owner transaction. It locks the table and refuses any remaining working data, including expired or revoked rows. Resume the account jobs after the inverse commits.

On the disposable loopback PostgreSQL fixture, run the registered native rehearsal:

```sh
npm test -- --runInBand test/postgresMigration.test.js -t '0052 enforces'
```
