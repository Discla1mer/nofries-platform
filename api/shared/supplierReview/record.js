(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesSupplierReviewRecord = factory();
}(globalThis, function () {
    'use strict';

    // Working record contract for the paid register. Freshness and scores are derived at read time.
    // The HTTP host supplies scope/identity independently. Payload data cannot grant authority.
    const categories = Object.freeze({ identity: 25, data: 25, sharing: 20, visibility: 15, recovery: 15 });
    const bases = {
        vendor: ['plan_guide', 'service_terms', 'supplier_statement'],
        settings: ['reviewed_settings', 'admin_report'],
        outside: ['reviewed_public_document', 'reviewed_existing_capture']
    };
    const decisions = ['approved', 'approved_with_restrictions', 'needs_review', 'not_approved_for_this_use'];
    const points = { pass: 1, partial: 0.5, fail: 0 };

    function invalid() { throw new Error('supplier_review_record_invalid'); }
    function exact(value, keys) {
        if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
            Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) invalid();
    }
    function label(value) {
        if (typeof value !== 'string' || value.trim().length === 0 || value.length > 80 ||
            /[\u0000-\u001f\u007f]/.test(value)) invalid();
        return value.trim();
    }
    function day(value) {
        if (typeof value !== 'string' || value.startsWith('0000-') || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid();
        const date = new Date(value + 'T00:00:00Z');
        if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) invalid();
        return value;
    }
    function observation(value, layer) {
        if (value?.result === 'unknown') {
            exact(value, ['result']);
            return { result: 'unknown' };
        }
        exact(value, ['result', 'basis', 'reviewedOn', 'reviewDue']);
        if (typeof value.result !== 'string' || !Object.hasOwn(points, value.result) || !bases[layer].includes(value.basis) ||
            day(value.reviewDue) <= day(value.reviewedOn)) invalid();
        return { result: value.result, basis: value.basis, reviewedOn: value.reviewedOn, reviewDue: value.reviewDue };
    }
    function normaliseRecord(input) {
        exact(input, ['vendor', 'product', 'plan', 'instance', 'intendedUse', 'decision', 'layers']);
        exact(input.layers, Object.keys(bases));
        if (!decisions.includes(input.decision)) invalid();
        const layers = {};
        for (const layer of Object.keys(bases)) {
            exact(input.layers[layer], Object.keys(categories));
            layers[layer] = Object.fromEntries(Object.keys(categories)
                .map(category => [category, observation(input.layers[layer][category], layer)]));
        }
        return {
            vendor: label(input.vendor), product: label(input.product), plan: label(input.plan),
            instance: label(input.instance), intendedUse: label(input.intendedUse),
            decision: input.decision, layers
        };
    }
    function summariseRecord(input, asOf) {
        day(asOf);
        const record = normaliseRecord(input);
        const scores = {};
        for (const [layer, observations] of Object.entries(record.layers)) {
            let coverage = 0, earned = 0;
            const evidence = {};
            for (const [category, entry] of Object.entries(observations)) {
                let status = entry.result;
                if (status !== 'unknown') {
                    if (asOf < entry.reviewedOn) status = 'unknown';
                    else if (entry.reviewDue <= asOf) status = 'stale';
                }
                if (Object.hasOwn(points, status)) {
                    coverage += categories[category];
                    earned += categories[category] * points[status];
                }
                evidence[category] = status;
            }
            scores[layer] = { evidence, coverage, score: coverage >= 70 ? Math.round(100 * earned / coverage) : null };
        }
        return { record, scores };
    }
    return { normaliseRecord, summariseRecord, categories, bases, decisions };
}));
