# AI use check and IT review storage (held)

Migration 0047 adds one empty table, `nofries.dashboard_tool_records`, for the free AI use check and AI tool register (#1082) and the IT health and cost review (#1083). It changes no existing rows or grants. No route, role or login-role membership is included, and nothing is switched on. These records are working data: they never feed the NCSC questionnaire, results or scoring.

Rows are scoped by forced RLS to the tenant, organisation and subject set in the transaction; the runtime role can insert and update (never delete, never change the scope columns), and `updated_by` must be the current subject. Records are archived, not deleted. The account wipe role sees only `tenant_id` and can delete; reset and delete clear the table before any organisation row is removed. Payloads are JSON objects of at most 16 KB, validated in code before they are stored.

Before rollout: review the SQL and the native wipe test, install it through the private release plan (next install after 0046), apply and verify the table, constraints, forced RLS, grants and checksum **before** deploying code that lists the table in account wipe.

A later PR adds routes behind default-off `NOFRIES_AI_GOVERNANCE_ENABLED` and `NOFRIES_IT_OPTIMISATION_ENABLED`. It must authorise the selected organisation with the existing server authority before setting the transaction scope, use parameters only, cap request size and row count, keep payloads out of logs and cover the privacy export before either flag is enabled.

Rollback with no customer rows: keep writers off, deploy code that does not list the table for wipe, verify it is empty, then remove the table and its ledger entry in a reviewed transaction. If customer rows exist, keep the table and use a forward fix.

## Readiness answer storage (#1235)

The release owner installs 0048 after 0047 and verifies its checksum and validated module check before enabling any writer for Essential Eight ML1, NZ Privacy or AU Privacy. Health needs no storage. The existing kind checks admit only answers for these three modules. Existing records, the one-answer index, RLS, grants and account wipe continue to use 0047.

The constraint replacement takes an access-exclusive table lock and scans existing rows. The lock wait is capped at two seconds and the statement at 15 seconds. On timeout the migration transaction rolls back. Retry in a quieter window.

For a reviewed rollback, stop the three writers and run the [0048 inverse](../database/proposals/0048-readiness-tool-records-rollback.sql) in one transaction. It restores the validated 0047 check and removes only the 0048 ledger entry. Any new-module row, including an archived answer, prevents rollback. Keep 0048 and the rows in place pending a reviewed recovery decision. The ordinary migration runner will reapply 0048 if it remains in the install catalogue.
