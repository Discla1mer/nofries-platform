'use strict';

// The 20-question profile 2026-12-11.1 sits beside 2026-11-28.1, which is
// unchanged, and nothing selects it yet.
const v2 = require('../api/shared/assessmentEngine/assessmentEvaluatorV2');
const { createFrameworkRegistry } = require('../api/shared/assessmentEngine/frameworkProfileRegistry');
const {
    EXPECTED_NCSC_PROFILE_V2_SHA256, EXPECTED_NCSC_PROFILE_V2_SOURCE_SHA256, NCSC_PROFILE_V2_VERSION, PLANNING_SCORE_STATEMENT,
    createNcscFrameworkProfileV2
} = require('../api/shared/assessmentEngine/ncscFrameworkProfileV2');
const {
    EXPECTED_NCSC_PROFILE_V3_SHA256, EXPECTED_NCSC_PROFILE_V3_SOURCE_SHA256, NCSC_PROFILE_V3_DISPLAY_TOPICS,
    NCSC_PROFILE_V3_VERSION, createNcscFrameworkProfileV3
} = require('../api/shared/assessmentEngine/ncscFrameworkProfileV3');
const profileSet = require('../api/shared/assessmentEngine/ncscProfileSet');

const previous = createNcscFrameworkProfileV2();
const profile = createNcscFrameworkProfileV3();
const registry = createFrameworkRegistry([previous, profile]);
const IDS = ['NF-NCSC-MCSS-RM-01-Q1', 'NF-NCSC-MCSS-SA-01-Q1', 'NF-NCSC-MCSS-AI-01-Q1', 'NF-NCSC-MCSS-SC-01-Q1',
    'NF-NCSC-MCSS-PA-01-Q1', 'NF-NCSC-MCSS-MF-01-Q1', 'NF-NCSC-MCSS-MF-01-Q2', 'NF-NCSC-MCSS-DU-01-Q1',
    'NF-NCSC-MCSS-LP-01-Q1', 'NF-NCSC-MCSS-LP-01-Q2', 'NF-NCSC-MCSS-DR-01-Q1', 'NF-NCSC-MCSS-DR-01-Q2',
    'NF-NCSC-MCSS-RP-01-Q1', 'NF-NCSC-CC-PM-01-Q1', 'NF-NCSC-CC-SV-01-Q1', 'NF-NCSC-CC-NS-01-Q1', 'NF-NCSC-CC-SU-01-Q1',
    'NF-NCSC-CC-EM-01-Q1', 'NF-NCSC-CC-EP-01-Q1', 'NF-NCSC-CC-EX-01-Q1'];
const NEW_TOP_WEIGHT = ['NF-NCSC-MCSS-LP-01-Q2', 'NF-NCSC-CC-EP-01-Q1', 'NF-NCSC-CC-EX-01-Q1'];
const ON = { NOFRIES_NCSC_PROFILE_V2: 'true', NOFRIES_NCSC_PROFILE_V3: 'true' };

function ref(value) {
    return { frameworkId: value.framework.id, frameworkVersion: value.framework.version, profileId: value.profile.id,
        profileVersion: value.profile.version, catalogueSha256: value.catalogueSha256, sourceCatalogueSha256: value.sourceCatalogueSha256 };
}

function input(answers) {
    const value = {
        schemaVersion: 1, scoreContractVersion: v2.SCORE_CONTRACT_VERSION,
        organisationId: 'org-test', moduleId: 'cyber_security', assessmentId: 'assessment-test', assessmentRevision: 'rev-1',
        profileRef: ref(profile), scoreAsOf: '2026-12-11T10:00:00.000Z', scopePopulationSha256: '1'.repeat(64),
        evidenceSnapshot: { id: 'evidence-snapshot-1', sha256: '0'.repeat(64) },
        riskContextSnapshot: { id: 'risk-snapshot-1', sha256: '0'.repeat(64) },
        atomInputs: profile.questions.map((question, index) => ({ itemId: question.id,
            ...(answers[index] ? { response: { optionId: answers[index] } } : {}),
            evidenceState: 'not_provided', statedImpact: 'unspecified', priorityOverlay: 'none' }))
    };
    value.evidenceSnapshot.sha256 = v2.calculateEvidenceSnapshotSha256(
        value.atomInputs.map(atom => ({ itemId: atom.itemId, evidenceState: atom.evidenceState })));
    value.riskContextSnapshot.sha256 = v2.calculateRiskContextSnapshotSha256(
        value.atomInputs.map(atom => ({ itemId: atom.itemId, statedImpact: atom.statedImpact, priorityOverlay: atom.priorityOverlay })));
    return value;
}

const top = () => profile.questions.map(question => (question.id === 'NF-NCSC-MCSS-MF-01-Q2' ? 'mfa_key' : 'yes'));

describe('NCSC profile 2026-12-11.1', () => {
    test('is published beside 2026-11-28.1, which keeps its pinned content', () => {
        expect(previous.catalogueSha256).toBe(EXPECTED_NCSC_PROFILE_V2_SHA256);
        expect(previous.sourceCatalogueSha256).toBe(EXPECTED_NCSC_PROFILE_V2_SOURCE_SHA256);
        expect(previous.questions).toHaveLength(16);
        expect(profile.catalogueSha256).toBe(EXPECTED_NCSC_PROFILE_V3_SHA256);
        expect(profile.sourceCatalogueSha256).toBe(EXPECTED_NCSC_PROFILE_V3_SOURCE_SHA256);
        expect(profile.profile).toMatchObject({ id: previous.profile.id, version: NCSC_PROFILE_V3_VERSION });
        expect(NCSC_PROFILE_V3_VERSION).toBe('2026-12-11.1');
        expect(NCSC_PROFILE_V3_VERSION).not.toBe(NCSC_PROFILE_V2_VERSION);
        expect(registry.getProfile(profile.profile.id, NCSC_PROFILE_V2_VERSION).questions).toHaveLength(16);
        expect(registry.getProfile(profile.profile.id, NCSC_PROFILE_V3_VERSION).questions).toHaveLength(20);
        expect(profile.profile.description).toMatch(/20-question/);
        expect(Object.isFrozen(profile)).toBe(true);
    });

    test('keeps every 2026-11-28.1 question ID and adds four, with weights totalling 44', () => {
        expect(profile.questions.map(question => question.id)).toEqual(IDS);
        expect(IDS).toEqual(expect.arrayContaining(previous.questions.map(question => question.id)));
        expect(profile.questions.map(question => question.weight))
            .toEqual([1, 2, 1, 2, 3, 3, 2, 1, 2, 3, 3, 3, 2, 2, 3, 1, 2, 2, 3, 3]);
        expect(profile.questions.reduce((sum, question) => sum + question.weight, 0)).toBe(44);
        expect(profile.domains.map(domain => domain.id)).toEqual(previous.domains.map(domain => domain.id));
        const controls = new Map(profile.controls.map(control => [control.id, control]));
        expect(controls.get('NF-NCSC-CC-EP-01').domainId).toBe('detect-contain');
        expect(controls.get('NF-NCSC-CC-EX-01').domainId).toBe('prevent-protect');
        expect(controls.get('NF-NCSC-MCSS-SC-01').sourceIds).toContain('ncsc-guidance-secure-configuration');
        expect([...controls.keys()]).not.toContain('NF-NCSC-CC-AC-01');
        profile.questions.forEach(question => expect(question.guidance.startingActions).toHaveLength(1));
    });

    test('re-scores the login methods and offers no Not applicable on the new top-weight questions', () => {
        const factor = Object.fromEntries(profile.responseOptions.map(option => [option.id, option.implementationFactor]));
        expect(factor).toMatchObject({ yes: 1, partly: 0.5, ad_hoc: 0.25, no: 0, unknown: null, not_applicable: null,
            mfa_key: 1, mfa_number_matching: 0.6, mfa_authenticator: 0.5, mfa_push: 0.4, mfa_text_code: 0.3, mfa_mixed: 0.3, mfa_none: 0 });
        expect(profile.responseOptions.find(option => option.id === 'mfa_key').label)
            .toBe('Security key, passkey, Windows Hello for Business or certificate-based sign-in');
        profile.questions.forEach(question => {
            const method = question.id === 'NF-NCSC-MCSS-MF-01-Q2';
            expect(question.responseOptionIds.includes('mfa_key')).toBe(method);
            expect(question.responseOptionIds.includes('yes')).toBe(!method);
            expect(question.responseOptionIds.includes('not_applicable')).toBe(!method && !NEW_TOP_WEIGHT.includes(question.id));
            expect(question.responseOptionIds).toContain('unknown');
        });
    });

    test('carries the expert review wording', () => {
        const byId = new Map(profile.questions.map(question => [question.id, question]));
        expect(byId.get('NF-NCSC-CC-EP-01-Q1').prompt).toMatch(/endpoint protection .*\(often called EDR\).*after hours\?$/);
        expect(byId.get('NF-NCSC-CC-EX-01-Q1').prompt).toMatch(/^Is remote access only possible through a VPN/);
        expect(byId.get('NF-NCSC-MCSS-LP-01-Q2').prompt).toMatch(/separate admin account .* two or three\?$/);
        expect(byId.get('NF-NCSC-MCSS-LP-01-Q1').prompt).not.toMatch(/admin/);
        expect(byId.get('NF-NCSC-MCSS-MF-01-Q1').guidance.summary).toMatch(/shared mailboxes/);
        expect(byId.get('NF-NCSC-MCSS-MF-01-Q2').guidance.startingActions[0])
            .toBe('Move admin and email accounts to a passkey or security key first. App approvals and codes can still be phished.');
        expect(byId.get('NF-NCSC-MCSS-DR-01-Q1').prompt).toMatch(/protected by MFA\? Include Microsoft 365 or Google Workspace mail and files\.$/);
        expect(byId.get('NF-NCSC-MCSS-DR-01-Q2').prompt).toMatch(/within the time your business needs/);
        expect(byId.get('NF-NCSC-MCSS-DU-01-Q1').prompt).toMatch(/at least 12 months\?$/);
        expect(byId.get('NF-NCSC-MCSS-RP-01-Q1')).toMatchObject({ weight: 2 });
        expect(byId.get('NF-NCSC-MCSS-RP-01-Q1').prompt).toMatch(/insurer.*privacy breach.*email is down/);
        expect(byId.get('NF-NCSC-CC-EM-01-Q1').prompt).toMatch(/^Is your domain's DMARC policy set to quarantine or reject/);
        expect(byId.get('NF-NCSC-MCSS-PA-01-Q1').prompt).toMatch(/firewalls, VPNs, remote access gateways.*a working exploit is known/);
        expect(byId.get('NF-NCSC-CC-SV-01-Q1').guidance.startingActions[0]).toMatch(/dual approval.*name-match warning/);
        expect(byId.get('NF-NCSC-CC-SU-01-Q1').prompt).toMatch(/remote management tools/);
        expect(byId.get('NF-NCSC-CC-NS-01-Q1').prompt).not.toMatch(/router/);
        expect(byId.get('NF-NCSC-CC-NS-01-Q1').guidance.summary).toMatch(/router/);
        expect(byId.get('NF-NCSC-MCSS-RM-01-Q1').prompt).toMatch(/at least once a year\?$/);
        expect(byId.get('NF-NCSC-MCSS-SA-01-Q1').prompt).toMatch(/report a suspicious message straight away\?$/);
        expect(byId.get('NF-NCSC-CC-PM-01-Q1').prompt).toMatch(/protected by MFA/);
        expect(JSON.stringify(profile)).not.toMatch(/—|maturity level|certified/i);
    });

    test('is scored by the graded evaluator: full marks, none and every answer', () => {
        expect(v2.evaluateAssessment(input(top()), { registry }).attainment).toMatchObject({ status: 'scored',
            lowerDisplay: '100.0%', denominatorWeight: 44 });
        const none = top().map(answer => (answer === 'mfa_key' ? 'mfa_none' : 'no'));
        expect(v2.evaluateAssessment(input(none), { registry }).attainment.lowerCreditUnits).toBe(0);
        const push = top(); push[6] = 'mfa_push';
        expect(v2.evaluateAssessment(input(push), { registry }).attainment.lowerCreditUnits).toBe(4400 - 120);
        profile.questions.forEach((question, index) => question.responseOptionIds
            .filter(optionId => optionId !== 'not_applicable').forEach(optionId => {
                const answers = top(); answers[index] = optionId;
                expect(v2.evaluateAssessment(input(answers), { registry }).attainment.status).toBe('scored');
            }));
    });

    test('carries the planning-score wording and covers every question in the three display topics', () => {
        expect(profile.statements.limitations).toContain(PLANNING_SCORE_STATEMENT);
        expect(profile.statements.limitations.join(' ')).toMatch(/endpoint-protection and internet-exposure questions are No Fries additions/);
        expect(NCSC_PROFILE_V3_DISPLAY_TOPICS.map(topic => topic.title)).toEqual(['People & Access', 'Systems & Protection', 'Backup & Recovery']);
        expect(NCSC_PROFILE_V3_DISPLAY_TOPICS.flatMap(topic => topic.questionIds).sort()).toEqual(IDS.slice().sort());
    });

    test('resolves only while both flags are on; saved 2026-11-28.1 results keep resolving', () => {
        const { NCSC_V2_CONTEXT, NCSC_V3_CONTEXT } = profileSet;
        expect(profileSet.ncscProfileContext(ref(profile))).toBe(NCSC_V3_CONTEXT);
        expect(profileSet.ncscProfileContext(ref(previous))).toBe(NCSC_V2_CONTEXT);
        expect(profileSet.ncscProfileV3Enabled({})).toBe(false);
        expect(profileSet.ncscProfileV3Enabled({ NOFRIES_NCSC_PROFILE_V3: 'true' })).toBe(false);
        expect(profileSet.ncscProfileV3Enabled({ ...ON, NOFRIES_NCSC_PROFILE_V3: 'TRUE' })).toBe(false);
        expect(profileSet.ncscProfileV3Enabled(ON)).toBe(true);
        expect(profileSet.readableNcscProfileContext(ref(profile), { NOFRIES_NCSC_PROFILE_V2: 'true' })).toBeNull();
        expect(profileSet.readableNcscProfileContext(ref(profile), ON)).toBe(NCSC_V3_CONTEXT);
        expect(profileSet.readableNcscProfileContext(ref(previous), ON)).toBe(NCSC_V2_CONTEXT);
        expect(profileSet.readableNcscProfileContext(ref(previous), { NOFRIES_NCSC_PROFILE_V2: 'true' })).toBe(NCSC_V2_CONTEXT);
        expect(profileSet.maximumNcscResponses({ NOFRIES_NCSC_PROFILE_V2: 'true' })).toBe(16);
        expect(profileSet.maximumNcscResponses(ON)).toBe(20);
        expect(profileSet.knownNcscQuestionOptions('NF-NCSC-CC-EP-01-Q1', { NOFRIES_NCSC_PROFILE_V2: 'true' })).toBeNull();
        expect([...profileSet.knownNcscQuestionOptions('NF-NCSC-CC-EP-01-Q1', ON).keys()]).not.toContain('not_applicable');
        const frameworks = [{ moduleId: 'cyber_security', profileId: profile.profile.id, version: NCSC_PROFILE_V2_VERSION }];
        expect(profileSet.listsNcscProfile(frameworks, NCSC_V2_CONTEXT.profileRef)).toBe(true);
        expect(profileSet.listsNcscProfile(frameworks, NCSC_V3_CONTEXT.profileRef)).toBe(false);
    });
});
