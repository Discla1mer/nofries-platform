# Health supplier request review

Run `node scripts/preview-health-request.js` and open its loopback URL. Choose a fictional scope and proof topics, then review the questions. No recipient, account or delivery adapter is present. Only fixed scenario and topic choices are put in the preview URL.

The scope examples pin Track 1 contract v1 from #1271 at `f9c58521e33e81a85fecb6d4d3385f721cc3f688`. They contain unmodified results of `evaluateObligation(supplierRule, profile, '2026-12-09')` for the adjacent fictional profiles. The scope filter and edition dates describe the No Fries review prompt. Applicability here means the prompt is relevant, not that a practice has met any requirement.

In the paid host, resolve the selected service in the current authenticated tenant transaction, re-evaluate against its current profile using #1258 and pass that trusted decision to `makeDraft`. A browser-supplied decision is never authority. Require current entitlement and authorisation, scoped audit/export/wipe and retry-safe writes before exposing persistence. Track delivery in #1279.
