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
    const claim = blocks.findIndex(([tag, text]) => tag === 'p' && text === profile.statements.claim);
    expect(claim).toBeGreaterThan(-1);
    expect(profile.statements.limitations).toContainEqual(expect.stringContaining('risk tolerance and threat reviews unassessed'));
    expect(blocks.slice(claim + 1, claim + 2 + profile.statements.limitations.length)).toEqual([
        ...profile.statements.limitations.map(text => ['p', text]),
        ['p', 'Keep patient details out of the report.']
    ]);
    // #1582: the report gives the NZ date of the answers, not the internal ID, revision or UTC date.
    expect(blocks[1]).toEqual(['p', 'Answers as at 8 Dec 2026']);
    expect(JSON.stringify(blocks)).not.toMatch(/synthetic-clinic|Revision|UTC/);
    record.assessment.responses.pop();
    expect(() => report(record, profile)).toThrow('health_answers_invalid');
});

test('each Health answer retains its status and traces only to the reviewed PDF controls', () => {
    const profile = createHealthLevel2Profile();
    const assessment = {
        moduleId: 'cyber_security', revision: 5, status: 'submitted', scopePopulation: { description: 'Synthetic practice' },
        submission: { revision: 5, submittedAt: '2026-12-08T00:01:00.000Z' },
        profileRef: { profileId: profile.profile.id, profileVersion: profile.profile.version,
            catalogueSha256: profile.catalogueSha256, sourceCatalogueSha256: profile.sourceCatalogueSha256 },
        responses: profile.questions.map((q, i) => ({ itemId: q.id, optionId: ['yes', 'partial', 'no', 'unknown'][i % 4] })).reverse()
    };
    const record = { schemaVersion: 1, assessment };
    const before = JSON.stringify(record);
    const blocks = report(record, profile);
    const rows = blocks.filter(([tag]) => tag === 'article');
    expect(rows).toHaveLength(18);
    const pages = [29, 29, 29, 29, 29, 37, 37, 37, 37, 37, 7, 11, 16, 21, 25, 33, 41, 45];
    const profiles = ['10029.1:2023', '10029.2:2023', '10029.3:2023', '10029.4:2025 helper (July 2026)'];
    const controls = rows.map(([, text, { title, source, citations }], i) => {
        expect(title).toBe(profile.controls[i].title + ' — ' +
            ['Reported in place', 'Partly in place', 'Not in place', 'Unverified'][i % 4]);
        expect(text).toContain(title);
        expect(text).toContain('NCSC Minimum Cyber Security Standards 2025 (v3 PDF), CS-CMM Level 2');
        expect(source[2]).toBe('https://www.ncsc.govt.nz/assets/guidance/Documents/NCSC-Minimum-cyber-security-standards-2025-v3.pdf#page=' + pages[i]);
        expect(citations).toHaveLength(4);
        return citations.map(([code, detail, url], j) => {
            expect(detail).toContain(profiles[j]);
            expect(text).toContain(code + ' · ' + detail);
            if (!url) {
                expect(code).toMatch(/ unmapped$/);
                return '-';
            }
            expect(new URL(url).origin).toBe('https://static.info.content.health.nz');
            const page = new URL(url).hash.slice('#page='.length);
            expect(detail).toContain('PDF p. ' + page);
            return code + '/' + page;
        }).join(' ');
    });
    expect(controls).toEqual([
        'HHSP39/53 - HML39/48 -', 'HHSP15/83 HMS14/27 HML15/76 -', 'HHSP41/55 HMS07/17 HML41/50 -',
        'HHSP70/123 HMS18/31 HML70/111 HSUP61/31', 'HHSP70/122 HMS18/32 HML70/111 HSUP61/31',
        'HHSP40/54 HMS07/16 HML40/49 HSUP35/21', 'HHSP41/55 HMS18/31 HML41/50 HSUP61/31',
        'HHSP41/55 - HML41/50 -', '- - - -', 'HHSP10/49 HMS07/16 HML10/45 HSUP09/8',
        'HHSP32/103 HMS05/14 HML32/94 HSUP28/17', 'HHSP22/22 HMS01/7 HML22/21 HSUP20/14',
        'HHSP34/28 HMS03/9 HML34/27 HSUP05/7', 'HHSP60/116 HMS12/23 HML60/106 HSUP52/27',
        'HHSP59/115 HMS08/18 HML59/105 HSUP51/27', 'HHSP70/123 HMS19/33 HML70/112 HSUP61/31',
        'HHSP57/108 HMS11/22 HML57/99 HSUP49/26', 'HHSP07/31 HMS20/35 HML07/30 HSUP07/8'
    ]);
    expect(rows.at(-1)[1]).toContain('Unmapped at Level 2');
    expect(JSON.stringify(blocks)).not.toMatch(/certified|compliant|endorsed|score|health\.govt\.nz/i);
    expect(JSON.stringify(record)).toBe(before);
    assessment.profileRef.profileVersion = 'another-version';
    expect(() => report(record, profile)).toThrow('health_results_unavailable');
});
