# Health supplier request review

Run `node scripts/preview-health-request.js` and open its loopback URL. Choose a fictional scope and proof topics, then review the questions. No recipient, account or delivery adapter is present. Only fixed scenario and topic choices are put in the preview URL.

Each preview request calls Track 1’s shared `evaluateObligation(supplierRule, profile, '2026-12-09')` from #1271. Only the service profiles and review date are fictional. The scope filter and edition dates describe the No Fries review prompt. Applicability here means the prompt is relevant, not that a practice has met any requirement.

In the paid host, resolve the selected service in the current authenticated tenant transaction, re-evaluate against its current profile using #1258 and pass that trusted decision to `makeDraft`. A browser-supplied decision is never authority. Require current entitlement and authorisation, scoped audit/export/wipe and retry-safe writes before exposing persistence. Track delivery in #1279.
