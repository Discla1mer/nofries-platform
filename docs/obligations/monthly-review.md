# Monthly obligation review

The service lists each never-reviewed or due requirement/edition link for the selected organisation. The due date is one calendar month after the last review in UTC (31 January becomes 28 or 29 February). Proof age counts calendar days since the observation. A fresh review of old proof preserves its age. Reviewer attribution is “you” or “colleague”. Link IDs, dates and proof classifications suffice; requirement text and subject keys stay out of the result.

## Server entry

Call `readMonthlyQueue({ database, clock, audit, decide }, context, cursor)` from a generation-bound dashboard transaction with the runtime role and the current tenant, organisation and subject set. The database and audit sink must share that transaction. Use a server clock. Pass the branded tenant request context. The only caller-controlled argument is the optional cursor returned by the previous page.

The service loads locked authority, folds in current paid-plan decisions and checks assessment.read (including assigned-adviser scope). The monthly_obligation_review feature is included on the existing organisation plan with both paid profiles active. An explicit false disables this workflow for that organisation; a true value alone cannot confer access. Recheck generation before committing. No separate rollout flag or billing decision is required.

Supply a synchronous publisher-owned catalogue adapter:

```js
function decide(ref, profile, asOf) {
    const edition = catalogue.edition(ref);
    return edition ? evaluateObligation(edition, profile, asOf) : null;
}
```

Return the v1 decision from #1258. Unknown scope or a missing pinned edition stays visible for human review. Draft, future and excluded links stay outside the current queue. Render each item with the matching published title. If a page has no items but includes a next cursor, continue from that cursor. Cursors order by the composite requirement/edition key, never by reviewer identity.

The service requires 0049 for data reads. The signed-in route below hosts it on Your requirements. The release owner applies storage before a host calls it. Roll back the host binding to withdraw the queue. Account wipe remains owned by 0049.

With both this service and migration 0049 available locally, run `node scripts/tests/obligation-queue-postgres.cjs` with NOFRIES_TEST_DATABASE_URL set to the synthetic nofries_ci database on 127.0.0.1. The check calls the same service as a restricted runtime reader on either side of a leap-day due date and rolls back its fixtures.

## Record a self-report

Call `recordSelfReportedReview(dependencies, context, command)` from a generation-bound mutation with the usual CSRF protection. Send the pinned id, version and requirementId shown in the queue, a new reviewId UUID, expectedReviewId (the current proof.reviewId, or null for an unreviewed link), and observedOn (a YYYY-MM-DD date). The authorising transaction checks assessment.write and the same feature entitlement. It verifies the current catalogue decision still applies, commits only a self-report, and derives attribution from the authenticated context. A stale head returns a conflict. Retry the same reviewId and claim after a lost response. The replay must match the original reviewer, linked requirement and edition, observation date and expected predecessor. A successful retry returns its original reviewId without adding a second review or audit event.

## Prepare a review

readReviewScope returns the selected organisation’s enumerated profile and revision. Pass that revision to saveReviewScope with the complete replacement profile. A missing attribute is unknown; an empty activities or dataKinds list is a known empty selection. Retrying the same saved revision and values returns the existing result. A competing change requires a new read.

linkReviewRequirement takes only a requirementId and pinned catalogue id and version. Supply the reviewed catalogue lookup on the server. It checks that both the exact published edition and the organisation’s existing requirement exist before saving the link. An existing pair is a successful no-op. These operations use the monthly review entitlement and the ordinary assessment permission. Profile changes and newly linked pairs are audited in the mutation transaction.

Use the same generation-bound database and transactional audit adapter as the proof writer. Read the selected organisation’s revision before replacing its profile. `catalogue` is a server-owned instance of createObligationCatalogue.

```js
const { readReviewScope, saveReviewScope, linkReviewRequirement } = require('./api/shared/obligations/reviewSetup');
const { profile, revision } = await readReviewScope(dependencies, context);
await saveReviewScope(dependencies, context, {
    expectedRevision: revision, profile: { ...profile, activities: ['supplier-management'] }
});
await linkReviewRequirement({ ...dependencies, catalogue }, context, {
    requirementId, id: 'example.contract.supplier-review', version: '1'
});
```

## Signed-in route

`/api/dashboard/obligations` (customer sessions, paid frameworks on, current generation header) hosts these services through `api/shared/obligations/reviewHost.js`. The request guard runs them as `obligation.read` or `obligation.write`, pins the product grant and repeats the paid rule before the response is disclosed. Writes take the exclusive tenant lock.

- `GET` returns `{ schemaVersion, scope, queue, editions }`: the saved scope and revision, the first queue page, and the published editions (id, version, title, source type, citation, effective date, required proof). Rules stay on the server.
- `POST { action: 'queue', cursor }` reads the next page.
- `POST { action: 'scope', profile, expectedRevision }`, `{ action: 'link', id, version, requirementId }` and `{ action: 'review', requirementId, id, version, reviewId, expectedReviewId, observedOn }` call `saveReviewScope`, `linkReviewRequirement` and `recordSelfReportedReview`.

The server catalogue is the published NZ privacy review editions and the health supplier evidence edition. Australian editions use their own fact vocabulary and stay with the AU privacy check.


## Common controls

In **Your requirements**, open **Common controls · Access and correction requests**. Choose a requirement and compare the saved answers. Link it to the NZ guide once, if relevant. Record the check in **Due now**. Compare again to see the same dated review beside four separate answers, even before the next due date. An unknown or excluded guide scope withholds proof. Confirm Australian coverage and the circumstances of the request separately.

The GET response adds `commonGuides`. Each entry pins a review by `{id, version}` and lists related controls by `{frameworkId, frameworkVersion, controlId}`. IDs use the existing tool and question keys. Versions identify the No Fries guide used for comparison. The check stores a date for its set of answers and no edition metadata for individual answers. The comparison makes no claim about which wording was originally answered.

`POST { action: 'compare', requirementId, id, version }` reads one scoped link and its latest proof summary. The existing NZ and AU tool reads provide their own answers. Only the separate link and review actions write. No proof contents, scores or check answers are copied.

Run `node scripts/tests/common-controls-browser.cjs /tmp/common-controls` with Playwright and Chromium for synthetic dashboard evidence.
