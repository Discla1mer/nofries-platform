# Working risk reviews

Migration 0065 follows 0063 and 0064 in release order. It adds an empty table.
Deploy the wipe repository with this migration before enabling any writer.
There is no backfill or change to action status, approvals, obligations or scoring.

The first entry fixes the description, optional parent and source. The composite
keys bind the retained plan revision and any saved obligation link to the same
tenant and organisation. An action lives inside the plan payload. The future
writer must verify action membership against the validated retained revision
before inserting and authorise the scope and links on each request.

Each entry records a manual decision, its reason, reviewer, owner and dates.
The database supplies the recording subject and time. A blank assessment is
stored as null. Append at the next revision, reload on conflict and never
rewrite earlier entries. An operation ID can be used only once per scope.

Both account reset and deletion remove reviews before their linked records.
The wipe role can read only the tenant identifier on this table.

## Reversal

Stop writes first. Keep the schema if any entries exist and retain the wipe
integration. For an unused installation, rehearse the inverse in
`database/proposals/0065-risk-reviews-rollback.sql` in one transaction with
a migration operator able to see all rows. It refuses populated storage,
a mismatched ledger or an incomplete visibility check. Roll back on error.
Revert the wipe integration together with the inverse while traffic is stopped.
