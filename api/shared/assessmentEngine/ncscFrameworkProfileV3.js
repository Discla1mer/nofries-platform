'use strict';

// The 20-question profile 2026-12-11.1, published beside the 16-question
// profile 2026-11-28.1 (expert review fixes). It is built and scored exactly
// like 2026-11-28.1 (assessmentEvaluatorV2, graded answers) and keeps that
// profile's question IDs where a question was only reworded. Nothing selects it
// yet: results saved under 2026-11-28.1 keep their own profile, and it is only
// readable while NOFRIES_NCSC_PROFILE_V3 is on (ncscProfileSet.js).
const { STANDARD_OPTION_IDS, PLANNING_SCORE_STATEMENT, ncscProfileParts } = require('./ncscFrameworkProfileV2');

const { option, publishNcscProfile, q, topic } = ncscProfileParts;

const NCSC_PROFILE_V3_VERSION = '2026-12-11.1';
const NCSC_PROFILE_V3_PUBLISHED_AT = '2026-12-11';
const EXPECTED_NCSC_PROFILE_V3_SOURCE_SHA256 = '5804b13272f99e590f66658034d472aff9e6f6877aceb06559163d1b6f2cd746';
const EXPECTED_NCSC_PROFILE_V3_SHA256 = '2bd5b337b2be19eb8c9890751a6d4dd476ca23030b1aceb0b951dd85f21d2454';

// Every work computer and server has an admin and an internet connection, so
// the three new top-weight questions offer no Not applicable answer.
const ALWAYS_APPLICABLE_OPTION_IDS = Object.freeze(STANDARD_OPTION_IDS.filter((id) => id !== 'not_applicable'));
// Strongest first. Credits follow how hard each method is to phish.
const MFA_METHOD_OPTION_IDS = Object.freeze([
    'mfa_key', 'mfa_number_matching', 'mfa_authenticator', 'mfa_push', 'mfa_text_code', 'mfa_mixed', 'mfa_none', 'unknown'
]);
const RESPONSE_OPTIONS = Object.freeze([
    option('yes', 'Yes, in place and checked', 1),
    option('partly', 'Partly in place', 0.5),
    option('ad_hoc', 'Sometimes, but not written down or checked', 0.25),
    option('no', 'No', 0),
    option('unknown', 'I don\'t know', null),
    { id: 'not_applicable', label: 'Not applicable', applicable: false, implementationFactor: null },
    option('mfa_key', 'Security key, passkey, Windows Hello for Business or certificate-based sign-in', 1),
    option('mfa_number_matching', 'App approval where you type a matching number', 0.6),
    option('mfa_authenticator', 'Code from an authenticator app', 0.5),
    option('mfa_push', 'App approval by tapping a notification', 0.4),
    option('mfa_text_code', 'Text or email code only', 0.3),
    option('mfa_mixed', 'A mix, where an important account still uses text or email codes', 0.3),
    option('mfa_none', 'No extra login step yet', 0)
]);

const ADDED_LIMITATIONS = Object.freeze([
    PLANNING_SCORE_STATEMENT,
    'Answer credits, question weights and the order of extra login methods are No Fries readings of NCSC guidance, not an official NCSC ranking. Grouping passkeys, Windows Hello for Business and certificate-based sign-in with security keys is a No Fries interpretation.',
    'The supplier-access, email-protection, endpoint-protection and internet-exposure questions are No Fries additions. They are not NCSC Minimum Cyber Security Standards or NCSC Critical Controls.',
    'The profile makes no SMB1001 claim and must not be read as an SMB1001 level or certification.'
]);

const TITLE_BY_CONTROL_ID = Object.freeze({
    'NF-NCSC-CC-PM-01': 'Provide and use a password manager',
    'NF-NCSC-CC-SV-01': 'Check sensitive requests a second way',
    'NF-NCSC-CC-NS-01': 'Protect and separate your network'
});

const NEW_CONTROLS = Object.freeze([
    { id: 'NF-NCSC-CC-SU-01', domainId: 'prevent-protect', order: 15, title: 'Limit supplier access',
        summary: 'Keep supplier access to your data and systems limited, protected by an extra login step and covered by a promise to tell you about a breach.',
        evidenceExamples: ['List of suppliers with access', 'Supplier login settings', 'Agreement with a breach-notice clause'] },
    { id: 'NF-NCSC-CC-EM-01', domainId: 'prevent-protect', order: 16, title: 'Protect your business email',
        summary: 'Make it hard for others to send email that looks like it came from you, and filter junk and phishing before it reaches people. Your provider may call the anti-spoofing settings SPF, DKIM and DMARC.',
        evidenceExamples: ['Email domain anti-spoofing settings', 'Mail filter settings', 'Confirmation from your email or IT provider'] },
    { id: 'NF-NCSC-CC-EP-01', domainId: 'detect-contain', order: 17, title: 'Detect and stop attacks on devices',
        summary: 'Run endpoint protection that can detect and stop attacks on every work computer and server, and make sure someone acts on its alerts quickly, including after hours.',
        evidenceExamples: ['Endpoint protection console showing covered devices', 'Alert response agreement with your IT provider', 'A recent alert and what was done about it'] },
    { id: 'NF-NCSC-CC-EX-01', domainId: 'prevent-protect', order: 18, title: 'Limit what is open to the internet',
        summary: 'Keep remote access behind a VPN or secure access service that needs an extra login step, and keep remote desktop, device admin pages and file shares off the open internet.',
        evidenceExamples: ['Remote access settings', 'List of services open to the internet, from your IT provider or a scan', 'Firewall rules'] }
]);

// Order, weight, control, wording and first step for each question. `hint`
// replaces the control summary where the answer needs a pointer.
const QUESTIONS = Object.freeze([
    q('NF-NCSC-MCSS-RM-01', 1, 1, 'Do you write down your main cyber risks, who owns each one, and review them with whoever runs the business at least once a year?',
        'List your top five risks with an owner, next step and review date.'),
    q('NF-NCSC-MCSS-SA-01', 1, 2, 'Do staff get short, practical advice on spotting phishing and scams, including realistic or AI-written messages, when they start and at least once a year after that, and know how to report a suspicious message straight away?',
        'Give a starter briefing, then a yearly refresher with one realistic fake-invoice example, and tell staff who to report suspicious messages to.'),
    q('NF-NCSC-MCSS-AI-01', 1, 1, 'Do you keep an up-to-date list of your important devices, software, cloud apps and business data, with a named owner for each?',
        'Write the list, name an owner for each item, and include personal devices used for work.'),
    q('NF-NCSC-MCSS-SC-01', 1, 2, 'Do you apply your provider\'s security baseline, such as Microsoft Secure Score recommendations, and track any you\'ve chosen not to apply?',
        'Ask your IT provider to go through your provider\'s security recommendations, apply the quick wins, and write down any you choose not to apply and why.',
        'If you use Google Workspace or another provider, use its own security recommendations. Answer Partly if some recommendations are applied but nobody tracks the rest.'),
    q('NF-NCSC-MCSS-PA-01', 1, 3, 'Are critical security updates installed within two days on firewalls, VPNs, remote access gateways and anything else internet-facing, or wherever a working exploit is known, and within two weeks on your other computers, phones and business systems?',
        'Turn on automatic updates, and replace or plan to retire anything that no longer gets security updates. If you have a website, ask your host or developer to confirm it is patched.',
        'Answer Partly if updates are automatic but some devices or apps are behind, or something that no longer gets security updates is still in use with a replacement date. Answer No if anything important no longer gets security updates and has no plan. If you have a website or online service, include it: ask your host or developer to confirm it is patched and checked for signs of compromise.'),
    q('NF-NCSC-MCSS-MF-01', 1, 3, 'Is an extra login step (MFA) required for email, remote access, admin accounts, finance tools and other important online services?',
        'Turn the extra login step on for these services, then review any exceptions.',
        'Answer Partly if any account can still sign in without the extra step, such as through older email apps, shared mailboxes or accounts excluded \'temporarily\'.'),
    q('NF-NCSC-MCSS-MF-01', 2, 2, 'For your most important accounts (email, banking or finance, and admin logins), what extra login method do you mainly use?',
        'Move admin and email accounts to a passkey or security key first. App approvals and codes can still be phished.',
        'Choose the weakest method still used on an important account. Text and email codes are the easiest to intercept; passkeys and security keys are the hardest.',
        MFA_METHOD_OPTION_IDS),
    q('NF-NCSC-MCSS-DU-01', 1, 1, 'Does someone get alerted to risky sign-ins, new mail forwarding rules and new MFA methods on staff accounts, act on them the same day, and keep sign-in and admin logs for at least 12 months?',
        'Ask your IT provider to send these alerts to a named person who acts the same day, and to keep sign-in and admin logs for 12 months.'),
    q('NF-NCSC-MCSS-LP-01', 1, 2, 'Do people only get the access they need for their job, and do you remove or review access when someone joins, changes role or leaves?',
        'Check access every three months, including people who have left.'),
    q('NF-NCSC-MCSS-LP-01', 2, 3, 'Do administrators use a separate admin account that is never used for email or browsing, do staff work without admin rights on their own computers, and is the number of full admins kept to two or three?',
        'Give each administrator a separate admin account, take admin rights off everyday accounts, and cut full admins to two or three.',
        'Count your IT provider\'s admin accounts too. Answer Partly if admins have separate accounts but staff still have admin rights on their own computers.',
        ALWAYS_APPLICABLE_OPTION_IDS),
    q('NF-NCSC-MCSS-DR-01', 1, 3, 'Are your important files and systems backed up automatically, with at least three copies on two kinds of storage, including one copy offsite and one copy offline or otherwise out of reach of ransomware, and is the backup system\'s admin login separate from your normal admin accounts and protected by MFA? Include Microsoft 365 or Google Workspace mail and files.',
        'Add one offline copy, or one that cannot be changed or deleted, and give the backup system its own admin login with MFA.',
        'If your only backup is in the cloud, with no offline copy and no copy in a separate account, answer Partly or Sometimes.'),
    q('NF-NCSC-MCSS-DR-01', 2, 3, 'Have you tested restoring a single important file in the last three months, and done a fuller restore of a system or mailbox in the last 12 months, finishing within the time your business needs?',
        'Restore one real file now, and put a fuller test in the diary.',
        'If you have only restored a single file, your tests are older than these windows, or a full restore took longer than the business could wait, answer Partly.'),
    q('NF-NCSC-MCSS-RP-01', 1, 2, 'Do you have a written plan for the first hours of a cyber incident, with a printed copy, saying who to call (including your IT provider, your cyber insurer\'s incident line and NCSC if needed), how you will decide whether a privacy breach must be notified and how you will work if email is down, and have you practised it in the last 12 months?',
        'Write a one-page first-hour guide, print it, and run a short practice.'),
    q('NF-NCSC-CC-PM-01', 1, 2, 'Does the business provide a password manager, protected by MFA, and do staff actually use it for unique passwords and shared logins?',
        'Move shared, admin and finance logins into the password manager first.',
        'If a password manager exists but is barely used, answer Partly.'),
    q('NF-NCSC-CC-SV-01', 1, 3, 'If someone asks you to change bank or invoice details, reset a password or change a sensitive login, do you check the request by a second method, such as a call to a known number, rather than replying to the same message?',
        'Turn on dual approval for new or changed payees, and act on your bank\'s name-match warning.'),
    q('NF-NCSC-CC-NS-01', 1, 1, 'Is office Wi-Fi protected (WPA2 or later), and is guest Wi-Fi kept separate from staff and backup access?',
        'Change the router admin login, and keep guests off staff and backup access.',
        'Answer Partly if the router still uses its default admin password. If you have no office network, choose Not applicable and say why.'),
    q('NF-NCSC-CC-SU-01', 1, 2, 'For suppliers who can see your data or systems, such as your accountant or your IT or hosting provider, do you limit what they can access, require an extra login step on those logins, including your IT provider\'s remote management tools, and have a written agreement that they will tell you promptly about a breach?',
        'List who has access, turn on the extra login step, including on your IT provider\'s remote management tools, and add a breach-notice clause.'),
    q('NF-NCSC-CC-EM-01', 1, 2, 'Is your domain\'s DMARC policy set to quarantine or reject, with SPF and DKIM passing, and does your mail service filter phishing and malicious attachments?',
        'Ask your email or IT provider to check SPF and DKIM pass, move DMARC to quarantine or reject, and switch on phishing and attachment filters.'),
    q('NF-NCSC-CC-EP-01', 1, 3, 'Do all work computers and servers run endpoint protection that can detect and stop attacks (often called EDR), and does someone, such as your IT provider, act on its alerts within hours, including after hours?',
        'Check every work computer and server shows in the endpoint protection console, and agree who answers its alerts after hours.',
        'Answer Partly if some devices are not covered, or if alerts are only looked at in business hours.',
        ALWAYS_APPLICABLE_OPTION_IDS),
    q('NF-NCSC-CC-EX-01', 1, 3, 'Is remote access only possible through a VPN or secure access service that needs MFA, with no remote desktop, device admin pages or file shares open directly to the internet?',
        'Ask your IT provider to list everything open to the internet, close what is not needed, and put the rest behind a VPN or secure access service with MFA.',
        'If you are not sure what is open to the internet, answer I don\'t know and ask your IT provider to check.',
        ALWAYS_APPLICABLE_OPTION_IDS)
]);

// Display grouping only (the three homepage topics); scoring uses the five domains.
const NCSC_PROFILE_V3_DISPLAY_TOPICS = Object.freeze([
    topic('people-access', 'People & Access', ['NF-NCSC-MCSS-RM-01-Q1', 'NF-NCSC-MCSS-SA-01-Q1', 'NF-NCSC-MCSS-MF-01-Q1', 'NF-NCSC-MCSS-MF-01-Q2',
        'NF-NCSC-MCSS-LP-01-Q1', 'NF-NCSC-MCSS-LP-01-Q2', 'NF-NCSC-CC-PM-01-Q1', 'NF-NCSC-CC-SV-01-Q1', 'NF-NCSC-CC-SU-01-Q1']),
    topic('systems-protection', 'Systems & Protection', ['NF-NCSC-MCSS-AI-01-Q1', 'NF-NCSC-MCSS-SC-01-Q1', 'NF-NCSC-MCSS-PA-01-Q1',
        'NF-NCSC-MCSS-DU-01-Q1', 'NF-NCSC-CC-NS-01-Q1', 'NF-NCSC-CC-EM-01-Q1', 'NF-NCSC-CC-EP-01-Q1', 'NF-NCSC-CC-EX-01-Q1']),
    topic('backup-recovery', 'Backup & Recovery', ['NF-NCSC-MCSS-DR-01-Q1', 'NF-NCSC-MCSS-DR-01-Q2', 'NF-NCSC-MCSS-RP-01-Q1'])
]);

const V3_SPEC = Object.freeze({ name: 'v3', version: NCSC_PROFILE_V3_VERSION, publishedAt: NCSC_PROFILE_V3_PUBLISHED_AT,
    questionCount: QUESTIONS.length, expectedSourceSha256: EXPECTED_NCSC_PROFILE_V3_SOURCE_SHA256,
    expectedSha256: EXPECTED_NCSC_PROFILE_V3_SHA256, titleByControlId: TITLE_BY_CONTROL_ID, newControls: NEW_CONTROLS,
    questions: QUESTIONS, responseOptions: RESPONSE_OPTIONS, addedLimitations: ADDED_LIMITATIONS });

let published;

function createNcscFrameworkProfileV3() {
    if (!published) published = publishNcscProfile(V3_SPEC);
    return published;
}

module.exports = {
    EXPECTED_NCSC_PROFILE_V3_SHA256,
    EXPECTED_NCSC_PROFILE_V3_SOURCE_SHA256,
    NCSC_PROFILE_V3_DISPLAY_TOPICS,
    NCSC_PROFILE_V3_VERSION,
    createNcscFrameworkProfileV3
};
