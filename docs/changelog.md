# Product changelog — editorial source

Part of #547. This is the editorial source for `changelog.html`, generated with
`node scripts/generate-changelog.js` and checked by strict parity tests.
It records customer-relevant information, not an exhaustive engineering log.
Published entries carry a plain month-range `period` label (a paragraph, not a
heading). Planned entries carry no dates.
The separate News site remains retired; this page does not revive it.

## Review evidence (not rendered)

Integration main and independently verified live are both
`62a970280592b55fba08a8ffe8f041a034d61e21`, per the
[`62a9702` release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7077287283).
The [activation receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7084596099)
records the paid-frameworks and deferred-details flags set on production at
`62a9702`. That receipt is the evidence for the three new published entries
below. A merged change behind a disabled flag is not available; these entries
rely on the activation, not on the merges alone.
The [942ea19 receipt](https://github.com/Discla1mer/nofries-platform/issues/500#issuecomment-7074327704)
confirms both fictional examples were published. #501 was the squash release of
the reviewed follow-on chain, including #529.
No flag, permission, account or operational details belong in customer copy.
No releases in earlier periods are inferred.

The earlier "Information about planned assessments" entry is removed: the paid
entry now describes the capability, its price and access. Both planned entries
are now published, so the planned section is empty and not rendered. #424
(returning to an unfinished sign-up) is still open and stays on the roadmap only.

| Editorial entry | Source PRs | Release evidence and interpretation |
| --- | --- | --- |
| Draft insurer and supplier answers | #855 | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7341027507). |
| Share a read-only result summary | #837 | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7290859971). |
| Correct submitted answers | #827 | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7265865105). |
| Sign out of other sessions | #829 | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7267320706). |
| More active clients for consultants | #826 | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7265408523). |
| Check how quickly you patch | #825 | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7263736465). |
| Guidance for law firms and accountants | #805 | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7252254956). |
| Fictional readiness examples | #501, #529 | `942ea19`: the two standalone examples are published, fictional and noindex; keep them unlisted. |
| Clearer managed-security responsibilities | #543 | `9977199`: published service-scope clarification; existing terms remain. |
| NIST CSF 2.0 and ISO 27001 readiness self-assessments | #501, #518, #528, #530, #538, #546 | Activated on `62a9702`. Price and terms match the #538 dashboard terms exactly. |
| Paid assessment status for advisers | #527, #555 | Released in `12592b4`; activated on `62a9702`. Status only. |
| Simpler sign-up | #531, #539 | Activated on `62a9702`. Business details are asked for after the first result. |

## Customer content

```json
{
  "title": "What’s changed.",
  "lead": "Published product information and changes. Planned work is on the roadmap.",
  "period": "Oct–Dec 2026",
  "notice": "Planned work has no promised delivery date or subscription inclusion.",
  "published": [
    {"id": "privacy-requests", "title": "Ask for a copy or deletion of your information", "text": "In Settings, open Data and privacy to ask for a copy of your information or to have it deleted. We record the request and reply within 20 working days. Nothing is exported or deleted automatically.", "prs": [909, 910], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7370664567", "date": "3 Dec 2026"},
    {"id": "recent-activity", "title": "See your own recent activity", "text": "Settings shows your own changes in this organisation over the last 90 days, such as assessments you started or submitted and changes to your plan, settings and contact details.", "prs": [911], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7371380732", "date": "3 Dec 2026"},
    {"id": "assigned-consultant", "title": "A No Fries consultant for your company", "text": "No Fries can assign a consultant to work with your company. Their name shows in Settings, and an administrator there can remove them.", "prs": [868, 912], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7372241359", "date": "3 Dec 2026"},
    {"id": "answer-packs", "title": "Draft insurer and supplier answers", "text": "On Results, review draft answers based on your assessment. Follow the gaps before you copy or export the answers to a questionnaire.", "prs": [855], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7341027507", "date": "2 Dec 2026"},
    {"id": "share-results", "title": "Share a read-only result summary", "text": "Choose an expiry date for a link to your result summary. Anyone with the link can read that summary, not your dashboard. You can revoke the link in Settings.", "prs": [837], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7290859971", "date": "1 Dec 2026"},
    {"id": "update-answers", "title": "Correct submitted answers", "text": "Choose Correct answers to start a new assessment with the same scope and answers filled in. The original stays read-only.", "prs": [827], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7265865105", "date": "30 Nov 2026"},
    {"id": "other-sessions", "title": "Sign out of other sessions", "text": "In Settings, open Security to review recent sign-ins or sign out your other sessions. This browser stays signed in.", "prs": [829], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7267320706", "date": "30 Nov 2026"},
    {"id": "consultant-client-limit", "title": "More active clients for consultants", "text": "The three-active-client limit is gone. Each consultant account can hold up to 25 client records, including drafts and discarded drafts.", "prs": [826], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7265408523", "date": "30 Nov 2026"},
    {"id": "patching-guidance", "title": "Check how quickly you patch", "text": "The patching question now uses NCSC New Zealand timeframes. In the updated check, answers marked Not applicable are left out of the score.", "prs": [825], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7263736465", "date": "30 Nov 2026"},
    {"id": "sector-guides", "title": "Guidance for law firms and accountants", "text": "The public site now has separate guides for law firms and accounting practices, each with examples relevant to that sector.", "prs": [805], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7252254956", "date": "29 Nov 2026"},
    {"id": "fictional-readiness-examples", "title": "Fictional readiness examples", "text": "Two fictional examples illustrate possible NIST CSF 2.0 and ISO 27001 readiness results using made-up information. These examples do not provide access to the paid assessments.", "prs": [501, 529], "release": "942ea196c1bbfe8151ea0ad7971eff60cfee45ba", "date": "22 Nov 2026"},
    {"id": "service-responsibilities", "title": "Clearer managed-security responsibilities", "text": "The pricing page now explains that, for each improvement, the agreed scope says whether No Fries or you make the change, and that hands-on changes by No Fries must be agreed separately. The clarification preserves the agreed service scope and existing terms.", "prs": [543], "release": "99771994a1d94e6e777ae8673a6da90a8aec799e", "link": {"href": "/pricing.html", "label": "See pricing"}, "date": "22 Nov 2026"},
    {"id": "paid-assessments", "title": "NIST CSF 2.0 and ISO 27001 readiness self-assessments", "text": "Paid NIST CSF 2.0 and ISO 27001 readiness self-assessments are now available. The ISO 27001 readiness self-assessment is not certification. For accredited certification, use an accredited certification body.", "prs": [501, 518, 528, 530, 538, 546], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7084596099", "link": {"href": "/pricing.html#pricing-checks", "label": "See pricing and how to get access"}, "date": "22 Nov 2026"},
    {"id": "adviser-paid-status", "title": "Paid assessment status for advisers", "text": "Advisers can see paid assessment status for the client organisations they are authorised to manage. They see status only, not answers or results.", "prs": [527, 555], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7084596099", "date": "22 Nov 2026"},
    {"id": "simpler-sign-up", "title": "Simpler sign-up", "text": "Setting up your organisation now asks for its name and a confirmation that you are authorised to set it up. We ask for your name, role and business address after your first result, before you share a board or insurer summary or request a service.", "prs": [531, 539], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7084596099", "date": "22 Nov 2026"}
  ],
  "planned": []
}
```
