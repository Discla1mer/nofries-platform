'use strict';

// Scoring v2 (#399), browser slice 2. With NOFRIES_NCSC_PROFILE_V2 unset the
// server sends no further profiles, so Overview, its Actions card and the
// bounded client must behave exactly as on main. These digests were recorded by
// running test/fixtures/overviewParity.js against main at 40f3432 (before the v2
// Overview change). The rendered DOM (text, classes, attributes, hidden state,
// values), the client's validated models, the requests sent and the Actions
// summary are compared for six accepted-profile datasets, including a trend
// comparison, a draft, an empty organisation and an Actions card.
//
// To refresh after an intended v1 change, run renderV1Parity on a checkout of
// main and on this tree, and update the digests only when the change is meant.
const { renderV1Parity } = require('./fixtures/overviewParity');

// #480 changes only visible Not applicable wording. The four affected DOM digests
// were checked against d2e2503. Stream I updates the same four DOM digests for
// the central Pricing link in Results. Compared against 711cea6: removing just
// the offer subtree gives identical DOM for all six datasets. Model, action and
// request digests are unchanged and still come from 40f3432.
// #607 updates five Overview DOM digests against c22aa1c for the intended copy and chips.
// Client models, Actions, requests and the empty Overview match main in all six cases.
// #604 updates the four result-bearing DOM digests for the gauge and
// answer-mix charts: with just the chart nodes removed, all six DOM digests
// match the previous baseline. Other digests are unchanged.
// #603 (function rings and Overview illustrations) updates the DOM digests only:
// the ring is added beside each existing bar and the first-use panel gains a
// decorative image. Model, request and action digests are unchanged.
// #639 updates the four result-bearing DOM digests for one sentence on the Answers
// confirmed card ("still to confirm" no longer appends "including 0 answers marked
// not applicable, to confirm"). It is the only source change; other digests are unchanged.
// #643 updates three DOM digests: "Suggested follow-ups" now list accepted-profile
// gaps in the top-gaps order (tier, then No before Partial) with a matching caption.
// "Two gaps only" has no reordering, so its digest is unchanged, as are all models,
// requests and actions.
// RANGI-13 (#644) updates the four result-bearing DOM digests: each top-gap
// "What to do next" now shows the first specific check instead of restating the
// question. Models, requests and actions are unchanged.
// M1-13 board summary: the four result-bearing DOM digests change because the
// copyable board summary now opens with "What needs attention first" (the
// on-screen top gaps). Models, requests and actions are unchanged.
// M6-01 (#731) updates only the compared dataset's DOM digest: Compare now shows
// one comparability message (no separate "same questions and weights" footnote)
// and lists the answers that changed. Models, requests and actions are unchanged.
// LENA-R17-03 (#733) updates the compared dataset's DOM and requests digests: the
// board summary now reads the previous submission once and says it supersedes it,
// with the changed answers. Models and actions are unchanged; the other datasets
// have one submission and are unchanged.
// #719 updates the three single-result DOM digests: "Change over time" gains one
// sentence on what a second assessment is for, and the Actions card's empty line
// names saved plan actions when gaps are listed above it. The compared, draft-only
// and empty datasets are unchanged, as are all models, requests and actions.
// #657 (owner decision, 28 Nov 2026) updates the four DOM digests that show the
// "Next step" offer: it now states the 90-day price and its two links are no
// longer wrapped in the details gate. Models, requests and actions are unchanged.
// The No Fries steer (owner direction, 28 Nov 2026) then adds one "No Fries can
// help you fix any of these." line above the gap list in the same four digests.
// #724 updates the empty-organisation DOM digest only: the third first-use step
// says "your top gaps" (it said "top three", which #727 retired). The other
// datasets, and all models, requests and actions, are unchanged.
// #655 adds the board report preview to the four result-bearing DOM fixtures.
// Model, network and Actions digests (and the two non-result DOMs) are unchanged.
// #726 updates four result-bearing DOM digests. Excluding the ranked-gap section
// matches main 6fd4c13 for every dataset, model, action and request.
// #708 updates the empty-organisation DOM digest only: the first-use steps become
// a four-step checklist with "1 of 4 steps done". Other digests are unchanged.
// The design update of 30 Nov (picture and words duplicate) updates the four
// result-bearing DOM digests: the gauge and answer-mix cards drop the sentences
// the charts already show. Models, requests and actions are unchanged.
// #666 changes four result-bearing DOMs: the coverage heading, percentage label
// and donut count now distinguish questions answered from the implementation range.
// Recomputed after merging #718 (#859): the same four result DOMs; draft, empty and every model, request and action digest unchanged.
// #718 moves Get help outside the ranked gaps, keeps the summary with the gaps,
// and demotes secondary controls. Only the four submitted-result DOMs change;
// draft, empty, and all model, request and action digests match b202cbe.
// #700 leads with assigned jobs or the start button. Due group counts include
// all jobs, and their detail lists omit jobs already shown. #655 (prepared by)
// adds the organisation and assessment reference lines to the copyable board summary.
// Pricing simplification (5 Dec 2026) updates the result-bearing DOM digests only:
// the Results offer now names Managed IT (from NZ$39 + GST per user / month) instead
// of the retired 90-day offer, with the Managed IT contact and pricing links.
// Models, requests and actions are unchanged.
// #1069 adds a "Get your board summary" button beside the scope on the four
// result-bearing DOMs. Draft, empty and every model, request and action digest unchanged.
// #1092 links the company top-gaps help line to a Managed IT enquiry, so the
// result-bearing DOM digests change. Models, requests and actions are unchanged.
// Design review (6 Dec 2026, #1108) updates the four result-bearing DOM digests only: the
// answers donut prints its count over a small "of N" (two tspans) so it fits the ring.
// With main's organisationPicture.js every digest matches. Draft, empty, models, requests and actions unchanged.
// #1119 gives the board summary button the primary style and the same "board or
// insurer summary" name as Results, so the four result-bearing DOM digests change. Models, requests and actions are unchanged.
// #1127 names the completion metric Questions submitted in the four
// submitted-result DOMs. Other parity digests retain the main baseline.
// #1163 changes only the note under each Scope ("A snapshot of your IT when these
// answers were saved. Change it at any time from the assessment."), so the five DOM
// digests that show a scope change; with main's organisationPicture.js every digest matches.
// #1182 changes the recommended gap and owner labels in the plan-enabled result.
// The other five DOMs and all action, request and model digests match 7fc3dcc.
// #1339 changes the change-over-time sentence in the three single-result DOMs.
// #1473 redraws the gauge as a crayon arc (outline, gradient, filter, tick) in the three DOMs that
// draw it; with main's gaugeSpec all three digests match. Models, requests and actions are unchanged.
// #1488 adds the wax crayon and hatching pictures as gauge patterns in the same three DOMs; nothing else changes.
// #1551 shows the headline score as a whole number with a verdict badge in the three DOMs that show a saved
// score (the gauge centre, the Reported implementation card and the grid lead). Models, requests and actions are unchanged.
// #1551 item 6 then removes the "This self-reported assessment..." paragraph and turns the printed "Self-reported gaps" line
// into "Self-assessment, not certification." in the four result-bearing DOMs (Joel kept one line on shared outputs, 11 Dec).
// #1529 ends the copied board summary on the paper's next step instead of a blank line.
const EXPECTED_V1 = {
    "mixed single result": {"dom": "57e72e30e29f4109bb57d7eb97e453275bc51982099cfc59016020680dfdb9ae", "models": "1090aaaa9a72e144276c87fbf806f98258434689b118da98fff5587466657317", "requests": "0bc62d8a75163b4c0cbd9eae4bf23d3fb1075fc46f1296b9ca669d132522ccbe", "actions": "a006ff3a784b175c348ddfec4e3c53b0089542274d862d2546d07e4bd9c0e274"},
    "three results and a draft, compared": {"dom": "3429b95742c80785f9159dc57a6800fa85cd03d776f1840a25c9d0df61b99ebd", "models": "4b41f9a9893a8523e0efd203626b5b51a21332e766a8385320879abf5237386b", "requests": "845dc7275fade1a166f73f9517ca9da94f526f1932a61d894e605e4d8d7921ef", "actions": "a006ff3a784b175c348ddfec4e3c53b0089542274d862d2546d07e4bd9c0e274"},
    "draft only": {"dom": "798fb7b186cc77431a0884a8117f858a6e6b9e58000b7bd66c868791f3d25899", "models": "2772bcc0d42c03eee0cc71978e76ca33cba06678d81d480bce411aae65809881", "requests": "0bc62d8a75163b4c0cbd9eae4bf23d3fb1075fc46f1296b9ca669d132522ccbe", "actions": "a006ff3a784b175c348ddfec4e3c53b0089542274d862d2546d07e4bd9c0e274"},
    "empty organisation": {"dom": "90e39954e3ee18d1c4fe64549e5a90c422fd9f898c2477b38af14a14c222ddb4", "models": "3780390742e7759777266b571cc73e3936831d9932af25d137babd5ca79c5934", "requests": "9d958ad5c85eeed7346a66959c79d22e6c4551a3b2f3a623487e26109fa09d0c", "actions": "a006ff3a784b175c348ddfec4e3c53b0089542274d862d2546d07e4bd9c0e274"},
    // #1333 adds the whole-plan explanation beside Plan this in saved NCSC details.
    "mostly unknown, with actions and plan links": {"dom": "3b4247899e487f8f69fd28f31eb6462e6de429f2239a08d2656b50adbe5be36f", "models": "78c602dbc29aad06bbf3e00ca09ea209489ef405838263f7f72d1d8a12b64daf", "requests": "0bc62d8a75163b4c0cbd9eae4bf23d3fb1075fc46f1296b9ca669d132522ccbe", "actions": "a006ff3a784b175c348ddfec4e3c53b0089542274d862d2546d07e4bd9c0e274"},
    "two gaps only": {"dom": "1ca673ec8fbf457d78b0f23b206bab595917b38094f909bb55fd0007382312a0", "models": "19b587b318bcb19a3a828fd9ebac9fc5364dc2a6a982544c2e3fec843c15e3c1", "requests": "0bc62d8a75163b4c0cbd9eae4bf23d3fb1075fc46f1296b9ca669d132522ccbe", "actions": "a006ff3a784b175c348ddfec4e3c53b0089542274d862d2546d07e4bd9c0e274"},
};

test('flag off: v1 Overview, Actions summary, client models and requests match the recorded v1 baseline', async () => {
    expect(await renderV1Parity(require('path').join(__dirname, '..'))).toEqual(EXPECTED_V1);
});
