# Named auditor storage

0067 follows 0063–0066. Before release, reconcile the exact catalogue and account wipe lists with those migrations, then apply the combined series twice on disposable PostgreSQL. Install 0067 before the updated reset and delete code. No rows are backfilled. There is no login, invitation, new database role or dashboard admission.

An organisation admin records the reviewer’s immutable subject, a finite expiry and a pinned NCSC profile. Each assignment has one current map of control IDs to request statuses. Replacing that map advances its revision. Revocation is permanent. An audit row records the assignment, request ID, revision and database time. It records a read attempt in the transaction and cannot prove delivery or reconstruct old statuses. Both tables are working data cleared on account reset and deletion.

The runtime must authenticate before setting transaction-local scope. Row security checks the tenant, organisation, subject, issuer membership, assignment ID and catalogue. Session generation and framework entitlement still need application checks. All writers must lock the tenant for update before changing a list or revoking it. Readers hold the same tenant for share through the audit insert and final session check. A failed check rolls back and returns no data.

Keep the reader disconnected pending independent review of non-member session binding. A dashboard viewer, operator session and shared URL are each unsuitable. No browser input may select the subject or scope.

For rollback before use, stop consumers and restore the previous wipe code. Run [the inverse](../database/proposals/0067-auditor-assignments-rollback.sql) in one transaction as migration owner. It requires the matching ledger checksum and empty tables. Retain storage and wipe support once records exist.
