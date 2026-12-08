# Staff Datto site links

Migration 0054 lets No Fries staff record which Datto RMM site belongs to a managed customer organisation (issue #1286). Rows are append-only revisions; the latest revision for an organisation is its current link, and an `unlinked` revision ends it.

Staff write through the `nofries_provider_binder` capability role, which the migration creates without a login. The release owner grants it SET-only to the staff login with the existing bind-runtime step, the same way as the consultant assigner and framework operator roles. Staff can only insert rows for the organisation bound in their session and must record themselves as the staff subject and a reason code (`managed_it_onboarding`, `correction` or `offboarding`).

The customer runtime can read only the system, revision, status, site id and time for its own organisation, never the staff subject, reason or operation id, and the browser never receives the site id. Reset keeps the link (it is service set-up, not working data); deleting the account removes it.

Rollback: stop staff linking and device-health reads, then run `database/proposals/0054-provider-site-bindings-rollback.sql` in one transaction. It refuses a non-empty table or a changed forward checksum. Drop the role only after removing any login membership.
