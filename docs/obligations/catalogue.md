# Versioned obligation catalogue

Pack owners provide reviewed content as plain data. The service copies and validates the publication before making any edition available. It never fetches a citation. Verify each public source against its issuing body's current publication during editorial review. Record its source type, source label and official HTTPS citation. A contract can have a null URL and a clause label.

```js
const { createObligationCatalogue } = require('./api/shared/obligations/catalogue');
const { fields, evaluateObligation } = require('./api/shared/obligations/applicability');
const ref = { id: 'example.contract.supplier-review', version: '1' };
const control = { frameworkId: 'example', frameworkVersion: '1', controlId: 'SUP-1' };
const catalogue = createObligationCatalogue({
    editions: [reviewedSupplierRule],
    controls: [control],
    mappings: [{ obligation: ref, control }]
}, fields);
const edition = catalogue.edition(ref);
const decision = evaluateObligation(edition, { activities: ['supplier-management'] }, '2026-12-09');
const mappedControls = catalogue.controlsFor(ref);
const relatedObligations = catalogue.obligationsFor(control);
```

Use the full edition object documented in the free preview contract (#1258) for reviewedSupplierRule. Pass the evaluator’s exported field vocabulary as the second argument so pack publication and runtime use the same choices. The IDs above are synthetic. For a framework, take the three control reference fields from the reviewed framework publication. A mapping records a relationship without changing a score.

edition returns the exact immutable edition or null. Both mapping methods return immutable arrays in publication order and return an empty array for an unmapped reference. Multiple controls can point to one obligation, and one control can point to multiple obligations. Changes to a published rule require a new version and an explicit mapping for that version. Retain prior editions while any stored requirement links to them. Never resolve a missing pin to the newest edition.

For the monthly queue, its server-owned decide adapter can call catalogue.edition(ref) and return null for an unavailable edition. Applicability, reviewer attribution and proof stay separate from framework mappings. Tenant-specific links to 0046 requirements belong in 0049 storage.
