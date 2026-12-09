# Private Health proof-pack confirmation

`prepareHealthProofPack` accepts a supplier service ID, the linked requirement ID, a pinned obligation ID and version, explicitly selected topic keys and a lifetime of 1, 7 or 30 days. It projects only the selected status labels and returns a review receipt. The editor can cancel here. Preparation creates a read audit event and leaves the document table untouched.

After the editor confirms, pass the same selection, the complete receipt and `confirmed: true` to `confirmHealthProofPack`. The command checks the branded actor, tenant, organisation, read and write permissions, existing paid-plan entitlement and active supplier. It rechecks the pinned rule against the current profile. A changed scope, source revision, selected value, duration or session binding invalidates the pending approval. Offer a fresh preview after a conflict.

The confirming transaction inserts the opted-in statuses and writes one success audit event. Exact retries can return the original receipt while the pack remains live and the same actor retains access. The receipt contains a private document selector, expiry and the selected labels. Retried disclosures produce a read audit event. The existing private reader accepts the document selector and rechecks access.

## Host contract

Supply a generation-bound tenant transaction, its transaction-bound audit sink and the server clock. The transaction callback receives the client and a server-derived digest binding the session and selection generation. The host must check its generation fence before commit.

Supply a local `loadEvidence(tx, scope, pin, topics)` implementation that locks the evidence revision until commit. It returns exactly `{ scope, pin, revision, statuses }`, with a SHA-256 revision and one enumerated status per selected topic. Its scope includes tenant, organisation and supplier service. Its pin identifies the linked requirement and exact obligation edition. The command rejects additional fields. The native test supplies this dependency using scoped temporary PostgreSQL records. A reviewed application evidence adapter and an authenticated manual review screen are still required for customer use.

## Signed-in route

`POST /api/dashboard/health/proof-packs` (customer sessions, paid frameworks on, current generation header) hosts the reader and both confirmation steps through `api/shared/healthPack/reviewHost.js`:

- `{ action: 'read', serviceId, documentId }` reads a live pack.
- `{ action: 'prepare', serviceId, requirementId, id, version, days, topics }` returns the preview and review receipt.
- `{ action: 'confirm', …the same selection, confirmed: true, review }` stores the pack.

The request guard runs these as `health.pack.read` / `health.pack.write`, pins the product grant, rechecks the paid plan and `health_proof_pack` switch before disclosure, takes the exclusive tenant lock to confirm, and passes a digest of the session, dashboard binding, organisation and person as the review binding.

Statuses come from `supplierEvidence.js`: each topic maps to a supplier review category (MFA and access review → identity; logging and breach contact → visibility; backup and restore test → recovery; offshore support → data). Vendor evidence and reviewed settings count. A current fail or partial in either is a gap; otherwise a current pass is reviewed; anything else stays unknown.
