# Internal policy versions

0063 adds empty storage and includes the table in staff reset and deletion. Install it before the application that references this table, including the wipe repository. Keep the new wipe repository in place while data exists. No backfill, routes, access grants to users or publication happen during installation.

The application must check current company membership, scope, permissions and generation before binding the subject, tenant, organisation and policy mode in the same transaction. Read mode sees approved history. Select the highest approved version for the current view. Edit and approve modes permit separate transitions with the policy ID, version and revision bound. Approving cannot change the reviewed content. The database stamps the acting subject and time. Role labels are descriptive only. Audit the operation without the text.

To withdraw a populated release, stop policy writes and retain storage and wipe support. Only for an empty table, stop all dependent paths including wipes, restore the previous application and run database/proposals/0063-policy-versions-rollback.sql in a single migration-owner transaction before resuming. The inverse checks the migration checksum and refuses to drop retained versions.
