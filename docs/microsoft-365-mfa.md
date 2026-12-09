# Microsoft 365 connection and MFA counts

Migration 0055 adds storage for the live Microsoft 365 connection (issue #1287).

`dashboard_m365_connections` records which Microsoft Entra directory a company has connected. Rows are append-only revisions: the latest revision is the current connection, and a `disconnected` revision ends it. The company's own signed-in admin writes it, and only after sign-in has proved the directory id. No token is stored: No Fries reads with its own multi-tenant app's client credentials, and the customer's admin can revoke that app in their tenant at any time. Reset keeps the connection, because it is service set-up rather than working data. Deleting the account removes it.

`dashboard_mfa_registration_reads` keeps confirmed whole-directory counts: member accounts, accounts registered for MFA and MFA-capable accounts, with the time they were read. It stores no names, addresses or user ids. Reset clears it.

Both tables use forced row-level security scoped to the session's tenant and organisation. The database sets the actor and time. Only the scoped account wipe can delete.

Rollback: stop connections, MFA reads and account wipes, then run `database/proposals/0055-microsoft-365-mfa-rollback.sql` in one transaction. It refuses non-empty tables or a changed forward checksum.

## The Evidence card

The Microsoft 365 MFA card shows on Evidence for company editors and admins on the paid plan, and only when `NOFRIES_M365_CLIENT_ID`, `NOFRIES_M365_CLIENT_SECRET` and `NOFRIES_PUBLIC_URL` are set. Connect opens Microsoft admin consent. Microsoft returns to `/api/dashboard/evidence/microsoft-365/consent`, which passes the result to `/dashboard/#microsoft-365=…`; the dashboard reads that once, removes it from the address bar and opens Evidence. The card then asks for one sign-in to prove the directory, and connects. Check MFA reads the counts; Save reads them again on the server and saves them only if they still match. Microsoft shares these counts only for directories with Microsoft Entra ID P1 or P2.

## Google Workspace readings (migration 0060)

Migration 0060 (issue #1438) lets the same readings table hold Google Workspace 2-Step Verification counts (`source = 'google_workspace'`) and adds `mfa_enforced`, which only Google readings carry. The Microsoft 365 reader filters on `source = 'microsoft_graph'`, so it never shows a Google reading. Rollback: revert the application, stop MFA readers and account wipes, then run `database/proposals/0060-google-workspace-2sv-reads-rollback.sql` in one transaction. It refuses while any Google reading remains or if the forward checksum has changed.
