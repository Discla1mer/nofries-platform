# Trust page transaction contract

This service has no route, storage adapter or activation. Its tests use fictional records.
The Settings draft in #1661 remains private. A separate host must obtain a new server
preview before it can offer publication. Existing NCSC share links cannot publish a draft.

## Review and disclosure

1. A current organisation admin selects completed checks, an optional approved policy
   and an expiry within 30 days. Show the returned page exactly as reviewed and the
   separate policy in full as plain text. Anyone holding a published link could see
   the page. Only an approved, signed-in requester could read the policy.
2. Explicit confirmation within ten minutes rechecks the selection, saved name,
   scores, document version, scope and session. Return the link token once on commit.
3. A signed-in visitor requests the policy separately. An admin reviews the named
   requester, exact document and expiry before confirming. Revoke a request to stop
   access for that person. Withdraw the page to stop all reads, including documents.
   Neither operation can retrieve copies a reader already made.

## Required host guarantees

- Supply a branded context and a locked, current company transaction. Bind
  `authorityDigest` to the session, selected organisation, generation and authority
  revisions. Check current feature, resource access and entitlements at entry and
  disclosure. Preserve admin withdrawal after source access ends.
- Read completed headlines from authorised records and the approved policy from
  the scoped published version. Keep policy text in a separate immutable record.
  A public page lookup must never select that text. Authenticate the visitor
  independently and supply a verified, unambiguous requester label for review.
- Lock the exact page and request through commit. Scope all writes by tenant,
  organisation and record IDs. Enforce unique immutable page IDs and digests,
  one-way approvals and withdrawals, and account wipe. Return true only for one
  successful write. Roll back on any error, including missing audit or lost access.
- Use the database clock. Record actions without tokens or content. Reject missing
  authority, limit requests, serve no-store and noindex responses, and map null
  reads to the same accessible unavailable response. Never render policy text as HTML.
