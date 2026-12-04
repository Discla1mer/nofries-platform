// Project one already-authorised submission with its own published profile.
(function (root, factory) {
    'use strict';
    const project = factory();
    if (typeof module === 'object' && module.exports) {
        const { ATTRIBUTION } = require('../assessmentEngine/ncscAcceptedFrameworkProfile');
        const { ncscProfileContext, ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT } = require('../assessmentEngine/ncscProfileSet');
        module.exports = { projectAnswerPack: project, buildQuestionnaireAnswerPack(assessment) {
            const context = assessment?.status === 'submitted' && ncscProfileContext(assessment.profileRef);
            const version = context === ACCEPTED_NCSC_CONTEXT ? 1 : context === NCSC_V2_CONTEXT ? 2 : 0;
            return project(assessment, context?.profile, version, ATTRIBUTION);
        } };
    } else root.NoFriesProjectAnswerPack = project;
}(globalThis, function () {
'use strict';
const mc = key => 'NF-NCSC-MCSS-' + key + '-01-Q1';
const cc = key => 'NF-NCSC-CC-' + key + '-01-Q1';
const methodId = 'NF-NCSC-MCSS-MF-01-Q2';
const restoreV2 = 'NF-NCSC-MCSS-DR-01-Q2';
const methodAnswers = new Map([
    ['mfa_key', 'a security key or passkey'], ['mfa_number_matching', 'an app with number matching'],
    ['mfa_push', 'an app notification'], ['mfa_authenticator', 'a code from an authenticator app'],
    ['mfa_text_code', 'a text or email code'],
    ['mfa_mixed', 'a mix of methods, including text or email codes']
]);

// A mapped Yes supports the specific statement; it never supplies an exact
// deadline, product, coverage percentage or other detail not directly asked.
// An exact source can also support No/Partly. For a narrower part of a
// compound question, any negative/partial answer needs a human to disambiguate.
const both = source => [source, source];
function row(id, question, yes, sources, next, exact = []) { return { id, question, yes, sources, next, exact }; }
const rules = [
    row('mfa', 'Do you require an extra sign-in step on important accounts?', 'We require an extra sign-in step on important accounts.',
        both(mc('MF')), 'Check which important accounts are covered, including exceptions.'),
    row('mfa-method', 'Which extra sign-in method is used on important accounts?', null, [null, methodId],
        'Check the sign-in settings on email, finance and administrator accounts.'),
    row('backups', 'Do you keep protected backups of important systems and files?', 'We keep protected backups of important systems and files.',
        both(mc('DR')), 'Check what the latest backup includes and how the copies are protected.'),
    row('isolated-backup', 'Is a backup kept offline or out of reach of ransomware?', 'We keep a backup offline or out of reach of ransomware.',
        [null, mc('DR')], 'Ask the backup owner to show how a copy is isolated.'),
    row('restore', 'Have you tested restoring from backup?', 'We have tested restoring from backup.',
        [mc('DR'), restoreV2], 'Get the last restore record and check what was recovered.'),
    row('restore-timing', 'Was a file restored in the past three months and a fuller restore tested in the past year?',
        'We tested a file restore within three months and a fuller restore within a year.', [null, restoreV2],
        'Check the dates and scope of both restore tests.', [2]),
    row('patches', 'Do you keep important systems up to date?', 'We keep our important systems up to date.',
        both(mc('PA')), 'Check recent update records with the person responsible.', [2]),
    // #702: since #729 the v2 patching question asks for the NCSC NZ targets, so it answers this
    // row directly. The form's own deadline may differ, so the follow-up still says to compare.
    row('patch-deadline', 'Do you install urgent updates within the deadline on this form?',
        'We install critical updates within two days on anything internet-facing or already being attacked, and within two weeks on other systems.',
        [null, mc('PA')], 'Compare dated patch records with the deadline on this particular form.', [2]),
    row('admin-logins', 'Are administrator logins separate from everyday accounts?', 'We use separate administrator logins.',
        both(mc('LP')), 'Check the administrator account list against everyday logins.'),
    row('staff-access', 'Is access reviewed when staff join, change roles or leave?', 'We review or remove access when staff join, change roles or leave.',
        both(mc('LP')), 'Check a recent starter, role change and leaver record.'),
    row('incident-plan', 'Do you have a plan for responding to a cyber incident?', 'We have an incident response plan.',
        both(mc('RP')), 'Find the current plan and check who is responsible for the first call.'),
    row('incident-practice', 'Have you practised your incident plan in the past year?', 'We practised the incident plan within the past year.',
        [null, mc('RP')], 'Find the date and notes for the last practice.'),
    row('training', 'Do staff receive security guidance from the time they join?', 'Staff get security guidance when they join and afterwards.',
        both(mc('SA')), 'Check induction and refresher records.'),
    row('phishing-refresher', 'Do staff get guidance on spotting phishing when they start and at least yearly afterwards?',
        'Staff get phishing guidance at induction and at least once a year.', [null, mc('SA')],
        'Ask who completed the last phishing refresher and when.', [2]),
    row('email-protection', 'Do you protect your email domain against impersonation and filter phishing messages?',
        'Our email domain has protection against impersonation, and our mail service filters phishing messages.',
        [null, cc('EM')], 'Ask the email provider to confirm domain protection and mail filtering.', [2]),
    row('endpoint', 'Do work devices have endpoint detection and response (EDR)?', null, [null, null],
        'Ask the device manager for an EDR coverage report, including exceptions.'),
    row('payment', 'Do you verify bank-detail changes through a separate trusted channel?',
        'We verify bank-detail changes through a separate trusted channel.', both(cc('SV')),
        'Check a recent change against a phone number or other trusted contact already on record.'),
    row('alerts', 'Are activity records brought together so suspicious activity can trigger an alert?',
        'We bring important activity records together so suspicious activity can trigger an alert.', both(mc('DU')),
        'Check which activity records are collected and who receives alerts.'),
    row('inventory', 'Do you keep a current list of important devices, software, cloud services and data, with owners?',
        'We keep a current list of important devices, software, cloud services and data, with owners.', both(mc('AI')),
        'Review the latest inventory and check that each important item has an owner.', [2]),
    row('supplier-access', 'Do you limit supplier access, require an extra login step and have written breach-notification terms?',
        'We restrict supplier access, require an extra login step and have written breach-notification terms.', [null, cc('SU')],
        'Check the supplier access list, sign-in settings and written terms.', [2]),
    row('passwords', 'Do staff use a business password manager for unique passwords and shared logins?',
        'Staff use a business password manager for unique passwords and shared logins.', both(cc('PM')),
        'Check that staff actually use the password manager for these accounts.')
];

function singleOption(responses, itemId, profile) {
    const matches = responses.filter(r => r && r.itemId === itemId);
    const question = profile.questions.find(q => q.id === itemId);
    return matches.length === 1 && question?.responseOptionIds.includes(matches[0].optionId)
        ? matches[0].optionId : null;
}

function suggestion(rule, version, option, coverage, method) {
    if (!rule.sources[version - 1]) return ['not_covered', 'This check did not ask for that detail.'];
    if (!option || option === 'unknown') return ['not_confirmed', 'We have not confirmed this detail.'];
    if (option === 'not_applicable') return ['check_applicability', 'We marked the source question as not applicable. Check that this also fits the question on the form.'];
    if (rule.id === 'mfa-method') {
        if (option === 'mfa_none') return ['not_in_place', 'We reported no extra sign-in step on these accounts.'];
        if (!methodAnswers.has(option)) return ['not_confirmed', 'We have not confirmed this detail.'];
        // #874: partial coverage still names the reported method, with the coverage caveat.
        if (['partial', 'partly', 'ad_hoc'].includes(coverage)) return ['partly', 'Where it is used, the weakest method we reported was ' + methodAnswers.get(option) + '. Coverage is only partly in place, so we need to confirm which accounts are covered.'];
        if (coverage !== 'yes') return ['not_confirmed', 'We need to check which accounts are covered before describing a method.'];
        return ['reported_method', 'For important accounts, the weakest method we reported was ' + methodAnswers.get(option) + '.'];
    }
    if (rule.id === 'mfa' && option === 'yes' && method === 'mfa_none') {
        return ['not_confirmed', 'Our coverage and method answers disagree. We need to confirm our sign-in settings.'];
    }
    if (option === 'yes') return ['in_place', rule.yes];
    if (option === 'no') return rule.exact.includes(version)
        ? ['not_in_place', 'No. We marked this as not in place.']
        : ['not_confirmed', 'We marked the broader check as not in place. It does not tell us which parts are missing.'];
    if (['partial', 'partly', 'ad_hoc'].includes(option)) return rule.exact.includes(version)
        ? ['partly', option === 'ad_hoc' ? 'Only sometimes. We have not checked this consistently.' : 'Only partly. We need to confirm what is still missing.']
        : ['not_confirmed', option === 'ad_hoc'
            ? 'Only sometimes. We have not checked this consistently, and need to confirm this specific detail.'
            : 'The broader check is only partly in place. We need to confirm this specific detail.'];
    return ['not_confirmed', 'We have not confirmed this detail.'];
}

function projectAnswerPack(assessment, profile, version, attribution) {
    if (assessment?.status !== 'submitted' || ![1, 2].includes(version) || !Array.isArray(assessment.responses)) return { supported: false, items: [] };
    const get = id => singleOption(assessment.responses, id, profile);
    const coverage = get(mc('MF')), method = get(methodId);
    return { supported: true, attribution, licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
        note: 'These are self-assessed answers. Check the wording and scope before using them.',
        items: rules.map(rule => {
            const sourceQuestionId = rule.sources[version - 1];
            const [status, answer] = suggestion(rule, version, sourceQuestionId && get(sourceQuestionId), coverage, method);
            const followUp = (status === 'in_place' || status === 'reported_method') && rule.id !== 'patch-deadline' ? null : rule.next;
            return { id: rule.id, question: rule.question, sourceQuestionId, status, answer, followUp };
        }) };
}

return projectAnswerPack;
}));
