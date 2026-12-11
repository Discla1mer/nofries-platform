'use strict';

// #899: the login-method question's next step follows the method chosen. Only people
// who use text or email codes are told to move off them.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const view = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');

const METHOD = 'NF-NCSC-MCSS-MF-01-Q2';
const CODES = /text or email codes/;
const optionFor = (question, method) => question.id === METHOD ? method : 'yes';
const result = (metadata, method) => ({ domains: [{ controls: [{ questions: metadata.questions.map(question => ({
    itemId: question.id, weight: 1, answer: question.id === METHOD ? method : 'Yes', responseOptionId: optionFor(question, method) })) }] }] });
const assessment = (metadata, method) => ({ scopePopulation: { description: 'Synthetic scope.' },
    submission: { submittedAt: '2026-12-04T00:00:00.000Z' },
    responses: metadata.questions.map(question => ({ itemId: question.id, optionId: optionFor(question, method) })) });

const EXPECTED = {
    mfa_text_code: /^Move those accounts off text or email codes/,
    mfa_mixed: /^Move those accounts off text or email codes/,
    mfa_push: /^Replace tap-only approvals with number matching, a passkey or a security key\./,
    mfa_authenticator: /^Where the service allows it, move those accounts to a passkey or security key/,
    mfa_number_matching: /^Where the service allows it, move those accounts to a passkey or security key/,
    mfa_none: /^Turn on an extra login step for those accounts/
};

test.each(Object.entries(EXPECTED))('%s: the Results card and copy summary give that method\'s own next step', (method, expected) => {
    const metadata = v2();
    const gap = view.topGaps(result(metadata, method), metadata).find(item => item.itemId === METHOD);
    expect(gap.firstCheck).toMatch(expected);
    expect(gap.next).toMatch(expected);
    const summary = view.providerSummary(assessment(metadata, method), metadata, [gap]);
    const line = summary.text.split('\n').find(text => text.startsWith('Multi-factor Authentication — '));
    expect(line).toMatch(new RegExp(expected.source.replace('^', '')));
    if (['mfa_push', 'mfa_authenticator', 'mfa_number_matching'].includes(method)) {
        expect(gap.firstCheck).not.toMatch(CODES);
        expect(line).not.toMatch(CODES);
    }
});

test('a passkey or security key is not a gap and gets no method advice', () => {
    const metadata = v2();
    expect(view.topGaps(result(metadata, 'mfa_key'), metadata).find(item => item.itemId === METHOD)).toBeUndefined();
});

test('the Plan does not override the recorded login-method step with the profile sentence on v2', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'js/dashboard-loader.js'), 'utf8');
    const start = source.indexOf('        const planFollowUps = function');
    const end = source.indexOf('        };', start) + '        };'.length;
    // planFollowUps reads the #900 patching targets declared just above it, so evaluate both.
    const targets = source.match(/^\s*const PLAN_PATCHING_TARGETS = .*;$/m);
    expect(targets).not.toBeNull();
    const planFollowUps = vm.runInNewContext(targets[0] + '\n' + source.slice(start, end) + '\nplanFollowUps;', {});
    const plan = planFollowUps(v2());
    expect(plan).not.toHaveProperty(METHOD);
    expect(Object.keys(plan).length).toBe(v2().questions.length - 1);
});

// #1520: with several heavier gaps, text or email codes still appear in "Start with these checks".
describe('a weak MFA method stays in the visible list', () => {
    const MFA_COVERAGE = 'NF-NCSC-MCSS-MF-01-Q1';
    const many = (metadata, method, coverage = 'yes', other = 'no') => ({ domains: [{ controls: [{ questions: metadata.questions.map(question => {
        const option = question.id === METHOD ? method : question.id === MFA_COVERAGE ? coverage : other;
        return { itemId: question.id, weight: question.id === METHOD ? 2 : 3, answer: option, responseOptionId: option };
    }) }] }] });
    test.each(['mfa_text_code', 'mfa_mixed', 'mfa_none'])('%s takes the last of the five places', method => {
        const metadata = v2();
        const gaps = view.topGaps(many(metadata, method), metadata);
        expect(gaps).toHaveLength(5);
        expect(gaps[4].itemId).toBe(METHOD);
        expect(gaps[4].firstCheck).toMatch(method === 'mfa_none' ? /^Turn on an extra login step/ : CODES);
        // #1551: every length reads the same ranking, so a longer list (the board summary,
        // Board Reports, the plan) starts with the same five in the same order.
        const full = view.topGaps(many(metadata, method), metadata, 16);
        expect(full.slice(0, 5).map(gap => gap.itemId)).toEqual(gaps.map(gap => gap.itemId));
        expect(view.topGaps(many(metadata, method), metadata, 5).map(gap => gap.itemId)).toEqual(gaps.map(gap => gap.itemId));
    });
    // #1551: Results leads with three gaps, and the weak method still takes the last place.
    test.each(['mfa_text_code', 'mfa_none'])('%s takes the last of the three Results places', method => {
        const metadata = v2();
        const lead = view.leadGaps(many(metadata, method), metadata);
        expect(lead.map(gap => gap.itemId)).toEqual([...view.topGaps(many(metadata, method), metadata, 2).map(gap => gap.itemId), METHOD]);
        expect(view.leadGaps(many(metadata, 'mfa_authenticator'), metadata).map(gap => gap.itemId))
            .toEqual(view.topGaps(many(metadata, 'mfa_authenticator'), metadata, 3).map(gap => gap.itemId));
    });
    test('a stronger method is not promoted', () => {
        const metadata = v2();
        expect(view.topGaps(many(metadata, 'mfa_authenticator'), metadata).map(gap => gap.itemId)).not.toContain(METHOD);
    });
    test('an MFA coverage gap that already names the method keeps the list as ranked', () => {
        const metadata = v2();
        const gaps = view.topGaps(many(metadata, 'mfa_text_code', 'no', 'partly'), metadata);
        const coverage = gaps.find(gap => gap.itemId === MFA_COVERAGE);
        expect(coverage.methodLabel).toBe('Text or email code only');
        expect(coverage.firstCheck).toMatch(CODES);
        expect(gaps.map(gap => gap.itemId)).toEqual(view.topGaps(many(metadata, 'mfa_text_code', 'no', 'partly'), metadata, 5).map(gap => gap.itemId));
    });
});
