'use strict';

const { fromCheck, suggest, basis, stillCurrent } = require('../api/shared/ownRequirements/questionnaireSources');
const { reviewedCsv } = require('../api/shared/ownRequirements/questionnaire');
const { buildFixtures } = require('../scripts/build-ncsc-questionnaire-preview');
const { allResponses } = require('./fixtures/ncscAssessmentFixture');

const { tenants, metadata } = buildFixtures(allResponses('partial'));
const id = tenants[0].model.context.organisationId;
const detail = tenants[0].assessments.at(-1);
const at = '2026-10-01T09:00:00.000Z';
const action = { status: 'completed', actionId: 'private-action', itemId: 'NF-NCSC-MCSS-DR-01-Q1',
    completion: { at, note: 'private-note', lastReviewedAt: at, nextReviewDate: '2026-12-04' },
    evidence: { completionReference: 'private-ticket', completionVerification: 'not_verified' }, history: [{ revision: 1 }] };
const rows = fromCheck(detail, metadata, id, [action], '2026-12-04T11:01:00Z');
const restore = rows.find(item => item.question.includes('sampled restore'));
const [selected] = suggest(restore.question, rows);

test('a draft cannot use another organisation, an unsubmitted check or a mismatched profile', () => {
    expect(() => fromCheck(detail, metadata, 'other', [])).toThrow();
    expect(() => fromCheck(tenants[0].assessments[0], metadata, id, [])).toThrow();
    expect(() => fromCheck(detail, { ...metadata, profileRef: { ...metadata.profileRef, profileVersion: 'other' } }, id, [])).toThrow();
});

test('an exact match keeps its original qualification and review date without inferring a positive from evidence', () => {
    expect(selected).toMatchObject({ exact: true, answer: 'Partly, on the broader question. Check which part is missing.' });
    expect(selected.draft).toBe([selected.answer, ...selected.notes].join('\n'));
    expect(selected.notes).toEqual(['Unverified evidence reference recorded 1 Oct 2026. Last reviewed 1 Oct 2026. Review overdue since 4 Dec 2026.']);
    expect(selected.followUp).toMatch(/last restore record/);
    expect(rows.find(item => item.question.includes('MFA')).notes).toEqual([]);
    expect(JSON.stringify(rows)).not.toMatch(/private-ticket|private-note/);
    const open = fromCheck(detail, metadata, id, [{ ...action, status: 'open' }]);
    expect(open.every(item => !item.notes.length)).toBe(true);
});

test('related questions only offer quoted references, including when scope, polarity or dates differ', () => {
    const known = [{ ...restore, answer: 'Yes.' }];
    for (const question of ['Do you test every restore?', 'Do you never run sampled restore tests from backup?',
        'Does each site test restores every 30 days?']) {
        const [match] = suggest(question, known);
        expect(match.exact).toBe(false);
        expect(match.draft).toContain(restore.question);
        expect(match.draft).not.toBe('Yes.');
        expect(basis(match)).toContain('Related question only');
    }
    expect(suggest('Where is the nearest train station?', rows)).toEqual([]);
    expect(suggest('How often do you test restores?', rows)).toEqual(suggest('How often do you test restores?', rows));
});

test('editing does not discard the original source, limitations, attribution or evidence dates', () => {
    const row = { source: 'Assurance · Row 2', question: restore.question, answer: 'The next test is booked.', selected, reviewed: true };
    const csv = reviewedCsv([row, { source: 'Row 3', question: 'Other?', answer: 'No.', reviewed: true }]);
    for (const text of [selected.source, selected.prompt, selected.answer, selected.followUp, selected.notes[0], 'CC BY 4.0', row.answer]) {
        expect(csv).toContain(text);
    }
    expect(csv).not.toMatch(/private-|synthetic-preview|assessment-submitted|Synthetic population/);
    expect(csv.endsWith('"Row 3","Other?","No.","Reviewed",""')).toBe(true);
    expect(() => reviewedCsv([{ ...row, stale: true }])).toThrow();
});

test('refresh compares the selected assessment, wording, action revision and NZ review day', () => {
    const current = candidates => stillCurrent(selected, restore.question, candidates);
    expect(current(rows)).toBe(true);
    expect(current([])).toBe(false);
    for (const key of ['revision', 'answer', 'followUp', 'prompt', 'scope']) {
        expect(current([{ ...restore, [key]: 'Changed' }])).toBe(false);
    }
    const revised = { ...action, history: [{ revision: 2 }] };
    expect(current(fromCheck(detail, metadata, id, [revised], '2026-12-04T11:01:00Z'))).toBe(false);
    expect(current(fromCheck(detail, metadata, id, [action], '2026-12-04T10:59:00Z'))).toBe(false);
});

test('the published v2 mapping keeps method, applicability and uncertain answers verbatim', () => {
    const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
    const { createNcscQuestionnaireMetadataV2 } = require('../api/shared/ncscQuestionnaireMetadata');
    const assessment = require('./fixtures/submittedAnswerPackV2.json');
    const pack = questionnaire.submittedAnswerPack(assessment, createNcscQuestionnaireMetadataV2());
    const candidates = pack.items.map(item => ({ ...item, notes: [] }));
    expect(candidates).toHaveLength(22);
    for (const item of candidates) {
        const [choice] = suggest(item.question, candidates);
        expect(choice).toMatchObject({ exact: true, draft: item.answer, followUp: item.followUp });
    }
    expect(questionnaire.submittedAnswerPack(assessment, metadata)).toBeNull();
});

const prior = { id: 'restore', version: 3, question: restore.question, answer: 'Earlier private wording\tfor review',
    sourceQuestionId: action.itemId, sourceAssessmentId: 'previous', sourceRevisionSha256: 'a'.repeat(64),
    submittedAt: '2026-08-01T00:00:00.000Z', reviewedAt: '2026-08-02T00:00:00.000Z',
    status: 'not_confirmed', originalAnswer: 'Not yet confirmed.', followUp: 'Confirm the date.',
    wordingVersion: 1, wordingSubmittedAt: '2026-07-01T00:00:00.000Z', wordingReviewedAt: '2026-07-02T00:00:00.000Z' };
function withLibrary(row = prior, changes = {}) {
    return fromCheck(detail, metadata, id, [action], at, { schemaVersion: 1, assessmentId: detail.assessmentId,
        revisionSha256: detail.revisionSha256, answers: [row], ...changes });
}

test('earlier wording is opt-in and exact only, with current and earlier qualifications after editing', () => {
    const before = JSON.stringify(detail);
    const combined = withLibrary();
    expect(suggest(restore.question, combined)[0].draft).not.toContain(prior.answer);
    expect(suggest(restore.question + ' ', combined, true)).toEqual([]);
    const [saved] = suggest(restore.question, combined, true);
    expect(saved.draft).toBe(prior.answer);
    expect(stillCurrent(saved, restore.question, combined)).toBe(true);
    for (const change of [{ version: 4 }, { answer: 'Different' }, { followUp: 'Check again.' }]) {
        expect(stillCurrent(saved, restore.question, withLibrary({ ...prior, ...change }))).toBe(false);
    }
    const csv = reviewedCsv([{ source: 'Row 2', question: prior.question, answer: 'Edited', selected: saved, reviewed: true }]);
    for (const value of ['Edited', '2 Aug 2026', '1 Aug 2026', '1 Jul 2026', '2 Jul 2026', prior.originalAnswer,
        prior.followUp, restore.answer, restore.followUp, 'Unverified evidence']) expect(csv).toContain(value);
    expect(csv).not.toMatch(/Earlier private wording|private-ticket|private-action|previous/);
    expect(JSON.stringify(detail)).toBe(before);
});

test('library rows must match the live envelope and pack, including original details for the current check', () => {
    const current = { ...prior, sourceAssessmentId: detail.assessmentId, sourceRevisionSha256: detail.revisionSha256,
        originalAnswer: restore.answer, submittedAt: detail.submission.submittedAt, reviewedAt: at, followUp: restore.followUp,
        wordingVersion: null, wordingSubmittedAt: null, wordingReviewedAt: null };
    expect(suggest(restore.question, withLibrary(current), true)).toHaveLength(1);
    for (const changes of [{ assessmentId: 'other' }, { revisionSha256: 'other' }, { answers: [prior, prior] }]) {
        expect(suggest(restore.question, withLibrary(prior, changes), true)).toEqual([]);
    }
    for (const change of [{ sourceQuestionId: 'other' }, { originalAnswer: 'Yes' }, { question: 'Other?' },
        { wordingVersion: 1 }, { answer: ' ' }, { answer: ' untrimmed' }, { status: 'in_place' }, { reviewedAt: 'invalid' }]) {
        expect(suggest(restore.question, withLibrary({ ...current, ...change }), true)).toEqual([]);
    }
});
