# Microsoft 365 connection and MFA counts

Migration 0055 adds storage for the live Microsoft 365 connection (issue #1287).

`dashboard_m365_connections` records which Microsoft Entra directory a company has connected. Rows are append-only revisions: the latest revision is the current connection, and a `disconnected` revision ends it. The company's own signed-in admin writes it, and only after sign-in has proved the directory id. No token is stored: No Fries reads with its own multi-tenant app's client credentials, and the customer's admin can revoke that app in their tenant at any time. Reset keeps the connection, because it is service set-up rather than working data. Deleting the account removes it.

`dashboard_mfa_registration_reads` keeps confirmed whole-directory counts: member accounts, accounts registered for MFA and MFA-capable accounts, with the time they were read. It stores no names, addresses or user ids. Reset clears it.

Both tables use forced row-level security scoped to the session's tenant and organisation. The database sets the actor and time. Only the scoped account wipe can delete.

Rollback: stop connections, MFA reads and account wipes, then run `database/proposals/0055-microsoft-365-mfa-rollback.sql` in one transaction. It refuses non-empty tables or a changed forward checksum.
