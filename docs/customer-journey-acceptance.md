# Customer journey acceptance

Split from #17 for #15. CI verifies application logic with synthetic providers; the release owner separately authorises the manual check below. This document performs no production operation.

## 1. Application tests (CI)

These run the production application code with synthetic identity, mail and
storage. They prove the logic of each step, not the live configuration.
`test/postReleaseJourneyCoverage.test.js` fails if a listed test is renamed or
removed.

| Step | Covered by |
|---|---|
| Fresh signup | `test/organisationSetup.test.js` — "verified organisation setup is server-owned, durable and grants no application authority"; `test/customerProductionJourney.test.js` — "actual production application serves signup and joins callback, terms, CSRF, receipt and returning status" |
| Correct organisation | `test/customerProductionJourney.test.js` — "display email and tenant login cannot replace the delivered invitation capability"; `test/ncscAssessmentRepository.test.js` — "canonical list uses bounded ASCII keysets and excludes every other tenant and organisation" |
| Assessment | `test/ncscAssessmentRepository.test.js` — "creation, bounded save and submit retain exact public state, supporting records, one quota charge and one audit per mutation" |
| Save | `test/ncscAssessmentRepository.test.js` — "partial patch preserves untouched responses, null deletes one answer and retained older rationale remains immutable"; `test/dashboardCrossFeatureAcceptance.test.js` — "one explicit save overlaps slow refresh, then navigation and fresh read resume the same saved record" |
| Sign out | `test/customerProductionJourney.test.js` — "production activation port composes with customer logout and denies customer or cross-origin administration" |
| Return | `test/customerProductionJourney.test.js` — "verified email repairs first login without an invitation cookie; returning login preserves the same identity" |
| Results | `test/ncscAssessmentSubmission.test.js` — "maps all response, evidence and risk facts with exact sealed revision/time and original provenance"; `test/customerTrialProductionComposition.test.js` — "actual retained page denies foreign bindings, extra authority hints, edits and cross-origin logout" |

## 2. Signed-in production journey (manual, opt-in)

Use the release owner's approved synthetic mailbox, company and retention plan. Record the production origin, release SHA, local time, device and whether live assessment editing is enabled. If the SHA changes mid-run, identify which steps ran on each version. Keep one account and one draft throughout. Do not join separate testers' passes into an end-to-end pass.

| Step | Action and evidence required |
|---|---|
| Fresh signup | Start on the public site with a fresh test mailbox. Complete the verification and business setup offered, accept terms and confirm the expected organisation on Overview. If Microsoft returns to “Restart secure sign-in”, record the first attempt as failed, then report separately whether one restart recovers the same identity and organisation (#652). |
| Save an unfinished assessment | Start the free check. Choose four distinct synthetic answers and a rationale where supported. Wait for save confirmation; privately note the answers and the number saved. Leave **before submission**. |
| Sign out and return | Sign out, check that opening the dashboard requires sign-in, then close the browser. Reopen and sign in normally. Verify the intended organisation before opening the saved check; stop if another organisation's data appears. |
| Resume | Use Continue on Overview. Confirm the original four answers and rationale, not just the counter, and that answering the next question continues the same draft. For a separate password-reset retest, check the Cyber Security picker also offers Continue (#884). |
| Results | Finish the check once. Verify results are for this organisation and assessment; leave and reopen them. If saving or submission is unconfirmed, record that outcome separately from any later successful retry; check that no duplicate assessment appeared. |
| Editable results, if enabled | Change one answer. Leave and return; check the new value, corresponding result and Changes history. With an authorised synthetic fixture that already used its initial allowance, verify editing still succeeds without consuming another run (#979). If disabled or no fixture is available, record this step as unverified. |

**Separate consultant check (#693):** With an approved existing consultant and one client, start adding a second synthetic client. When prompted, sign in again. Verify the add step and typed details return, reconfirm authority, then verify the new client appears once and the original client remains distinct. Do not count this as an ordinary company signup.

Record pass, fail, recovered or unverified for each step. Use only sanitised times, revision and observations: no addresses, customer content, cookies, codes, raw URLs with query strings or screenshots containing account details. A synthetic pass is not evidence of a real customer completing onboarding.

## Clean-up

Retain the synthetic account only under the release owner's test-data retention
plan. A completed journey has customer records and is **not** eligible for an
empty-signup reset. Use the separately approved cleanup procedure; this script
never deletes or resets anything.
