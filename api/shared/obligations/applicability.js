(function (root, build) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = build();
    else root.NoFriesApplicability = build();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const fields = {
        sector: ['health', 'retail', 'professional-services', 'other'],
        activities: ['supplier-management', 'health-services', 'online-sales'],
        dataKinds: ['operational', 'personal', 'health'],
        hosting: ['nz', 'au', 'other', 'multiple'],
        support: ['nz', 'au', 'other', 'multiple'],
        auPresence: ['yes', 'no'],
        turnover: ['aud-up-to-3m', 'aud-over-3m']
    };
    Object.values(fields).forEach(Object.freeze);
    Object.freeze(fields);
    const multiple = field => field === 'activities' || field === 'dataKinds';
    const record = value => value !== null && typeof value === 'object' &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value));
    function validDate(day) {
        if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
        const date = new Date(day + 'T00:00:00Z');
        return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
    }
    function validCondition(condition) {
        return record(condition) && Object.keys(condition).length === 2 &&
            Object.hasOwn(fields, condition.field) && fields[condition.field].includes(condition.value);
    }
    function validProfile(profile) {
        return record(profile) && Object.entries(profile).every(([field, value]) =>
            Object.hasOwn(fields, field) && (multiple(field)
                ? Array.isArray(value) && value.length <= fields[field].length &&
                    Array.from(value).every(item => fields[field].includes(item)) && new Set(value).size === value.length
                : fields[field].includes(value)));
    }
    // Rules are version-pinned, publisher-controlled content. Profiles are untrusted.
    function evaluateObligation(rule, profile, asOf) {
        if (!validProfile(profile)) throw new TypeError('Invalid applicability profile');
        if (!validDate(asOf) || !validDate(rule.effectiveOn) || !validDate(rule.reviewOn) ||
            !['published', 'draft'].includes(rule.publication) ||
            ![rule.appliesWhen, rule.exceptions].every(list => Array.isArray(list) && list.every(validCondition))) {
            throw new TypeError('Invalid applicability rule or date');
        }
        const evaluate = (conditions, kind) => conditions.map(({ field, value }) => {
            let match = 'unknown';
            if (Object.hasOwn(profile, field)) {
                const found = multiple(field) ? profile[field].includes(value) : profile[field] === value;
                match = found ? 'yes' : 'no';
            }
            return { kind, field, value, match };
        });
        const scope = evaluate(rule.appliesWhen, 'scope');
        const exceptions = evaluate(rule.exceptions, 'exception');
        const reasons = [...scope, ...exceptions];
        let status = 'applies';
        if (rule.publication === 'draft') status = 'draft';
        else if (rule.effectiveOn > asOf) status = 'future';
        else if (scope.some(r => r.match === 'no') || exceptions.some(r => r.match === 'yes')) status = 'excluded';
        else if (reasons.some(r => r.match === 'unknown')) status = 'unknown';
        return { id: rule.id, version: rule.version, asOf, status, reasons };
    }
    return Object.freeze({ evaluateObligation, fields });
}));
