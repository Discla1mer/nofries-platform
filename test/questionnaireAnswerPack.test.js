'use strict';
const { buildQuestionnaireAnswerPack: pack } = require('../api/shared/reporting/questionnaireAnswerPack');
const { createNcscQuestionnaireMetadata: v1, createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');
const fixture = require('./fixtures/submittedAnswerPackV2.json');
const item = (assessment, id) => pack(assessment).items.find(row => row.id === id);
const make = (meta, choose) => ({ status: 'submitted', profileRef: meta.profileRef,
    responses: meta.questions.map(q => ({ itemId: q.id, optionId: choose(q) })) });
const positives = ['in_place', 'reported_method'];
const withValue = (assessment, id, value) => ({ ...assessment,
    responses: assessment.responses.map(row => row.itemId === id ? { ...row, optionId: value } : row) });

test('a submitted fixture yields plain answers and a next step only where needed', () => {
    const before = JSON.stringify(fixture), result = pack(fixture);
    expect(result.supported).toBe(true);
    expect(new Set(result.items.map(r => r.id)).size).toBe(21);
    expect(result.items).toHaveLength(21);
    expect(result.licenceUrl).toBe('https://creativecommons.org/licenses/by/4.0/');
    expect(result.attribution).toMatch(/CC BY 4.0/);
    expect(result.note).toContain('self-assessed');
    expect(item(fixture, 'mfa')).toMatchObject({ status: 'in_place', followUp: null });
    expect(item(fixture, 'mfa-method').answer).toContain('a code from an authenticator app');
    expect(item(fixture, 'email-protection')).toMatchObject({ status: 'partly', answer: expect.stringContaining('Only sometimes') });
    expect(item(fixture, 'restore-timing')).toMatchObject({ status: 'not_in_place', followUp: expect.stringContaining('dates') });
    expect(item(fixture, 'isolated-backup').status).toBe('not_confirmed');
    expect(item(fixture, 'supplier-access').status).toBe('check_applicability');
    expect(item(fixture, 'payment').status).toBe('not_confirmed');
    for (const row of result.items) {
        expect(row.question).toMatch(/\?$/);
        expect(row.answer).toEqual(expect.any(String));
        if (!positives.includes(row.status)) expect(row.followUp).toMatch(/\.$/);
    }
    expect(JSON.stringify(result)).not.toMatch(/\b(certified|compliant|audit)\b|NCSC-approved/i);
    expect(JSON.stringify(fixture)).toBe(before);
});

const v2Meta = v2();
test.each([['v1', v1()], ['v2', v2Meta]])('%s rejects every negative, partial, ambiguous or unsupported option as a positive', (_, meta) => {
    // Includes deliberate out-of-profile options, not just normal responses.
    for (const value of ['no', 'mfa_none', 'partly', 'partial', 'ad_hoc', 'unknown', 'not_applicable', 'invented']) {
        const result = pack(make(meta, () => value));
        expect(result.supported).toBe(true);
        expect(result.items.every(r => !positives.includes(r.status) && r.followUp)).toBe(true);
    }
    for (const row of pack(make(meta, () => 'yes')).items) {
        if (row.sourceQuestionId) expect(meta.questions.some(q => q.id === row.sourceQuestionId)).toBe(true);
    }
    const yes = make(meta, () => 'yes');
    for (const id of meta === v2Meta ? ['endpoint'] : ['endpoint', 'patch-deadline']) {
        expect(item(yes, id)).toMatchObject({ status: 'not_covered', sourceQuestionId: null,
            answer: 'This check did not ask for that detail.' });
    }
});

// #702: the v2 patching question asks for the 2-day and 2-week targets, so it answers the
// deadline row. The form's own deadline may differ, so the follow-up stays even on Yes.
test('v2 answers the patch-deadline row from the patching question; v1 does not', () => {
    const patching = 'NF-NCSC-MCSS-PA-01-Q1';
    const row = value => item(make(v2Meta, q => q.id === patching ? value : 'yes'), 'patch-deadline');
    expect(row('yes')).toMatchObject({ status: 'in_place', sourceQuestionId: patching,
        answer: 'We install critical updates within two days on anything internet-facing or already being attacked, and within two weeks on other systems.',
        followUp: 'Compare dated patch records with the deadline on this particular form.' });
    expect(row('partly')).toMatchObject({ status: 'partly', answer: 'Only partly. We need to confirm what is still missing.' });
    expect(row('ad_hoc')).toMatchObject({ status: 'partly', answer: 'Only sometimes. We have not checked this consistently.' });
    expect(row('no')).toMatchObject({ status: 'not_in_place' });
    expect(row('unknown')).toMatchObject({ status: 'not_confirmed' });
    expect(item(make(v1(), () => 'yes'), 'patch-deadline')).toMatchObject({ status: 'not_covered', sourceQuestionId: null });
    // The broader "kept up to date" row now answers a v2 Partly directly too.
    expect(item(make(v2Meta, q => q.id === patching ? 'partly' : 'yes'), 'patches').answer).toBe('Only partly. We need to confirm what is still missing.');
});

test('previous versions cannot claim the isolated backup type, restore frequency, mail settings or a particular MFA method', () => {
    const old = make(v1(), () => 'yes'), current = make(v2(), () => 'yes');
    for (const id of ['isolated-backup', 'restore-timing', 'email-protection', 'phishing-refresher', 'mfa-method', 'supplier-access']) {
        expect(item(old, id).status).toBe('not_covered');
    }
    expect(item(old, 'restore').sourceQuestionId).toBe('NF-NCSC-MCSS-DR-01-Q1');
    expect(item(current, 'restore').sourceQuestionId).toBe('NF-NCSC-MCSS-DR-01-Q2');
    expect(item(current, 'isolated-backup').status).toBe('in_place');
    expect(item(current, 'mfa-method').status).toBe('not_confirmed'); // yes is not a method
});

test('editing an answer changes only related statements; contradictory MFA answers cannot claim coverage', () => {
    const changed = withValue(fixture, 'NF-NCSC-MCSS-DR-01-Q2', 'yes');
    expect(item(changed, 'restore-timing').status).toBe('in_place');
    expect(item(changed, 'backups')).toEqual(item(fixture, 'backups'));
    const noMfa = withValue(fixture, 'NF-NCSC-MCSS-MF-01-Q1', 'no');
    expect(positives).not.toContain(item(noMfa, 'mfa-method').status);
    const noMethod = withValue(fixture, 'NF-NCSC-MCSS-MF-01-Q2', 'mfa_none');
    expect(item(noMethod, 'mfa-method').status).toBe('not_in_place');
    expect(item(noMethod, 'mfa').status).toBe('not_confirmed');
});

test('drafts, unknown or mismatched profile references, and malformed inputs return no suggestions', () => {
    for (const assessment of [null, {}, { ...fixture, status: 'draft' }, { ...fixture, responses: null },
        ...Object.keys(fixture.profileRef).map(key => ({ ...fixture, profileRef: { ...fixture.profileRef, [key]: 'other' } }))]) {
        expect(pack(assessment)).toEqual({ supported: false, items: [] });
    }
});

test('duplicates, missing options and extra notes are not evidence; ordering cannot select a conflicting answer', () => {
    const noRows = { ...fixture, responses: [] };
    expect(pack(noRows).items.every(row => !positives.includes(row.status))).toBe(true);
    const conflict = [...fixture.responses, { itemId: 'NF-NCSC-MCSS-MF-01-Q1', optionId: 'no' }];
    for (const rows of [conflict, [...conflict].reverse()]) {
        expect(item({ ...fixture, responses: rows }, 'mfa').status).toBe('not_confirmed');
        expect(item({ ...fixture, responses: rows }, 'mfa-method').status).toBe('not_confirmed');
    }
    const text = 'Invented positive claim from a private note';
    const noisy = { ...fixture, notes: text, responses: fixture.responses.map(r => ({ ...r, rationale: { text } })) };
    expect(pack(noisy)).toEqual(pack(fixture));
});

test('#874: partial MFA coverage still names the reported method, with a coverage caveat', () => {
    const partly = withValue(fixture, 'NF-NCSC-MCSS-MF-01-Q1', 'partly');
    const mixed = withValue(partly, 'NF-NCSC-MCSS-MF-01-Q2', 'mfa_mixed');
    expect(item(mixed, 'mfa-method')).toMatchObject({ status: 'partly',
        answer: expect.stringContaining('a mix of methods, including text or email codes'),
        followUp: expect.stringMatching(/\.$/) });
    expect(item(mixed, 'mfa-method').answer).toContain('confirm which accounts are covered');
    expect(positives).not.toContain(item(mixed, 'mfa-method').status);
    const unknownMethod = withValue(partly, 'NF-NCSC-MCSS-MF-01-Q2', 'unknown');
    expect(item(unknownMethod, 'mfa-method')).toMatchObject({ status: 'not_confirmed', answer: 'We have not confirmed this detail.' });
    const unknownCoverage = withValue(mixed, 'NF-NCSC-MCSS-MF-01-Q1', 'unknown');
    expect(item(unknownCoverage, 'mfa-method').status).toBe('not_confirmed');
});
