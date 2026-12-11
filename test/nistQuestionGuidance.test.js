'use strict';

const fs = require('node:fs');
const vm = require('node:vm');
const { createNistFrameworkProfile } = require('../api/shared/assessmentEngine/nistFrameworkProfile');
const guidance = require('../api/shared/protectedAssets/nistQuestionGuidance');
const publication = createNistFrameworkProfile();
const selected = [
    'GV.OC-04', 'GV.RR-02', 'GV.SC-04', 'ID.AM-01', 'ID.AM-02', 'ID.AM-04', 'ID.AM-05', 'ID.RA-01', 'ID.IM-04',
    'PR.AA-01', 'PR.AA-03', 'PR.AA-05', 'PR.DS-11', 'PR.PS-02', 'PR.PS-04', 'DE.CM-01', 'DE.CM-06', 'DE.CM-09',
    'DE.AE-04', 'DE.AE-08', 'RS.MA-01', 'RS.MA-02', 'RS.MA-05', 'RS.CO-02', 'RC.RP-02', 'RC.RP-03', 'RC.RP-05'
];
// The outcomes a small business should get in place first.
const priority = [
    'PR.AA-01', 'PR.AA-03', 'PR.AA-05', 'PR.PS-02', 'PR.PS-04', 'PR.DS-11', 'DE.CM-01', 'DE.CM-09',
    'DE.AE-08', 'ID.AM-01', 'ID.AM-02', 'ID.RA-01', 'ID.IM-04', 'RS.MA-01', 'RC.RP-03'
];

test('the browser lookup matches the reviewed slice of the real publication', () => {
    const context = {};
    vm.runInNewContext(fs.readFileSync(require.resolve('../api/shared/protectedAssets/nistQuestionGuidance'), 'utf8'), context);
    const userHelp = context.NoFriesNistQuestionGuidance;
    const reviewed = publication.questions.filter(q => userHelp.get(publication, q.id));
    expect(publication.questions).toHaveLength(106);
    expect(reviewed.map(q => q.controlId)).toEqual(selected);
    for (const question of reviewed) {
        const row = userHelp.get(publication, question.id);
        expect(row).toEqual(guidance.get(publication, question.id));
        expect(Object.keys(row.examples)).toEqual(question.responseOptionIds);
        expect(new Set(Object.values(row.examples)).size).toBe(5);
        if (priority.includes(question.controlId) || question.controlId.startsWith('GV.')) {
            expect(row.examples.not_applicable).toMatch(/applies to every organisation.*Not applicable does not fit/);
        } else {
            expect(row.examples.not_applicable).toMatch(/required reason.*whole outcome falls outside that scope/);
        }
        expect(row.examples.not_applicable).toMatch(/Unknown if missing information/);
        expect(row.priority === true).toBe(priority.includes(question.controlId));
        for (const field of ['nextStep', 'proof', 'review', 'scopeNote']) expect(row[field]).toEqual(expect.stringMatching(/\S/));
    }
});

test.each([
    { framework: { ...publication.framework, id: 'iso-iec-27001' } },
    { framework: { ...publication.framework, version: '1.1' } },
    { profile: { ...publication.profile, id: 'nf-iso-27001-2022-readiness' } },
    { profile: { ...publication.profile, version: 'new-edition' } },
    { catalogueSha256: '0'.repeat(64) },
    { sourceCatalogueSha256: '0'.repeat(64) }
])('each publication identity field is required', mismatch => {
    expect(guidance.get({ ...publication, ...mismatch }, 'PR.AA-03-Q1')).toBeNull();
});

test('uncovered outcomes, foreign IDs and absent publications have no matching help', () => {
    for (const id of ['GV.OC-01-Q1', 'PR.AA-03', 'toString', '__proto__', undefined]) {
        expect(guidance.get(publication, id)).toBeNull();
    }
    expect(guidance.get(null, 'PR.AA-03-Q1')).toBeNull();
    expect(guidance.get({}, 'PR.AA-03-Q1')).toBeNull();
});

test('the owner exercise pairs two observable states of the same named service', () => {
    const { serviceProfile } = guidance.get(publication, 'GV.OC-04-Q1');
    expect(serviceProfile.prompt).toMatch(/service you run/);
    expect(serviceProfile.service).toMatch(/bookings/);
    expect(serviceProfile.current).toMatch(/Customers rely on us to confirm workshop bookings/);
    expect(serviceProfile.target).toMatch(/agree a confirmation time with customers and brief the shift lead/);
});

test('plans reach backup staff and practice recovery decisions remain identifiable', () => {
    const plans = guidance.get(publication, 'ID.IM-04-Q1');
    expect(plans.examples.yes).toMatch(/incident response, continuity and recovery plans.*reach staff and their backups/);
    const recovery = guidance.get(publication, 'RS.MA-05-Q1');
    expect(recovery.examples.yes).toMatch(/incidents we handled/);
    expect(recovery.scopeNote).toMatch(/no incident.*label the practice decision as a drill/);
});

test('every priority outcome has coaching that carries the free check specifics', () => {
    expect([...guidance.priorityOutcomes].sort()).toEqual([...priority].sort());
    const help = id => guidance.get(publication, id + '-Q1');
    const text = id => JSON.stringify(help(id));
    expect(text('PR.AA-03')).toMatch(/passkey or security key for admin and email accounts/);
    expect(text('PR.AA-05')).toMatch(/separate admin accounts that are never used for email or browsing/);
    expect(text('PR.AA-05')).toMatch(/few people/);
    expect(text('PR.DS-11')).toMatch(/offline or immutable.*separate/);
    expect(text('PR.DS-11')).toMatch(/restore/);
    for (const id of ['ID.RA-01', 'PR.PS-02']) expect(help(id).examples.yes).toMatch(/internet-facing.*2 days.*2 weeks/);
    for (const id of ['DE.CM-01', 'DE.CM-09']) {
        expect(help(id).examples.yes).toMatch(/same day/);
        expect(help(id).examples.yes).toMatch(/12 months/);
    }
    expect(JSON.stringify(publication.questions.map(q => guidance.get(publication, q.id)))).not.toMatch(/\u2014/);
});
