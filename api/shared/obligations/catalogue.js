'use strict';

const { fields, copy, freeze, instant } = require('../appLifecycle/dashboardRuntimeRecords');
const ruleKeys = ['id','version','title','sourceType','citation','effectiveOn','reviewOn',
    'publication','appliesWhen','exceptions','requiredProof'];
const sources = ['law','code','guidance','framework','contract'];
const empty = Object.freeze([]);
const invalid = () => { throw new TypeError('Invalid obligation catalogue'); };
function text(value, max) {
    return typeof value === 'string' && value.length > 0 && value.length <= max &&
        value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
}
function identifier(value, pattern) { if (typeof value !== 'string' || !pattern.test(value)) invalid(); }
function ruleKey({ id, version }) {
    identifier(id, /^[a-z0-9][a-z0-9.-]{0,95}$/);
    identifier(version, /^[a-z0-9][a-z0-9.-]{0,39}$/);
    if (version === 'latest') invalid();
    return JSON.stringify([id, version]);
}
function controlKey(ref) {
    fields(ref, ['frameworkId','frameworkVersion','controlId']);
    for (const name of ['frameworkId','frameworkVersion','controlId']) {
        identifier(ref[name], /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/);
    }
    if (ref.frameworkVersion.toLowerCase() === 'latest') invalid();
    return JSON.stringify([ref.frameworkId, ref.frameworkVersion, ref.controlId]);
}
function validateEdition(rule, vocabulary) {
    fields(rule, ruleKeys);
    const key = ruleKey(rule);
    if (!sources.includes(rule.sourceType) || !['published','draft'].includes(rule.publication) ||
        !text(rule.title, 200)) invalid();
    for (const day of [rule.effectiveOn, rule.reviewOn]) {
        if (typeof day !== 'string') invalid();
        instant(day + 'T00:00:00.000Z');
    }
    fields(rule.citation, ['label','url']);
    if (!text(rule.citation.label, 300)) invalid();
    if (rule.citation.url !== null || rule.sourceType !== 'contract') {
        if (!text(rule.citation.url, 2000)) invalid();
        const url = new URL(rule.citation.url);
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) invalid();
    }
    for (const list of [rule.appliesWhen, rule.exceptions]) {
        if (!Array.isArray(list)) invalid();
        for (const condition of list) {
            fields(condition, ['field','value']);
            if (!Object.hasOwn(vocabulary, condition.field) || !vocabulary[condition.field].includes(condition.value)) invalid();
        }
    }
    if (!Array.isArray(rule.requiredProof) || !rule.requiredProof.length ||
        !rule.requiredProof.every(proof => text(proof, 500))) invalid();
    return key;
}

// Operator-reviewed publications only. Nothing in the catalogue can fetch a
// citation, store an organisation profile, confer a grant or accept proof.
function createObligationCatalogue(publication, vocabulary) {
    try {
        const data = freeze(copy(publication));
        fields(data, ['editions','controls','mappings']);
        for (const value of Object.values(data)) if (!Array.isArray(value)) invalid();
        const rules = new Map(), controls = new Map(), byRule = new Map(), byControl = new Map();
        for (const rule of data.editions) {
            const key = validateEdition(rule, vocabulary);
            if (rules.has(key)) invalid();
            rules.set(key, rule);
            byRule.set(key, []);
        }
        for (const control of data.controls) {
            const key = controlKey(control);
            if (controls.has(key)) invalid();
            controls.set(key, control);
            byControl.set(key, []);
        }
        const pairs = new Set();
        for (const map of data.mappings) {
            fields(map, ['obligation','control']);
            fields(map.obligation, ['id','version']);
            const rule = ruleKey(map.obligation), control = controlKey(map.control);
            const pair = JSON.stringify([rule,control]);
            if (!rules.has(rule) || !controls.has(control) || pairs.has(pair)) invalid();
            pairs.add(pair);
            byRule.get(rule).push(controls.get(control));
            byControl.get(control).push(map.obligation);
        }
        for (const index of [byRule, byControl]) for (const list of index.values()) Object.freeze(list);
        return Object.freeze({
            edition(ref) { return rules.get(ruleKey(ref)) || null; },
            controlsFor(ref) { return byRule.get(ruleKey(ref)) || empty; },
            obligationsFor(ref) { return byControl.get(controlKey(ref)) || empty; }
        });
    } catch { throw new TypeError('Invalid obligation catalogue'); }
}
module.exports = { createObligationCatalogue };
