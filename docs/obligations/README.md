# Free obligation scope preview

From the checkout root, run `node scripts/preview-obligations.js` and open the printed loopback address. Select “Manages suppliers”, then change “Has an Australian presence” from Unknown to Yes to No. Open “Decision and proof” on the supplier example to see the missing exception answer, the match and then the exclusion. Reload to clear answers. The preview uses 9 December 2026 so future and draft examples remain reproducible. The local server serves five fixed assets and keeps no state. Press Ctrl+C to stop it.

## Consumer contract v1

Use the CommonJS export from `api/shared/obligations/applicability.js`. The browser export is `NoFriesApplicability`. Supply publisher-controlled rules from your catalogue and a single scoped profile. Re-evaluate on a scope or edition change.

```js
const { evaluateObligation } = require('./api/shared/obligations/applicability');
const rule = {
    id: 'example.contract.supplier-review', version: '1', publication: 'published',
    title: 'Review the supplier list', sourceType: 'contract',
    citation: { label: 'Fictional supply agreement, clause 4', url: null },
    effectiveOn: '2026-12-01', reviewOn: '2027-01-01',
    appliesWhen: [{ field: 'activities', value: 'supplier-management' }],
    exceptions: [{ field: 'auPresence', value: 'no' }],
    requiredProof: ['A dated review of the covered suppliers.']
};
const decision = evaluateObligation(rule, { activities: ['supplier-management'] }, '2026-12-09');
// decision.status is 'unknown'. decision.reasons[1].match is 'unknown'.
```

| Field | Contract |
| --- | --- |
| id, version | Stable strings. Pin both on a reference. Publish a new version for a changed rule. |
| sourceType, citation | One of law, code, guidance, framework or contract. Supply a source label and official HTTPS URL for published public sources. A private contract can use a label and null URL. |
| effectiveOn, reviewOn, asOf | Real YYYY-MM-DD dates. Effective and review dates identify the catalogue edition. A review date prompts a content review. |
| publication | published or draft. A draft stays draft at any date. A published future edition becomes eligible on its effective date. |
| appliesWhen, exceptions | Arrays of {field, value}. Every scope condition must match. Any matching exception excludes. An absent attribute is unknown. A known exclusion is decisive. |
| requiredProof | Array of short proof descriptions requested by the app. A match does not establish that proof exists. |
| profile | Use the exported `fields` vocabulary. Activities and dataKinds are lists of all selected values (an explicitly empty list means none). Other fields are scalar selections. Omit an unknown field. Turnover is a band in AUD and does not itself determine a legal duty. |
| decision | {id, version, asOf, status, reasons}. Status is applies, excluded, unknown, future or draft. Reasons contain {kind, field, value, match} where kind is scope or exception and match is yes, no or unknown. |

## Linking to Own Requirements

Use one link per pair of a pinned catalogue edition and a migration 0046 requirement. A requirement may link to several editions or obligations, and several requirements may reference the same edition. Identify the requirement by the full tenant ID, organisation ID and requirement UUID from the authorised server scope. Free preview input never accepts those identifiers. Avoid copying requirement names, owner labels, submitted answers or proof contents into the catalogue. An own-requirement status is independent of applicability and proof quality.

The backup example cites [Own Your Online guidance](https://www.ownyouronline.govt.nz/business/get-protected/guides/backups-for-your-business/). The scope filter and requested proof illustrate how an app can use that guidance. Contract examples and their dates are fictional.
