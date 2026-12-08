# Obligation working data, migration 0049

Apply 0049 after 0046–0048. It creates three empty tables. Before deploying the wipe-list change, verify the migration checksum and forced row security on all three. Existing framework and plan grants have no changes. The schema alone exposes no HTTP operation.

The catalogue and its versioned citations belong in reviewed application source. Link a published ID and edition to a 0046 requirement with its complete tenant and organisation key. A selected organisation has one scope profile. A SQL NULL means unknown; a known empty list means none. Map data_kinds to dataKinds and au_presence to auPresence for the evaluator. Compare the expected profile revision and increment it in the same update.

Review rows are append-only. The transaction supplies the reviewer and PostgreSQL supplies the review timestamp. Derive proof age from observed_at and a trusted as-of time. Only an authorised document review or a trusted system observation may produce those classifications. Self-reported status alone never upgrades a record. This schema stores neither evidence contents nor names. A later writer must verify the edition, source provenance, scoped entitlement and role, check retry keys and record the action in the same transaction.

Reset and delete clear reviews before links and requirements. The wipe role can read only the tenant key. For an empty rollout, stop writers and restore the earlier wipe code before running the reviewed inverse in one owner transaction. It locks all three tables and refuses to remove any populated table. After customer data exists, retain the schema and wipe support and use a forward fix.
