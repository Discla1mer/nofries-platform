# Trust page storage (0070)

The migration creates empty tables. It adds no web access, user grants or invitations.
The private Settings draft and existing NCSC links keep working independently.

## Transaction boundary

- The server checks the selected organisation, current admin authority, source access
  and the exact confirmation from the trust page service. Use transaction-local
  settings only. Keep the feature closed until the adapters and recipient identity
  boundary are independently reviewed.
- In `publish` mode set `nofries.trust_page_id` to the reviewed page ID. Store only
  the token digest, never the token. Derive labels and the self-check notice from
  the service constants on read. Verify the complete content digest before display.
  The page and any approved policy copy must commit together. No policy text is in
  the page table. Keep all text plain and escape it at the rendering boundary.
- In `visit` mode clear tenant and organisation selection, set
  `nofries.trust_token_sha256` from the supplied token and authenticate document
  readers separately. Only the trusted identity boundary sets `nofries.subject_key`.
  Set `nofries.trust_request_id` for one named request. Lock the page then the
  request with `FOR SHARE` through final checks and the audit write.
- An admin reviews a named request in `manage` mode. The exact page and request IDs
  are required for `approve` and `withdraw`. Approval cannot be repeated. Page
  withdrawal ends all recipient reads. Even an approved request expires with the
  page, at most 720 hours after publication. The service must verify identity,
  binding and current access again before returning data.
- Reset and deletion remove requests, documents and pages in one transaction.
  Install the migration before the matching wipe code. Retain these tables and the
  matching wipe support on application rollback. The empty-only inverse requires
  stopped consumers and a single transaction. It refuses populated tables.
