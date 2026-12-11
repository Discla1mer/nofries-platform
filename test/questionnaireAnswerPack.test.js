'use strict';
const { buildQuestionnaireAnswerPack: pack } = require('../api/shared/reporting/questionnaireAnswerPack');
const { createNcscQuestionnaireMetadata: v1, createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');
const fixture = require('./fixtures/submittedAnswerPackV2.json');
const item = (assessment, id) => pack(assessment).items.find(row => row.id === id);
const make = (meta, choose) => ({ status: 'submitted', profileRef: meta.profileRef,
    responses: meta.questions.map(q => ({ itemId: q.id, optionId: choose(q) })) });
const positives = ['in_place', 'reported_method'];
const v2Meta = v2();
const withValue = (assessment, id, value) => ({ ...assessment,
    responses: assessment.responses.map(row => row.itemId === id ? { ...row, optionId: value } : row) });

test('a submitted fixture yields plain answers and a next step only where needed', () => {
    const before = JSON.stringify(fixture), result = pack(fixture);
    expect(result.supported).toBe(true);
    // v2 asks 22 of the insurer questions; EDR is never asked, so it is left out.
    expect(new Set(result.items.map(r => r.id)).size).toBe(22);
    expect(result.items).toHaveLength(22);
    expect(item(fixture, 'endpoint')).toBeUndefined();
    expect(result.licenceUrl).toBe('https://creativecommons.org/licenses/by/4.0/');
    expect(result.attribution).toMatch(/CC BY 4.0/);
    expect(result.note).toBe('Check each answer against your actual settings before you sign. A wrong answer on a proposal form can reduce what the insurer pays.');
    expect(item(fixture, 'mfa')).toMatchObject({ status: 'in_place', followUp: null });
    expect(item(fixture, 'mfa').answer).toBe('Yes.');
    expect(item(fixture, 'mfa-method').answer).toBe('Main method: a code from an authenticator app.');
    expect(item(fixture, 'email-protection')).toMatchObject({ status: 'partly', answer: 'Only sometimes.' });
    expect(item(fixture, 'restore-timing')).toMatchObject({ status: 'not_in_place', answer: 'No.', followUp: expect.stringContaining('dates') });
    // A broader source question can't confirm a narrower row, so it stays unconfirmed and says why.
    expect(item(fixture, 'isolated-backup')).toMatchObject({ status: 'not_confirmed', answer: 'Partly, on the broader question. Check which part is missing.' });
    for (const id of ['supplier-access', 'supplier-mfa', 'supplier-breach-terms']) {
        expect(item(fixture, id)).toMatchObject({ status: 'check_applicability', answer: 'Not applicable, on the broader question. Check this fits the form.' });
    }
    expect(item(fixture, 'payment')).toMatchObject({ status: 'not_confirmed', answer: 'Not sure.' });
    for (const row of result.items) {
        expect(row.question).toMatch(/\?$/);
        expect(row.sourceQuestionId).toEqual(expect.any(String));
        // Each answer carries the check's own question wording, so the user can see what it rests on.
        expect(row.sourceQuestion).toBe(v2Meta.questions.find(q => q.id === row.sourceQuestionId).prompt);
        // Plain answers: a short lead word and at most one short clause, no caveat sentences.
        expect(row.answer).toMatch(/^(Yes|Partly|Only sometimes|No|None|Not sure|Not applicable|Main method)\b/);
        expect(row.answer.length).toBeLessThanOrEqual(90);
        expect(row.answer).not.toMatch(/did not ask|does not tell us|broader check|—/);
        if (!positives.includes(row.status)) expect(row.followUp).toMatch(/\.$/);
    }
    expect(JSON.stringify(result)).not.toMatch(/\b(certified|compliant|audit)\b|NCSC-approved/i);
    expect(JSON.stringify(fixture)).toBe(before);
});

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
    // Questions this version of the check never asked are left out, not padded with a "did not ask" row.
    const yes = make(meta, () => 'yes');
    for (const id of meta === v2Meta ? ['endpoint'] : ['endpoint', 'patch-deadline']) expect(item(yes, id)).toBeUndefined();
    expect(pack(yes).items.every(row => row.sourceQuestionId && row.status === (row.id === 'mfa-method' ? 'not_confirmed' : 'in_place'))).toBe(true);
});

// #702: the v2 patching question asks for the 2-day and 2-week targets, so it answers the
// deadline row. The form's own deadline may differ, so the follow-up stays even on Yes.
test('v2 answers the patch-deadline row from the patching question; v1 does not', () => {
    const patching = 'NF-NCSC-MCSS-PA-01-Q1';
    const row = value => item(make(v2Meta, q => q.id === patching ? value : 'yes'), 'patch-deadline');
    expect(row('yes')).toMatchObject({ status: 'in_place', sourceQuestionId: patching,
        answer: 'Yes.',
        followUp: 'Compare dated patch records with the deadline on this particular form.' });
    expect(row('partly')).toMatchObject({ status: 'partly', answer: 'Partly.' });
    expect(row('ad_hoc')).toMatchObject({ status: 'partly', answer: 'Only sometimes.' });
    expect(row('no')).toMatchObject({ status: 'not_in_place', answer: 'No.' });
    expect(row('unknown')).toMatchObject({ status: 'not_confirmed', answer: 'Not sure.' });
    expect(item(make(v1(), () => 'yes'), 'patch-deadline')).toBeUndefined();
    expect(item(make(v2Meta, q => q.id === patching ? 'partly' : 'yes'), 'patches').answer).toBe('Partly.');
});

test('previous versions leave out the isolated backup type, restore frequency, mail settings and MFA method', () => {
    const old = make(v1(), () => 'yes'), current = make(v2(), () => 'yes');
    for (const id of ['isolated-backup', 'restore-timing', 'email-protection', 'phishing-refresher', 'mfa-method', 'supplier-access', 'supplier-mfa',
        'supplier-breach-terms', 'incident-practice']) {
        expect(item(old, id)).toBeUndefined();
    }
    expect(pack(old).items.map(row => row.id)).toEqual(['mfa', 'backups', 'restore', 'patches', 'admin-logins', 'staff-access',
        'incident-plan', 'training', 'payment', 'alerts', 'inventory', 'passwords']);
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
    expect(item(noMethod, 'mfa-method').answer).toBe('None.');
    expect(item(noMethod, 'mfa')).toMatchObject({ status: 'not_confirmed', answer: 'Not sure. Our sign-in answers disagree.' });
    // A plain No is reported as No, without a caveat about which parts are missing.
    expect(item(make(v2Meta, q => q.id === 'NF-NCSC-MCSS-AI-01-Q1' ? 'no' : 'yes'), 'inventory')).toMatchObject({ status: 'not_in_place', answer: 'No.' });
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

test('#874: partial MFA coverage still names the reported method', () => {
    const partly = withValue(fixture, 'NF-NCSC-MCSS-MF-01-Q1', 'partly');
    const mixed = withValue(partly, 'NF-NCSC-MCSS-MF-01-Q2', 'mfa_mixed');
    expect(item(mixed, 'mfa-method')).toMatchObject({ status: 'partly',
        answer: 'Partly. Main method: a mix, where an important account still uses text or email codes.',
        followUp: expect.stringMatching(/\.$/) });
    expect(positives).not.toContain(item(mixed, 'mfa-method').status);
    const unknownMethod = withValue(partly, 'NF-NCSC-MCSS-MF-01-Q2', 'unknown');
    expect(item(unknownMethod, 'mfa-method')).toMatchObject({ status: 'not_confirmed', answer: 'Not sure.' });
    const unknownCoverage = withValue(mixed, 'NF-NCSC-MCSS-MF-01-Q1', 'unknown');
    expect(item(unknownCoverage, 'mfa-method').status).toBe('not_confirmed');
});

// F1: a row claims only what its source question asked, in the wording of that version of the check.
test.each([['v1', v1()], ['v2', v2Meta]])('%s rows claim no more than the source question asked', (_, meta) => {
    for (const row of pack(make(meta, () => 'yes')).items) {
        expect(row.sourceQuestion).toBe(meta.questions.find(q => q.id === row.sourceQuestionId).prompt);
        expect(row.question).not.toMatch(/\b(all|every|any|always|24\/7)\b/i);
        expect(row.question).not.toMatch(/—/);
    }
    const yes = make(meta, () => 'yes');
    if (meta === v2Meta) {
        expect(item(yes, 'mfa').question).toBe('Is an extra sign-in step (MFA) required for email, remote access, admin accounts and finance tools?');
        expect(item(yes, 'training').question).toMatch(/phishing and scams/);
    } else {
        expect(item(yes, 'mfa').question).toMatch(/^Is an extra sign-in step \(MFA\) enforced on critical/);
        expect(item(yes, 'training').question).not.toMatch(/phishing/);
    }
});

// F1: a Partly answer to a broader question does not say this narrower part is partly in place.
test('a Partly answer stays unconfirmed on rows that cover only one part of the source question', () => {
    const v2Partly = id => make(v2Meta, q => q.id === id ? 'partly' : 'yes');
    expect(item(v2Partly('NF-NCSC-MCSS-MF-01-Q1'), 'mfa')).toMatchObject({ status: 'partly', answer: 'Partly.' });
    for (const id of ['admin-logins', 'staff-access']) {
        expect(item(v2Partly('NF-NCSC-MCSS-LP-01-Q1'), id)).toMatchObject({ status: 'not_confirmed', answer: 'Partly, on the broader question. Check which part is missing.', followUp: expect.any(String) });
        expect(item(make(v2Meta, q => q.id === 'NF-NCSC-MCSS-LP-01-Q1' ? 'ad_hoc' : 'yes'), id).answer).toBe('Only sometimes, on the broader question. Check this part.');
    }
    expect(item(v2Partly('NF-NCSC-MCSS-RP-01-Q1'), 'incident-practice').answer).toBe('Partly, on the broader question. Check which part is missing.');
    expect(item(v2Partly('NF-NCSC-MCSS-SA-01-Q1'), 'phishing-refresher').answer).toBe('Partly.');
    expect(item(v2Partly('NF-NCSC-CC-SV-01-Q1'), 'payment').answer).toBe('Partly, on the broader question. Check which part is missing.');
    // v1 asked a broader backup question, so the backup row is one part of it there.
    expect(item(make(v1(), q => q.id === 'NF-NCSC-MCSS-DR-01-Q1' ? 'partial' : 'yes'), 'backups').answer).toBe('Partly, on the broader question. Check which part is missing.');
});

// F19: the v2 supplier question asks three things, so each gets its own row; nothing else is added.
test('the supplier question splits into access, extra sign-in and breach-notice rows', () => {
    const supplier = value => make(v2Meta, q => q.id === 'NF-NCSC-CC-SU-01-Q1' ? value : 'yes');
    const ids = ['supplier-access', 'supplier-mfa', 'supplier-breach-terms'];
    expect(pack(supplier('yes')).items.filter(row => row.sourceQuestionId === 'NF-NCSC-CC-SU-01-Q1').map(row => row.id)).toEqual(ids);
    for (const [value, status, answer] of [['yes', 'in_place', 'Yes.'], ['no', 'not_confirmed', 'No, on the broader question. Check which part is missing.'],
        ['partly', 'not_confirmed', 'Partly, on the broader question. Check which part is missing.'], ['ad_hoc', 'not_confirmed', 'Only sometimes, on the broader question. Check this part.'], ['unknown', 'not_confirmed', 'Not sure.']]) {
        for (const id of ids) expect(item(supplier(value), id)).toMatchObject({ status, answer });
    }
    expect(item(supplier('yes'), 'supplier-access').question).toBe('For suppliers who can see your data or systems, do you limit what they can access?');
    expect(item(supplier('yes'), 'supplier-mfa').question).toBe('Do supplier logins to your data or systems require an extra sign-in step?');
    expect(item(supplier('yes'), 'supplier-breach-terms').question).toBe('Do suppliers who can see your data or systems have a written agreement to tell you promptly about a breach?');
    for (const id of ids) expect(item(make(v1(), () => 'yes'), id)).toBeUndefined();
});
