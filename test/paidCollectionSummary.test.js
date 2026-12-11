'use strict';

// The summary behind a paid check's All checks card and its Overview card.
const { summary } = require('../api/shared/protectedAssets/paidCollection');
const { paidFrameworks } = require('../api/shared/protectedAssets/dashboardRegistry');

const NIST = paidFrameworks.find(ref => ref.profileId === 'nf-nist-csf-2-0-core');
const ISO = paidFrameworks.find(ref => ref.profileId === 'nf-iso-27001-2022-readiness');
const HEALTH = paidFrameworks.find(ref => ref.profileId === 'nf-health-level-2-readiness');
const SUBMITTED_AT = '2026-12-10T22:30:00.000Z';

function setup(ref, assessments, responses, { editable = true, options } = {}) {
    const publication = { status: 'published', profile: { id: ref.profileId, version: ref.version },
        catalogueSha256: 'a'.repeat(64), sourceCatalogueSha256: 'b'.repeat(64),
        questions: [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }],
        responseOptions: options || [
            { id: 'yes', label: 'Yes', applicable: true, implementationFactor: 1 },
            { id: 'partly', label: 'Partly', applicable: true, implementationFactor: 0.5 },
            { id: 'na', label: 'Not applicable', applicable: false, implementationFactor: null }] };
    const paths = [];
    const host = {
        prefix: '/api/dashboard/frameworks/' + ref.profileId + '/' + ref.version, editable,
        live: () => true, invalid: () => new Error('invalid'),
        fields: (value, keys) => value && keys.every(key => Object.hasOwn(value, key)),
        canonicalDate: value => new Date(value).toISOString() === value,
        renderer: jest.fn(async () => { throw new Error('the card must not load a results page'); }),
        request: jest.fn(async path => {
            paths.push(path);
            if (path === '/assessments') return { schemaVersion: 1, publication, assessments, nextAfterAssessmentId: null };
            const head = assessments.find(row => path === '/assessments/' + row.assessmentId);
            return { schemaVersion: 1, assessment: { assessmentId: head.assessmentId, revision: head.revision, status: head.status,
                moduleId: ref.moduleId, profileRef: { profileId: ref.profileId, profileVersion: ref.version,
                    catalogueSha256: publication.catalogueSha256, sourceCatalogueSha256: publication.sourceCatalogueSha256 }, responses } };
        })
    };
    return { host, paths };
}
const answers = (...ids) => ids.map((optionId, index) => ({ itemId: 'q' + (index + 1), optionId }));

test.each([
    [NIST, answers('yes', 'partly', 'yes'), '2 of 3 outcomes in place'],
    [ISO, answers('yes', 'na', 'partly'), '1 of 2 applicable controls in place'],
    [HEALTH, answers('yes', 'yes', 'partly'), '2 of 3 practices in place']
].map(([ref, responses, headline]) => ({ label: ref.label, ref, responses, headline })))(
    'a submitted $label is done, with its date and its own result', async ({ ref, responses, headline }) => {
    const draft = { assessmentId: 'draft-2', status: 'in-progress', revision: 1, updatedAt: '2026-12-11T01:00:00.000Z' };
    const sealed = { assessmentId: 'sealed-1', status: 'submitted', revision: 2, updatedAt: SUBMITTED_AT };
    const { host, paths } = setup(ref, [draft, sealed], responses);
    await expect(summary(ref, host)).resolves.toEqual({ headline, assessmentId: 'sealed-1', updatedAt: SUBMITTED_AT,
        submitted: true, answered: 3, total: 3, link: 'View results' });
    // One listing and the one submitted record; no draft and no results page.
    expect(paths).toEqual(['/assessments', '/assessments/sealed-1']);
    expect(host.renderer).not.toHaveBeenCalled();
});

test('a draft with no submission reports its progress', async () => {
    const { host } = setup(NIST, [{ assessmentId: 'draft-1', status: 'in-progress', revision: 1, updatedAt: SUBMITTED_AT }], answers('yes'));
    await expect(summary(NIST, host)).resolves.toMatchObject({ submitted: false, answered: 1, total: 3,
        headline: '1 of 3 answered', link: 'Resume assessment' });
});

test('a read-only view without a submission has nothing to show', async () => {
    const { host, paths } = setup(ISO, [{ assessmentId: 'draft-1', status: 'in-progress', revision: 1, updatedAt: SUBMITTED_AT }], answers('yes'),
        { editable: false });
    await expect(summary(ISO, host)).resolves.toBeNull();
    expect(paths).toEqual(['/assessments']);
});

test('a submitted answer outside the published options is refused', async () => {
    const { host } = setup(HEALTH, [{ assessmentId: 'sealed-1', status: 'submitted', revision: 2, updatedAt: SUBMITTED_AT }],
        [{ itemId: 'q1', optionId: 'invented' }]);
    await expect(summary(HEALTH, host)).rejects.toThrow('invalid');
});

test('a submitted record that leaves a published question unanswered is refused', async () => {
    const { host } = setup(NIST, [{ assessmentId: 'sealed-2', status: 'submitted', revision: 2, updatedAt: SUBMITTED_AT }],
        answers('yes', 'partly'));
    await expect(summary(NIST, host)).rejects.toThrow('invalid');
});
