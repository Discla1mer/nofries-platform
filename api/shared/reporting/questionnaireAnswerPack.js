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
    ['mfa_text_code', 'text or email codes only'],
    ['mfa_mixed', 'a mix, where an important account still uses text or email codes']
]);

// Each row is answered only from the user's own answer to the mapped question:
// Yes, Partly (or Only sometimes), No or Not sure, with at most one short clause. Rows the check
// did not ask about are left out. `yes` is an optional clause for a Yes that
// carries a detail the form may test (such as a deadline). `exact` lists the check
// versions whose source question asks this row directly; for any other version the
// source is broader, so a No, Partly or Not applicable can't say which part is
// missing: the answer says so and the row stays unconfirmed.
function row(id, question, sources, next, yes = '', exact = []) { return { id, question, sources, next, yes, exact }; }
const both = source => [source, source];
const rules = [
    row('mfa', ['Is an extra sign-in step (MFA) enforced on critical, internet-facing, administrator and relevant supplier access?',
        'Is an extra sign-in step (MFA) required for email, remote access, admin accounts and finance tools?'], both(mc('MF')),
        'Check which accounts are covered, including exceptions.', '', [1, 2]),
    row('mfa-method', 'Which extra sign-in method do you mainly use on email, finance and admin accounts?', [null, methodId],
        'Check the sign-in settings on email, finance and administrator accounts.'),
    row('backups', ['Are critical systems and data backed up, with protected copies?',
        'Are important files and systems backed up automatically, with at least three copies, one offsite and one offline or out of reach of ransomware?'],
        both(mc('DR')), 'Check what the latest backup includes and how the copies are protected.', '', [2]),
    row('isolated-backup', 'Is a backup copy kept offline or otherwise out of reach of ransomware?', [null, mc('DR')],
        'Ask the backup owner to show how a copy is isolated.'),
    row('restore', ['Do you run sampled restore tests from backup?', 'Have you tested restoring from backup in the last 12 months?'],
        [mc('DR'), restoreV2], 'Get the last restore record and check what was recovered.', '', [2]),
    row('restore-timing', 'Did you test restoring a single important file in the last three months, and a fuller restore of a system or mailbox in the last 12 months?',
        [null, restoreV2], 'Check the dates and scope of both restore tests.', '', [2]),
    row('patches', ['Are patches deployed and checked through a repeatable process?',
        'Are critical security updates installed promptly on your computers, phones and business systems?'], both(mc('PA')),
        'Check recent update records with the person responsible.', '', [1, 2]),
    // #702: since #729 the v2 patching question asks for the NCSC NZ targets, so it answers this
    // row directly. The form's own deadline may differ, so the follow-up still says to compare.
    row('patch-deadline', 'Do you install critical security updates within two days on internet-facing systems or those already being attacked, and within two weeks on other systems?',
        [null, mc('PA')], 'Compare dated patch records with the deadline on this particular form.', '', [2]),
    row('admin-logins', ['Do administrators use separate privileged accounts?',
        'Do people who administer systems use a separate admin login from their everyday email account?'], both(mc('LP')),
        'Check the administrator account list against everyday logins.'),
    row('staff-access', ['Is there a repeatable process for access when staff join, change roles or leave?',
        'Do you remove or review access when staff join, change roles or leave?'], both(mc('LP')),
        'Check a recent starter, role change and leaver record.'),
    row('incident-plan', ['Do you have an incident response plan with named responsibilities and contact paths?',
        'Do you have a written plan for the first hours of a cyber incident, saying who to call?'], both(mc('RP')),
        'Find the current plan and check who is responsible for the first call.', '', [1]),
    row('incident-practice', 'Have you practised your incident plan in the last 12 months?', [null, mc('RP')],
        'Find the date and notes for the last practice.'),
    row('training', ['Do staff get role-appropriate security guidance from the time they join?',
        'Do staff get practical advice on spotting phishing and scams when they start?'], both(mc('SA')),
        'Check induction and refresher records.', '', [1]),
    row('phishing-refresher', 'Do staff get advice on spotting phishing and scams when they start and at least once a year after that?', [null, mc('SA')],
        'Ask who completed the last phishing refresher and when.', '', [2]),
    row('email-protection', 'Is your email set up so others cannot easily send messages that look like they came from you, and is phishing mail filtered before it reaches inboxes?',
        [null, cc('EM')], 'Ask the email provider to confirm domain protection and mail filtering.', '', [2]),
    row('payment', ['Do you check payment-detail changes by a trusted step outside the original request?',
        'Do you check requests to change bank or invoice details by a second method, such as a call to a known number?'], both(cc('SV')),
        'Check a recent change against a phone number or other trusted contact already on record.'),
    row('alerts', ['Are logs from critical and externally facing systems brought together and turned into alerts?',
        'Are login, email and device activity records for important systems collected in one place, with someone alerted when something looks wrong?'],
        both(mc('DU')), 'Check which activity records are collected and who receives alerts.', '', [1, 2]),
    row('inventory', ['Do you keep a current list of important hardware, software, cloud services and data, with owners?',
        'Do you keep an up-to-date list of important devices, software, cloud apps and business data, with a named owner for each?'], both(mc('AI')),
        'Review the latest inventory and check that each important item has an owner.', '', [1, 2]),
    // The v2 supplier question asks three things at once, so each gets its own row and
    // none is answered directly by it.
    row('supplier-access', 'For suppliers who can see your data or systems, do you limit what they can access?', [null, cc('SU')],
        'Check the supplier access list against what each supplier needs.'),
    row('supplier-mfa', 'Do supplier logins to your data or systems require an extra sign-in step?', [null, cc('SU')],
        'Check the sign-in settings on each supplier login.'),
    row('supplier-breach-terms', 'Do suppliers who can see your data or systems have a written agreement to tell you promptly about a breach?', [null, cc('SU')],
        'Check each supplier agreement for a breach-notice clause.'),
    row('passwords', ['Does the business provide a password manager that staff use for unique passwords and approved sharing?',
        'Does the business provide a password manager that staff actually use for unique passwords and shared logins?'], both(cc('PM')),
        'Check that staff actually use the password manager for these accounts.', '', [1, 2])
];

function singleOption(responses, itemId, profile) {
    const matches = responses.filter(r => r && r.itemId === itemId);
    const question = profile.questions.find(q => q.id === itemId);
    return matches.length === 1 && question?.responseOptionIds.includes(matches[0].optionId)
        ? matches[0].optionId : null;
}

const NOT_SURE = ['not_confirmed', 'Not sure.'];
// A Yes never stands in for a detail the user did not give; missing, duplicate
// or unknown answers read as Not sure, never as a positive.
function suggestion(rule, version, option, coverage, method) {
    const exact = rule.exact.includes(version);
    if (!option || option === 'unknown') return NOT_SURE;
    if (option === 'not_applicable') return exact ? ['check_applicability', 'Not applicable. Check this fits the form.']
        : ['check_applicability', 'Not applicable, on the broader question. Check this fits the form.'];
    if (rule.id === 'mfa-method') {
        if (option === 'mfa_none') return ['not_in_place', 'None.'];
        if (!methodAnswers.has(option)) return NOT_SURE;
        // #874: partial coverage still names the reported method. The check asks
        // for the main method, so the answer names that and nothing stronger.
        if (['partial', 'partly', 'ad_hoc'].includes(coverage)) return ['partly', 'Partly. Main method: ' + methodAnswers.get(option) + '.'];
        if (coverage !== 'yes') return NOT_SURE;
        return ['reported_method', 'Main method: ' + methodAnswers.get(option) + '.'];
    }
    if (rule.id === 'mfa' && option === 'yes' && method === 'mfa_none') return ['not_confirmed', 'Not sure. Our sign-in answers disagree.'];
    if (option === 'yes') return ['in_place', rule.yes ? 'Yes, ' + rule.yes : 'Yes.'];
    if (option === 'no') return exact ? ['not_in_place', 'No.'] : ['not_confirmed', 'No, on the broader question. Check which part is missing.'];
    if (option === 'ad_hoc') return exact ? ['partly', 'Only sometimes.'] : ['not_confirmed', 'Only sometimes, on the broader question. Check this part.'];
    if (['partial', 'partly'].includes(option)) return exact ? ['partly', 'Partly.'] : ['not_confirmed', 'Partly, on the broader question. Check which part is missing.'];
    return NOT_SURE;
}

function projectAnswerPack(assessment, profile, version, attribution) {
    if (assessment?.status !== 'submitted' || ![1, 2].includes(version) || !Array.isArray(assessment.responses)) return { supported: false, items: [] };
    const get = id => singleOption(assessment.responses, id, profile);
    const coverage = get(mc('MF')), method = get(methodId);
    return { supported: true, attribution, licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
        // Fair presentation: the business answers for its real settings, not for this check.
        note: 'Check each answer against your actual settings before you sign. A wrong answer on a proposal form can reduce what the insurer pays.',
        // Only questions this version of the check asked are listed.
        items: rules.filter(rule => rule.sources[version - 1]).map(rule => {
            const sourceQuestionId = rule.sources[version - 1];
            const [status, answer] = suggestion(rule, version, get(sourceQuestionId), coverage, method);
            const followUp = (status === 'in_place' || status === 'reported_method') && rule.id !== 'patch-deadline' ? null : rule.next;
            const question = Array.isArray(rule.question) ? rule.question[version - 1] : rule.question;
            // The check's own wording, shown beside each answer so the user can see what it rests on.
            const prompt = profile?.questions?.find(q => q.id === sourceQuestionId)?.prompt;
            return { id: rule.id, question, sourceQuestionId, sourceQuestion: typeof prompt === 'string' ? prompt : '', status, answer, followUp };
        }) };
}

return projectAnswerPack;
}));
