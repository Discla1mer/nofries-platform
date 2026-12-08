# Private health supplier requests and proof packs

Design for [supplier requests](https://github.com/Discla1mer/nofries-platform/issues/1279) and [proof packs](https://github.com/Discla1mer/nofries-platform/issues/1273). An editor previews the exact selected fields for one supplier service and explicitly confirms them. A saved request is available for internal manual review. A pack can be read inside the authorised workspace until expiry or revocation. Preview alone makes no durable record.

## Where the current contracts end

| Candidate | Reuse | Storage limit |
| --- | --- | --- |
| [0037 share links](../../database/migrations/0037_share_links.sql) and [share service](../../api/shared/shareLinks/shareLinksService.js) | Exclusive expiry, immutable snapshot, one-way revocation and scoped wipe | Every row requires a token digest. The signed-out token policy can read a live matching row. The writer builds an NCSC summary with the organisation name. Health requires a private projection of selected status fields. |
| [0049 obligation storage](https://github.com/Discla1mer/nofries-platform/pull/1296) | Foreign key to the exact tenant, organisation, requirement, obligation and edition. Re-evaluate the published edition against the current profile. | A proof review records who reviewed a requirement, its proof kind and dates. It has no service, opted-in field set or revocable snapshot. Approval of a pack is a separate action. |
| [0050 supplier review storage](https://github.com/Discla1mer/nofries-platform/pull/1329) | Use the organisation's existing active supplier-review record ID as the service identity. Its vendor/product/plan/instance fields are immutable. | Its payload describes a procurement decision and three layers of observations. The schema rejects extra keys. Archiving that record must close health reads. |
| Evidence revisions (0007), ISO artefacts (0031), Own Requirements (0046) and tool answers (0047/0048) | Keep their original evidence, report, requirement and answer semantics. | They respectively bind proof-location metadata, a submitted ISO revision, editable requirement text or a module-specific working record. None binds the manual selection, private service scope and terminal revoke together. |

## Proposed migration

Add one private document table with a scoped UUID key `(tenant, organisation, service, document)`. Both composite references above must resolve in the same organisation. Service lookup must verify module and kind are `supplier_review`, the row is active and the caller can access that service. A foreign key to a generic tool record alone does not establish any of those facts.

Store kind, pinned requirement/edition, server-stamped approval time and internal actor key. Give the seven opt-in topics fixed nullable columns. For requests only `requested` is valid. For packs allow `reviewed`, `gap` or `unknown`. Require at least one selected field. The supplier composer currently calls backup `backups` and the pack calls it `backup`. Map the request key explicitly at the adapter. Store neither the prompts nor their answers. The private projection contains only selected statuses and expiry.

Only packs have an expiry (1, 7 or 30 elapsed days after approval) and an optional revocation time. Force row policies on tenant, organisation, authenticated subject and resolved service. Runtime can insert an approved immutable selection and update only the revocation column, once. Reuse existing transaction-bound audit and tenant wipe capabilities. Include document rows before obligation links and tool records in both reset and delete. Include the safe scoped metadata in the authorised organisation export.

## Service contract for the later adapter

1. Use a branded dashboard context and the generation-bound transaction. Lock current authority, service, pinned link and profile before evaluating the decision. Require the current organisation plan and its active paid frameworks as in [the scoped review reader](https://github.com/Discla1mer/nofries-platform/pull/1306). Use one existing-plan feature switch per workflow. Check the appropriate existing read or write permission. A request needs an applicable pinned supplier rule.
2. Keep drafts local to the review. Present only selected topics and their exact statuses. Bind confirmation to the scope, edition, source revision, selected values and chosen duration the editor saw. On drift, return a conflict and require a fresh review. A newly selected field always requires approval. Insert and audit atomically after manual confirmation. An exact replay by the same actor and scoped operation ID returns its original result subject to current access and lifecycle checks. Changed content or actor under that ID conflicts.
3. On each private read, check the current role, entitlement, service state, applicability and scope in the transaction. Select only approved columns and expiry. Require server time at or after approval and strictly before expiry. Recheck authority generation and lifetime before returning. Omit internal keys and unselected fields. Use private, no-store responses. The two operations end at the internal review screen.
4. Serialize revocation with review using the same transaction lock order. Update only a previously live, unrevoked row and audit once. Repeated revocation returns no content. Withdraw the host binding before rollback. Keep the table for normal authorised retention/wipe. An eventual inverse must refuse to drop populated storage.

## Disposable rehearsal

With dependencies installed and the repository's migrated local PostgreSQL fixture available, set `NOFRIES_TEST_DATABASE_URL` to that fixture on `127.0.0.1` in database `nofries_ci`. From the repository root run:

```sh
node scripts/tests/health-workflow-storage.cjs
```

The command builds temporary parent rows and one temporary document table, exercises restricted runtime and wipe roles, and rolls the transaction back. It uses the repository's real assessment and paid-plan evaluators with synthetic memberships and decision rows. It covers empty and invalid selections, pinned-edition integrity, manual request/pack separation, loss of entitlement after approval, same-ID collisions across tenant/organisation/service, missing subject, immutable fields, exact expiry, one-way revocation, rollback and tenant wipe.

This rehearsal models storage and the plan boundary. The numbered migration still needs native tests against real 0049/0050 foreign keys, supplier archival, runtime and wipe role privileges, unauthorised reads, atomic audit, reset/delete/export, inverse and concurrent transitions. A later signed-in service must exercise confirmation drift, idempotency, full projected output, feature switches and generation rechecks through its own entry point before customer access.
