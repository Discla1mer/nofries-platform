# Read an approved proof pack

`readHealthProofPack(dependencies, context, { serviceId, documentId })` reviews one pack in the current organisation. Its result contains an ISO expiry instant and the display label and status of each topic the editor selected. The built-in Health catalogue recognises the pinned supplier-proof edition. Missing editions, unknown or excluded scope, an archived service, expiry and revocation all withhold the pack.

The private server host supplies the branded dashboard context, generation-bound tenant database, transaction-bound audit sink and server clock. A publisher can supply a reviewed Health catalogue through the server dependency. The caller supplies only the two UUIDs. The host must fence the generation before commit and use a private, no-store response if it later exposes a signed-in route.

The reader checks the existing paid organisation plan, both active paid frameworks, the single `health_proof_pack` decision and `assessment.read`. A stored false disables this workflow. A plan with both active frameworks qualifies when the key is absent. The reader accepts the new key in stored authority. Persisting changes to it requires rollback readers that also recognise it.

In one transaction the reader locks tenant authority, the active supplier record and the current obligation profile. The 0052 composite foreign key pins the immutable obligation link. The reader verifies tenant, organisation and subject against the database session before binding the service. It evaluates the pinned edition against current scope, records the bounded dashboard read event and rechecks the paid decision and the live pack before returning. Only the safe projection leaves the service.

The native test calls the service under the restricted runtime role in three fictional scopes. With the disposable PostgreSQL fixture available, run:

```sh
npm test -- --runInBand test/postgresMigration.test.js -t '0052 private reader'
```

This increment provides a private service entry point. Manual confirmation, the revoke command and signed-in route wiring remain tracked in [the proof-pack issue](https://github.com/Discla1mer/nofries-platform/issues/1273).
