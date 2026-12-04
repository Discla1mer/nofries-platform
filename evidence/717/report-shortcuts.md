# Find a report from Results

These comparisons use the local fictional demo on `d37ead4` and this branch. From Overview, choose **Take the assessment**, create a scope, answer all 16 questions with the negative option, then review and submit. No campaign is selected. The result is 16 gaps to fix. Each screenshot starts at the Results heading, with Suggested follow-ups closed.

| Viewport | Before | After | Distance from Results heading to insurer entry |
|---|---|---|---|
| 375 × 812 | [Before](before-375.png) | [After](after-375.png) | 2,826 px → 116 px |
| 390 × 844 | [Before](before-390.png) | [After](after-390.png) | 2,724 px → 116 px |
| 1280 × 800 | [Before](before-1280.png) | [After](after-1280.png) | 2,313 px → 88 px |

Before, the first direct entry to insurer answers was the pack heading. The old board button focused a different report. After, both buttons sit on the same row below the verdict. Each has a 50 px touch target at normal text size. Keyboard activation focuses the selected report heading. Tab then enters that section's existing controls. The page URL stays on the assessment.

## Details and sharing

The same saved fictional assessment was remounted with the normal board and questionnaire export gates set to require details. Each shortcut led to its visible heading. Tab reached **Add your details**. Copy, print and download controls for the gated packs remained unavailable. With the fixture's exports available, both headings and their controls remained reachable.

The table records vertical distance in CSS pixels from the Results heading. The gate is measured with **Suggested follow-ups** closed. The share control is measured with **Suggested follow-ups** and its nested **Summary to share** open, matching the states in [round 23](https://github.com/Discla1mer/nofries-platform/issues/717#issuecomment-7390121200). The historical round used a signed-in shell. These are measurements from the local fixture.

| Width | Insurer “Add your details”, before → after | Follow-up “Copy summary”, before → after |
|---|---|---|
| 375 | 2,874 → 2,878 | 3,359 → 3,363 |
| 390 | 2,746 → 2,750 | 3,206 → 3,210 |
| 1280 | 2,216 → 2,220 | 2,548 → 2,552 |

At native Chromium 200% page zoom the layout viewports measured 187, 195 and 640 CSS pixels. The two controls wrapped on the narrow viewports, retained separate hit areas and activated by keyboard. The page had no horizontal overflow. Separate 200% text checks kept both controls within the viewport. The campaign suite covers insurance, supplier, board, scam, unknown and absent tags, including the first section and keyboard copy/print behaviour. Consultant tests check report neutrality and absence of the enquiry probe.

The comparison covers fictional data. Live signed-in appearance, physical touch and spoken screen-reader output remain unverified.
