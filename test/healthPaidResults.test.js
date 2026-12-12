'use strict';

const { createHealthLevel2Profile } = require('../api/shared/assessmentEngine/healthLevel2Profile');
const { report } = require('../api/shared/protectedAssets/healthLevel2Results');

test('email and portal MFA and offboarding do not establish separate evidence checks in the report', () => {
    const profile = createHealthLevel2Profile();
    const unknown = new Set(['MF2', 'MF4', 'MF5', 'LP2']);
    const record = { schemaVersion: 1, assessment: { moduleId: 'cyber_security', assessmentId: 'synthetic-clinic',
        revision: 2, status: 'submitted', scopePopulation: { description: 'Fictional email and clinical portal' },
        submission: { revision: 2, submittedAt: '2026-12-08T00:01:00.000Z' },
        profileRef: { profileId: profile.profile.id, profileVersion: profile.profile.version,
            catalogueSha256: profile.catalogueSha256, sourceCatalogueSha256: profile.sourceCatalogueSha256 },
        responses: profile.questions.map(q => ({ itemId: q.id, optionId: unknown.has(q.controlId) ? 'unknown' : 'yes' })) } };
    const blocks = report(record, profile);
    expect(blocks.filter(([tag]) => tag === 'h4')).toHaveLength(unknown.size);
    for (const control of profile.controls.filter(row => unknown.has(row.id))) {
        expect(blocks).toContainEqual(['h4', control.title + ' — Unverified']);
        expect(blocks).toContainEqual(['p', control.guidance.startingActions[0]]);
        expect(blocks).toContainEqual(['p', 'Evidence to check: ' + control.guidance.evidenceExamples[0]]);
    }
    expect(blocks).toContainEqual(['p', profile.statements.claim]);
    // #1582: the report gives the NZ date of the answers, not the internal ID, revision or UTC date.
    expect(blocks[1]).toEqual(['p', 'Answers as at 8 Dec 2026']);
    expect(JSON.stringify(blocks)).not.toMatch(/synthetic-clinic|Revision|UTC/);
    record.assessment.responses.pop();
    expect(() => report(record, profile)).toThrow('health_answers_invalid');
});
