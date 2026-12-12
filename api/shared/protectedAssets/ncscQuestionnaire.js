(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('../reporting/questionnaireAnswerPack').projectAnswerPack, require('./checkHeadlines'));
    else root.NoFriesNcscQuestionnaire = factory(root.NoFriesProjectAnswerPack, root.NoFriesCheckHeadlines);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (projectAnswerPack, headlines) {
    'use strict';
    const mounted = new WeakMap();
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const PLACEHOLDER = '00000000-0000-4000-8000-000000000000';
    const LIMIT = 65536;
    const SAVE_CEILING = 127;
    // Each save uses one of an assessment's revisions. Automatic saves wait
    // for a short pause, so a burst of edits is one save, send pending answers
    // at once when the page is hidden or left or review opens, and stop early
    // enough to leave revisions for Save progress and Submit.
    const AUTOSAVE_IDLE_MS = 1500;
    // #1551: picking an answer moves on by itself after this pause; the scope defaults to everything.
    const AUTO_ADVANCE_MS = 300;
    const DEFAULT_SCOPE = 'Whole organisation: all our people, devices, places and online services.';
    // Browsers refuse keepalive requests whose bodies total more than 64 KiB.
    const KEEPALIVE_LIMIT = 60000;
    const AUTOSAVE_RESERVE = 27;
    // An automatic save whose outcome is unconfirmed (HTTP 503 or a network
    // failure) resends the identical command, with the same idempotency key
    // and expected revision, after each delay. The server returns the stored
    // result for a key it has already applied, so a resend never writes twice
    // and never uses another revision. After the last delay the person gets
    // the manual "Try the save again" panel as before.
    const AUTOSAVE_RETRY_DELAYS_MS = [1000, 3000];
    const ANSWER_GUIDANCE = {
        yes: 'All parts of this statement are in place across your declared scope.',
        partial: 'Some parts are in place, or only part of your scope is covered. Plans alone do not count.',
        no: 'None of this is in place yet, including when work is only planned.',
        unknown: 'You do not have enough information to confirm what is in place.',
        not_applicable: 'You believe this does not apply to your scope. Explain why.',
        // Scoring v2 (#399): answers used only by profile 2026-11-28.1.
        partly: 'Some parts are in place, or only part of your scope is covered. Plans alone do not count.',
        ad_hoc: 'It happens sometimes, but it is not written down, owned or checked.',
        mfa_key: 'Important accounts sign in with a passkey or a physical security key.',
        mfa_number_matching: 'You approve each sign-in in an app by typing the number shown on screen. Better than a plain tap, but not phishing-resistant.',
        mfa_push: 'You approve each sign-in by tapping a notification in an app.',
        mfa_authenticator: 'You type a code from an authenticator app.',
        mfa_text_code: 'You get a code by text message or email.',
        mfa_mixed: 'At least one important account still uses a text or email code, even if others use something stronger.',
        mfa_none: 'Important accounts do not ask for an extra login step yet.'
    };
    // Talking points for each scoring v2 question, shown beside it. They replace
    // the 14-question workshop slides, which described the accepted profile.
    // [why it matters, example answer option id, example answer, NZISM v3.9 references, further NZISM checks]
    const TALKING_POINTS = {
        'NF-NCSC-MCSS-RM-01-Q1': ['Leaders can only fund, reduce or accept a risk they can see, with someone answerable for it.', 'partly',
            'We have a short risk list with owners, but we have not reviewed it with the owner of the business this year.',
            '5.3.7.C.01; 5.3.8.C.01 (CIDs 805, 808)', 'System-specific risk, treatment decisions and residual-risk approval still need review.'],
        'NF-NCSC-MCSS-SA-01-Q1': ['Most attacks start with a convincing message, and AI now makes those messages harder to spot.', 'ad_hoc',
            'New starters get a quick talk about scams, but there is no yearly refresher and no realistic examples.',
            '9.1.5.C.01–02; 9.1.6.C.01 (CIDs 1452, 1453, 1457)', 'Check required subjects, role coverage and behaviour beyond course completion.'],
        'NF-NCSC-MCSS-AI-01-Q1': ['You can only protect, update and retire what you know you have.', 'partly',
            'Our laptop list is current, but our cloud apps and who owns our customer data are not on it.',
            '3.4.10.C.01; 13.1.9.C.01 (CIDs 442, 3829)', 'An inventory does not establish secure procurement, classification, handling or disposal.'],
        'NF-NCSC-MCSS-PA-01-Q1': ['Attackers use newly published flaws within days. The 2-day and 2-week targets close that window.', 'partly',
            'Laptops update automatically, but the office file server and an old PC that runs the label printer are months behind.',
            '12.4.4.C.01; 12.4.4.C.02 (CIDs 3448, 3449)', 'NZISM asks government agencies to apply critical patches within 2 days, for all systems. The 2-week target here is NCSC NZ guidance for other systems.'],
        'NF-NCSC-MCSS-MF-01-Q1': ['A stolen password on its own should not be enough to get into email, banking or admin tools.', 'partly',
            'Email and banking ask for a code, but our accounting software and the login used to manage our systems do not.',
            '16.7.42.C.01–03 (CIDs 7563, 6953, 7564)', 'Check enforcement, secure recovery, exclusions and phishing-resistant MFA guidance.'],
        'NF-NCSC-MCSS-MF-01-Q2': ['Text and email codes can be intercepted or phished. Number matching is better than a plain tap, but it is not phishing-resistant. Only passkeys and security keys resist real-time phishing.', 'mfa_mixed',
            'Most of us use the authenticator app, but the finance manager still gets codes by text.',
            '16.7.42.C.05–06 (CIDs 7566, 7567)', 'These cover phishing-resistant MFA. Check which accounts, especially privileged and remote access, must use it.'],
        'NF-NCSC-MCSS-DU-01-Q1': ['Someone needs to notice an attack within hours, not weeks, while it can still be contained.', 'unknown',
            'Whoever looks after our IT says they monitor things, but we do not know which alerts they get or who acts after hours.',
            '16.6.10.C.02; 23.5.12.C.01 (CIDs 2013, 7498)', 'Check retention, protected logs, time alignment, detection quality and response coverage.'],
        'NF-NCSC-MCSS-LP-01-Q1': ['If an everyday account is taken over, limited access limits the damage.', 'partly',
            'Leavers lose access on their last day, but two staff still use admin accounts for their daily email.',
            '16.4.37.C.01; 16.4.38.C.01–02 (CIDs 6842, 6846, 6847)', 'Test service accounts, emergency access, revocation, monitoring and approvals.'],
        'NF-NCSC-MCSS-DR-01-Q1': ['Ransomware often deletes or encrypts any backup it can reach. An offline or separate copy is what lets you recover.', 'partly',
            'Files sync to OneDrive and a nightly backup goes to the cloud, but there is no offline copy.',
            '6.4.5.C.01; 6.4.6.C.01 (CIDs 1120, 1123)', 'Check backup scope, protected copies and whole-service recovery, not only file backups.'],
        'NF-NCSC-MCSS-DR-01-Q2': ['A backup you have never restored is a hope, not a plan.', 'partly',
            'We restored one file last month, but have never tried restoring a whole mailbox or the accounts system.',
            '6.4.5.C.01; 6.4.6.C.01 (CIDs 1120, 1123)', 'A sampled restore leaves whole-service recovery, dependencies and continuity untested.'],
        'NF-NCSC-MCSS-RP-01-Q1': ['In the first hours, knowing who to call and what to switch off saves time, money and evidence.', 'partly',
            'We have numbers for whoever looks after our IT and our insurer, but we have never practised what we would actually do.',
            '5.1.12.C.01–02 (CIDs 708, 709)', 'Reporting duties, evidence preservation, supplier coordination and response need deeper review.'],
        'NF-NCSC-CC-PM-01-Q1': ['Unique passwords stop one leaked password unlocking everything, and shared logins stay under control.', 'partly',
            'We pay for a password manager, but the shared bank and supplier logins still live in a spreadsheet.',
            '16.1.37.C.01–02; 16.1.27.C.02 (CIDs 7558, 7559, 7542)', 'NZISM prohibits shared privileged credentials, with a break-glass exception. Using a vault alone is not enough.'],
        'NF-NCSC-CC-SV-01-Q1': ['A convincing email from a real but hacked account can make a fake payee change look routine. A call to a number you already hold catches it.', 'ad_hoc',
            'We sometimes call to check, but there is no rule, and a supplier’s bank details were changed from an email last month.',
            '16.1.36.C.01; 16.7.42.C.01–02 (CIDs 1875, 7563, 6953)', 'These cover identity and account recovery only, not payment changes.'],
        'NF-NCSC-CC-NS-01-Q1': ['If one device or guest is compromised, separation stops it reaching your important systems and backups.', 'partly',
            'Guest Wi-Fi is separate, but the router still has its factory admin password.',
            '10.8.34.C.01–02; 10.8.35.C.01 (CIDs 5815, 5816, 5820)', 'Test enforced isolation, routes, identity paths, gateways and permitted traffic.'],
        'NF-NCSC-CC-SU-01-Q1': ['Many breaches come through a supplier’s access, and you stay responsible for your data.', 'partly',
            'Whoever looks after our IT uses an extra login step for admin access, but our agreement says nothing about telling us about a breach.'],
        'NF-NCSC-CC-EM-01-Q1': ['Without anti-spoofing settings, anyone can send email that looks like it came from you to your customers and suppliers.', 'unknown',
            'We use Microsoft 365, but we do not know whether SPF, DKIM and DMARC are set up.']
    };
    // #885, #886: extra answering help for two v2 questions. Shown beside the profile's own
    // hint, so the published profile (and every stored assessment's profile digest) is unchanged.
    const V2_ANSWER_HELP = Object.freeze({
        'NF-NCSC-MCSS-RP-01-Q1': {
            text: 'A plan fits on one page: who to call (No Fries, your insurer, a lawyer and NCSC), what to switch off or disconnect first to contain the damage, and another way to reach each other if email is down. Keep a printed copy somewhere you can reach if the network is down. If personal information may be involved, the Privacy Commissioner expects to hear about a serious breach as soon as practicable, ideally within 72 hours.',
            links: [['Report an incident to NCSC', 'https://www.ncsc.govt.nz/report/'],
                ['Privacy Commissioner: NotifyUs for privacy breaches', 'https://www.privacy.org.nz/responsibilities/privacy-breaches/notify-us/']]
        },
        'NF-NCSC-MCSS-DR-01-Q1': {
            text: 'Copies in OneDrive, Dropbox or a synced folder are not backups on their own, because deleted or locked files sync too. Include Microsoft 365 or Google data and your website. Backups should be encrypted and send someone an alert if they fail.',
            links: []
        }
    });
    const NZISM_NOTE = 'Selected NZISM v3.9 starting points for government customers and suppliers. A No Fries topic mapping, not a compliance assessment.';
    const TILE_HINT = {
        yes: 'In place across your scope.', partial: 'Some parts are in place.', partly: 'Some parts are in place.',
        no: 'Planned or yet to start.', unknown: 'Not sure? You can check later.', not_applicable: 'Explain why it does not apply.',
        ad_hoc: 'Occasional and informal.', mfa_key: 'Passkey or physical key. Phishing-resistant.', mfa_number_matching: 'Match a number in an app. Not phishing-resistant.',
        mfa_push: 'Approve an app notification.', mfa_authenticator: 'Enter a code from an app.',
        mfa_text_code: 'Enter a text or email code.', mfa_mixed: 'Includes text or email codes.', mfa_none: 'No extra sign-in step.'
    };
    // Display aids only. The accepted catalogue still owns each question and
    // answer meaning; these examples neither choose an answer nor prove it.
    const QUESTION_INPUT_GUIDANCE = {
        'NF-NCSC-MCSS-RM-01-Q1': {
            consider: 'Check whether cyber risks are recorded with your other business risks, what level of risk is acceptable, who is responsible, and when risks are reviewed.',
            example: 'Cyber risks have named owners in a register, but no agreed tolerance or regular review. This matches Partial.'
        },
        'NF-NCSC-MCSS-SA-01-Q1': {
            consider: 'Think about security guidance given when people join, updates for their role, and how leaders hear about participation or results.',
            example: 'New starters receive security guidance, but there are no role-specific updates or reports to leadership. This matches Partial.'
        },
        'NF-NCSC-MCSS-AI-01-Q1': {
            consider: 'Check your lists of important devices, software, cloud services and data. Are they up to date, with a responsible owner and support or retirement status for each?',
            example: 'A current register lists hardware, software, cloud services and data, with an owner and lifecycle status for each. If it covers your full declared scope, this matches Yes.'
        },
        'NF-NCSC-MCSS-SC-01-Q1': {
            consider: 'Check whether a standard set of safer settings is applied to new systems and those already in use. When software changes, are exceptions reviewed?',
            example: 'A settings checklist is planned, but no secure settings have been applied. Plans alone match No.'
        },
        'NF-NCSC-MCSS-PA-01-Q1': {
            consider: 'Think through how updates are prioritised, obtained, tested, installed and checked. Include how a failed update is reversed and unsupported systems are retired.',
            example: 'Nobody can confirm how software updates are managed. This matches Unknown until you have enough information to answer.'
        },
        'NF-NCSC-MCSS-MF-01-Q1': {
            consider: 'Multi-factor authentication (MFA) means proving your identity in more than one way. Check that it is required for important systems, internet-facing access, administrators and relevant suppliers, and that failed attempts are reviewed.',
            example: 'Administrators must use MFA, but some important services still accept a password alone. This matches Partial.'
        },
        'NF-NCSC-MCSS-DU-01-Q1': {
            consider: 'Check whether important and internet-facing systems send useful activity records to one place, someone reviews them, and alerts lead to action.',
            example: 'Logs are collected centrally, but nobody reviews them or responds to alerts. This matches Partial.'
        },
        'NF-NCSC-MCSS-LP-01-Q1': {
            consider: 'Think about who can access each system and why. Include separate administrator accounts, access changes when people join, change roles or leave, and regular reviews.',
            example: 'Administrator accounts are separate, but access is not reviewed and leavers are removed inconsistently. This matches Partial.'
        },
        'NF-NCSC-MCSS-DR-01-Q1': {
            consider: 'Check which important systems and data are backed up, what the business needs to recover, how copies are protected, and whether sample restores have been tested.',
            example: 'Protected backups run successfully, but no sample restore has been tested. This matches Partial; a successful backup job alone does not show that recovery works.'
        },
        'NF-NCSC-MCSS-RP-01-Q1': {
            consider: 'Think about your plan for likely cyber incidents: who does what, management support, who to contact, and changes made after exercises or real incidents.',
            example: 'An incident plan names responders, but contact paths are missing and lessons from exercises are not used. This matches Partial.'
        },
        'NF-NCSC-CC-PM-01-Q1': {
            consider: 'Check whether the organisation manages a password manager, sets rules for sharing, and confirms that people use unique passwords through it.',
            example: 'A managed password tool is provided, but most people still reuse passwords. This matches Partial.'
        },
        'NF-NCSC-CC-SV-01-Q1': {
            consider: 'Think about requests to change payments, sign-in details, account recovery or sensitive data. Is the request checked through a trusted route separate from the original message?',
            example: 'Payment changes are checked using a known phone number, but password and MFA resets are not independently checked. This matches Partial.',
            notApplicable: 'Not handling payments is not enough to make this whole question Not applicable. Explain why payment or bank-detail changes, password or MFA resets, account recovery and sensitive-data changes are all outside your declared scope. If you are unsure, choose Unknown.'
        },
        'NF-NCSC-CC-AC-01-Q1': {
            consider: 'Check what prevents unapproved or risky programs, scripts, macros and files from running on systems where they could cause serious harm.',
            example: 'Nobody can confirm whether risky applications or macros are restricted. This matches Unknown until you can check what is enforced.'
        },
        'NF-NCSC-CC-NS-01-Q1': {
            consider: 'Check how guest users, everyday users, administrators, backups and important services are kept apart, so a compromised account or device cannot freely reach the others.',
            example: 'Guest Wi-Fi is separate, but everyday user devices can freely reach backup and administration systems. This matches Partial.'
        }
    };
    // Scope builder (#605): choices compose the scope statement, so the saved
    // declaration stays plain text with the same limits and validation.
    const SCOPE_CHOICES = Object.freeze({
        headcount: ['Just me', '2 to 5 people', '6 to 20 people', '21 to 50 people', '51 to 200 people', 'More than 200 people'],
        sites: ['One site', 'Two sites', '3 to 5 sites', 'More than 5 sites', 'No fixed site'],
        people: ['Owners and directors', 'Office staff', 'Site or field staff', 'Contractors', 'Volunteers'],
        devices: ['Laptops', 'Desktop computers', 'Shared office computer', 'Company phones', 'Personal phones used for work', 'Tablets', 'Till or EFTPOS', 'Servers', 'Printers and scanners', 'Cameras and smart devices'],
        services: ['Microsoft 365', 'Google Workspace', 'Xero', 'MYOB', 'Online banking', 'Website', 'Online shop', 'Booking system', 'Customer database or CRM', 'Cloud file storage'],
        excluded: ['Staff personal phones', 'Guest Wi-Fi', 'Systems another company runs', 'Home networks']
    });
    const SCOPE_GROUPS = [['people', 'Who is included'], ['devices', 'Devices'], ['services', 'Online services'], ['excluded', 'Leaving out']];
    const KEEP_CASE = /^(Microsoft|Google|Xero|MYOB|EFTPOS|CRM|Wi-Fi)/;
    function emptyScopeChoices() {
        return { headcount: '', sites: '', homeWorking: false, people: [], devices: [], services: [], excluded: [], otherServices: '' };
    }
    function listText(items) {
        // Only our own fixed choices are lower-cased; typed names keep their casing.
        const presets = [].concat(SCOPE_CHOICES.people, SCOPE_CHOICES.devices, SCOPE_CHOICES.services, SCOPE_CHOICES.excluded);
        const words = items.map(item => presets.includes(item) ? item.split(' ').map(word => KEEP_CASE.test(word) ? word : word.toLowerCase()).join(' ') : item);
        if (words.length < 2) return words.join('');
        // An item that already contains "and" gets a serial comma so the list still reads clearly.
        const last = words.some(word => word.includes(' and ')) ? ', and ' : ' and ';
        return words.slice(0, -1).join(', ') + last + words[words.length - 1];
    }
    function composeScope(choices) {
        const lines = [], services = choices.services.concat(choices.otherServices.split(',').map(item => item.trim()).filter(Boolean));
        if (choices.headcount || choices.people.length) lines.push('People: ' + [choices.headcount, choices.people.length ? listText(choices.people) : ''].filter(Boolean).join(', ') + '.');
        if (choices.devices.length) lines.push('Devices: ' + listText(choices.devices) + '.');
        if (choices.sites || choices.homeWorking) lines.push('Places: ' + [choices.sites ? choices.sites.toLowerCase() : '', choices.homeWorking ? 'people working from home' : ''].filter(Boolean).join(', plus ') + '.');
        if (services.length) lines.push('Online services: ' + listText(services) + '.');
        if (choices.excluded.length) lines.push('Not included: ' + listText(choices.excluded) + '.');
        return lines.map(line => line.charAt(0).toUpperCase() + line.slice(1)).join('\n');
    }
    function scopeSectionsDone(choices) {
        return [choices.headcount || choices.people.length, choices.devices.length, choices.sites || choices.homeWorking,
            choices.services.length || choices.otherServices.trim(), choices.excluded.length].filter(Boolean).length;
    }
    const SCOPE_DESCRIBED_BY = 'ncsc-scope-note ncsc-scope-help';
    const PROFILE_FIELDS = ['frameworkId', 'frameworkVersion', 'profileId', 'profileVersion', 'catalogueSha256', 'sourceCatalogueSha256'];
    // Scoring v2 (#399): the 16-question profile 2026-11-28.1 and the graded
    // evaluator 2026-12-05.1 (#873) that scores it. A result is checked against these
    // only when its stored profile reference equals V2_PROFILE_REF on every
    // field. Weights and credits are pinned here, as the accepted profile's are
    // below, so a payload cannot authorise different ones. Tests compare them
    // with the server profile and evaluator.
    const V2_PROFILE_REF = Object.freeze({ frameworkId: 'nz-ncsc-cyber-security-framework', frameworkVersion: 'beta-verified-2026-09-02',
        profileId: 'nz-ncsc-mcss-2025-v3-sme', profileVersion: '2026-11-28.1',
        catalogueSha256: '59e781016c6b474aeb7fb28e11ae58bc3993cc984deb0aa0beee58b56334da15',
        sourceCatalogueSha256: '9feb39b9fb3f2b1346c66d0d51c258d56a4774142564535bfa595f66f29966fa' });
    const V2_PROVENANCE = Object.freeze({ scoreContractVersion: 'PROD-003-R2', evaluatorVersion: '2026-12-05.1',
        evaluatorSourceSha256: '7beae969473d087a1ca48c105b86d7657381be3c0ce484dc1621dc4532d785d8',
        weightSetVersion: 'prod-003-r2-profile-integer-weights-graded-credit-v1',
        mappingSha256: '9877a0686a213b7777f1f135214a759505646d414d0bdd5f30a39ac8970e4663',
        weightSetSha256: '450c6183d1b58f5ef9ff3f09eff49762a3bd33784c634e16aebfd85239a75a8b',
        scoredAtomSetSha256: '00e7045f784b3be45523e5341c16016d196e94fda14f377e5e0e48e60da74f6f',
        applicabilityBasisSha256: '88793977aebd91833cd806f85505cd53b0568a6bb5e4b45e08c4d56bd906f1eb',
        evidenceSnapshotSha256: '44c075f260001b52983f4bc93ec3d2f6082b00153032826706ddcefc209d8742',
        riskContextSnapshotSha256: '1c7078ff4cf2961c9dae0c9368db7e7b06f46e7896bdd98215aa36add9ba9e30' });
    const V2_WEIGHT = Object.freeze({ 'NF-NCSC-MCSS-RM-01-Q1': 1, 'NF-NCSC-MCSS-SA-01-Q1': 2, 'NF-NCSC-MCSS-AI-01-Q1': 1,
        'NF-NCSC-MCSS-PA-01-Q1': 3, 'NF-NCSC-MCSS-MF-01-Q1': 3, 'NF-NCSC-MCSS-MF-01-Q2': 2, 'NF-NCSC-MCSS-DU-01-Q1': 1,
        'NF-NCSC-MCSS-LP-01-Q1': 2, 'NF-NCSC-MCSS-DR-01-Q1': 3, 'NF-NCSC-MCSS-DR-01-Q2': 3, 'NF-NCSC-MCSS-RP-01-Q1': 1,
        'NF-NCSC-CC-PM-01-Q1': 2, 'NF-NCSC-CC-SV-01-Q1': 3, 'NF-NCSC-CC-NS-01-Q1': 1, 'NF-NCSC-CC-SU-01-Q1': 2, 'NF-NCSC-CC-EM-01-Q1': 2 });
    // Credit in hundredths for each answer that earns a fixed credit. "I don't
    // know" and Not applicable earn none at the lower end and full at the upper.
    const V2_CREDIT = Object.freeze({ yes: 100, partly: 50, ad_hoc: 25, no: 0, mfa_key: 100, mfa_number_matching: 85,
        mfa_push: 70, mfa_authenticator: 55, mfa_text_code: 30, mfa_mixed: 30, mfa_none: 0 });
    // How each v2 answer is grouped in summaries: full credit with Yes, none with No, the rest with Partial.
    // The accepted profile's answers map to themselves.
    function answerGroup(optionId) {
        if (!Object.hasOwn(V2_CREDIT, optionId)) return optionId;
        return V2_CREDIT[optionId] === 100 ? 'yes' : V2_CREDIT[optionId] === 0 ? 'no' : 'partial';
    }
    function completedPlanAnswer(assessment, metadata, organisationId, source, action) {
        if (!assessment || !metadata || !source || action?.status !== 'completed' ||
            action.rationale?.kind !== 'implementation' || !resultModel(assessment, metadata, organisationId) ||
            assessment.assessmentId !== source.assessmentId || 'rev-' + assessment.revision !== source.assessmentRevision ||
            assessment.submission.submittedAt !== source.scoreAsOf ||
            assessment.submission.evaluation.outputSha256 !== source.evaluationOutputSha256) return null;
        const question = metadata.questions.find(row => row.id === action.itemId && row.controlId === action.controlId);
        const saved = assessment.responses.find(row => row.itemId === action.itemId);
        if (!question || !saved || answerGroup(saved.optionId) === 'yes') return null;
        const full = metadata.responseOptions.filter(option => option.applicable && question.responseOptionIds.includes(option.id) &&
            (isV2(metadata) ? answerGroup(option.id) === 'yes' : option.id === 'yes'));
        return full.length === 1 ? { question: question.smallBusiness?.question || question.prompt,
            label: full[0].label, response: { itemId: question.id, optionId: full[0].id, rationale: null } } : null;
    }
    async function completedAnswerOffer(client, profiles, organisationId, source, action, currentSelection, newId) {
        async function read() {
            if (!currentSelection()) return null;
            const { current } = await client.live({ view: 'current' });
            if (!currentSelection() || !current) return null;
            for (const metadata of profiles) {
                const match = completedPlanAnswer(current, metadata, organisationId, source, action);
                if (match) return { current, match, metadata };
            }
            return null;
        }
        const verified = await read();
        if (!verified) return null;
        let used = false;
        return { question: verified.match.question, label: verified.match.label, async apply() {
            if (used) return false;
            used = true;
            const fresh = await read();
            if (!fresh || !currentSelection() || fresh.match.response.optionId !== verified.match.response.optionId) return false;
            const assessmentId = newId();
            const receipt = await client.amend(source.assessmentId, { assessmentId, idempotencyKey: newId(),
                expectedRevision: fresh.current.revision, responses: [fresh.match.response] });
            return currentSelection() && receipt?.schemaVersion === 1 && receipt.action === 'amend' &&
                receipt.supersedesAssessmentId === source.assessmentId && receipt.assessment?.assessmentId === assessmentId &&
                !!resultModel(receipt.assessment, fresh.metadata, organisationId) && receipt.assessment.responses.some(row =>
                    row.itemId === action.itemId && row.optionId === fresh.match.response.optionId);
        } };
    }
    function isV2(metadata) { return !!metadata && profileMatches(metadata.profileRef, V2_PROFILE_REF); }
    // UX log A-019: when fewer than about half the questions are answered Yes,
    // Partial or No, the range is too wide to tell anyone anything, so it is
    // not used as the headline. Display only; scoring is unchanged.
    const enoughAnswersToEstimate = headlines.enoughAnswersToEstimate;
    // #632 and #873 Not applicable rule, worded once here (#665) for the
    // questionnaire, Results, the board summary, the sample result and the
    // organisation picture. v2 evaluator 2026-12-05.1: a claimed Not applicable
    // answer, with its reason, is left out of the score, except on the five
    // critical questions below, where it counts as not confirmed (nothing in the
    // lower figure, full weight in the upper figure). The accepted 14-question
    // profile keeps its own rule, so its results and drafts keep the old wording.
    // Tests compare V2_NA_NOT_CONFIRMED with the evaluator's list.
    const V2_NA_NOT_CONFIRMED = Object.freeze(['NF-NCSC-MCSS-PA-01-Q1', 'NF-NCSC-MCSS-MF-01-Q1', 'NF-NCSC-MCSS-DR-01-Q1',
        'NF-NCSC-MCSS-DR-01-Q2', 'NF-NCSC-CC-SV-01-Q1']);
    const NA_RULE_V2 = 'Not applicable answers, with your reason, are left out of your score, except on patching, MFA, backups, restore tests and payment checks, where Not applicable counts as not confirmed: nothing in the lower figure and full weight in the upper figure.';
    const NA_RULE_V2_CRITICAL = 'This is one of the five critical questions, so Not applicable counts as not confirmed: nothing in the lower figure and full weight in the upper figure. If it is not in place, No is the clearer answer.';
    const NA_RULE_V1 = 'Not applicable answers count as not yet met, and they stay in your result. There is no review that changes that.';
    function notApplicableRule(v2, itemId) {
        if (!v2) return NA_RULE_V1;
        return V2_NA_NOT_CONFIRMED.includes(itemId) ? NA_RULE_V2_CRITICAL : NA_RULE_V2;
    }
    // One sentence wherever a v2 result has Not applicable answers left out, and
    // (#1008) how many of them a reviewer confirmed.
    function notApplicableLeftOut(n, confirmed) {
        const reviewed = notApplicableConfirmed(n, confirmed);
        return (n === 1 ? '1 question marked not applicable, with your reason, is left out.'
            : n + ' questions marked not applicable, with your reason, are left out.') + (reviewed ? ' ' + reviewed : '');
    }
    function notApplicableConfirmed(n, confirmed) {
        if (!(confirmed > 0)) return '';
        return confirmed === n ? (n === 1 ? 'A reviewer confirmed it.' : 'A reviewer confirmed all of them.')
            : confirmed + ' of them ' + (confirmed === 1 ? 'was' : 'were') + ' confirmed by a reviewer.';
    }
    // #873: how much of the v2 question weight Not applicable answers leave out
    // or leave not confirmed. `responses` are saved { itemId, optionId } rows.
    function notApplicableWeight(responses) {
        const result = { leftOut: 0, notConfirmed: 0, leftOutQuestions: 0, notConfirmedQuestions: 0,
            total: Object.keys(V2_WEIGHT).reduce(function (sum, id) { return sum + V2_WEIGHT[id]; }, 0) };
        (Array.isArray(responses) ? responses : []).forEach(function (row) {
            if (!row || row.optionId !== 'not_applicable' || !Object.hasOwn(V2_WEIGHT, row.itemId)) return;
            const critical = V2_NA_NOT_CONFIRMED.includes(row.itemId);
            result[critical ? 'notConfirmed' : 'leftOut'] += V2_WEIGHT[row.itemId];
            result[critical ? 'notConfirmedQuestions' : 'leftOutQuestions'] += 1;
        });
        return result;
    }
    // "3 of 32 weight left out as not applicable; 3 of 32 weight not confirmed
    // (not applicable on a critical question)." Empty when there is neither.
    function notApplicableWeightNote(weight) {
        if (!weight) return '';
        const parts = [];
        if (weight.leftOut) parts.push(weight.leftOut + ' of ' + weight.total + ' weight left out as not applicable');
        if (weight.notConfirmed) parts.push(weight.notConfirmed + ' of ' + weight.total + ' weight not confirmed (not applicable on a critical question)');
        if (!parts.length) return '';
        const sentence = parts.join('; ') + '.';
        return sentence.charAt(0).toUpperCase() + sentence.slice(1);
    }
    function equal(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
    function profileMatches(value, expected) {
        if (!value || typeof value !== 'object' || Array.isArray(value) || Reflect.ownKeys(value).length !== PROFILE_FIELDS.length) return false;
        return PROFILE_FIELDS.every(function (key) {
            const field = Object.getOwnPropertyDescriptor(value, key);
            return field && field.enumerable === true && Object.prototype.hasOwnProperty.call(field, 'value') && field.value === expected[key];
        });
    }
    function copy(value) { return JSON.parse(JSON.stringify(value)); }
    function textProblem(value) {
        if (typeof value !== 'string' || !value.trim()) return 'blank';
        if (value.length > 4000) return 'length';
        for (let i = 0; i < value.length; i += 1) {
            const unit = value.charCodeAt(i);
            if (unit === 0 || unit >= 0xdc00 && unit <= 0xdfff) return 'character';
            if (unit >= 0xd800 && unit <= 0xdbff) {
                const next = value.charCodeAt(++i);
                if (!(next >= 0xdc00 && next <= 0xdfff)) return 'character';
            }
        }
        return null;
    }
    function validText(value) { return textProblem(value) === null; }
    function textError(value, scope) {
        const problem = textProblem(value), label = scope ? 'scope' : 'explanation';
        if (problem === 'blank') return scope ? 'Enter the assessment scope.' : 'Explain why this does not apply.';
        if (problem === 'length') return 'Shorten the ' + label + ' to 4,000 characters or fewer. Some emoji count as two.';
        return 'Re-enter the ' + label + ' to remove an unsupported character.';
    }
    function answer(response) {
        return { itemId: response.itemId, optionId: response.optionId, rationale: response.rationale === null ? null : { text: response.rationale.text } };
    }
    function localDate(value) {
        return new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Auckland' }).format(new Date(value)) + ' NZ time';
    }
    // Plain-text summary of a submitted assessment for an IT provider. The
    // results view and the Overview share it, so both copy the same text.
    // Grouped by answer (No, Partial, Unknown, Not applicable), not by risk.
    // gaps (optional): the ranked top gaps shown on screen. Gaps listed there
    // lead the summary in that order, so the IT-provider copy matches (#441).
    // consultant (#661): a consultant's client copy offers no No Fries help lines.
    function providerSummary(assessment, metadata, gaps, consultant) {
        const ranked = new Map((Array.isArray(gaps) ? gaps : []).map(function (gap, index) { return [gap.itemId, index]; }));
        const rank = function (id) { return ranked.has(id) ? ranked.get(id) : Infinity; };
        const labels = new Map(metadata.responseOptions.map(function (item) { return [item.id, item.label]; }));
        const optionOf = function (id) { const response = assessment.responses.find(function (item) { return item.itemId === id; }); return response ? response.optionId : null; };
        const items = [];
        // Accepted profile: gaps (No and Partial) follow the same order as "Your
        // top three gaps": priority tier, then No before Partial, then question
        // order (#441 M1-12, M1-13). Scoring v2 ranks by saved weight, which is
        // not in the metadata, so v2 keeps grouping by answer (No, then Partial).
        // Answers to check follow, Unknown then Not applicable.
        const v2 = isV2(metadata);
        const gapQuestions = metadata.questions.map(function (question, position) { return { question: question, position: position, group: answerGroup(optionOf(question.id)) }; })
            .filter(function (entry) { return Object.hasOwn(GAP_RANK, entry.group); })
            .sort(function (a, b) { return (rank(a.question.id) - rank(b.question.id) || 0) || (v2 ? 0 : gapTier(a.question.id) - gapTier(b.question.id)) || GAP_RANK[a.group] - GAP_RANK[b.group] || a.position - b.position; });
        [['gap', gapQuestions], ['unknown'], ['not_applicable']].forEach(function (pass) {
            const entries = pass[1] || metadata.questions.filter(function (question) { return answerGroup(optionOf(question.id)) === pass[0]; })
                .map(function (question) { return { question: question, group: pass[0] }; });
            entries.forEach(function (entry) {
                const question = entry.question, optionId = entry.group;
                const control = metadata.controls.find(function (item) { return item.id === question.controlId; });
                const action = optionId === 'unknown' ? (consultant ? 'Not sure? Check what is in place.' : 'Not sure? No Fries can check what is in place with you.') : optionId === 'not_applicable' ? (consultant ? 'Not sure this applies? Confirm it before relying on it.' : 'Not sure this applies? No Fries can confirm it with you.') : methodQuestionStep(metadata, question.id, optionOf(question.id)) || question.smallBusiness && question.smallBusiness.checks.join(' ') || question.guidance && question.guidance.startingActions && question.guidance.startingActions[0] || (consultant ? 'Agree the next improvement.' : 'Talk to No Fries about the next improvement.');
                const ownerStart = ['no', 'partial'].includes(optionId) && /^NF-NCSC-MCSS-(RM|SA|AI|RP)-01-Q1$|^NF-NCSC-CC-SV-01-Q1$/.test(question.id);
                const targets = optionId === 'not_applicable' ? '' : patchingTargets(metadata, question.id);
                items.push({ itemId: question.id, title: (control ? control.title : question.prompt) + ' — ' + labels.get(optionOf(question.id)), action: action + (targets ? ' ' + targets : ''),
                    owner: ownerStart ? 'You can start this with your team.' : '' });
            });
        });
        const lines = ['Cyber security assessment', 'Scope: ' + assessment.scopePopulation.description, 'Submitted: ' + localDate(assessment.submission.submittedAt), 'Self-assessment, not certification.'];
        return { items: items, text: lines.concat(items.map(function (item) { return item.title + ': ' + (item.owner ? item.owner + ' ' : '') + item.action; })).join('\n') };
    }
    // Plain-text summary of a submitted assessment for a board or insurer
    // (#441): what is in place, partly in place, not in place and not yet
    // known, by control, in the customer's own words. Self-reported, so it
    // says so, and the next-step line is left for the customer to fill in.
    // gaps: the ranked top gaps shown on screen (#441 M1-13). The board summary
    // opens with them, in the same order, before the answers grouped by status.
    // #733: the earlier submitted assessment on the same questions, if the
    // caller could load it. Returns null for anything that is not one.
    function earlierSubmission(assessment, previous) {
        if (!previous || !Array.isArray(previous.responses) || !previous.submission || !previous.submission.submittedAt ||
            previous.assessmentId === assessment.assessmentId || !profileMatches(previous.profileRef, assessment.profileRef) ||
            !(Date.parse(previous.submission.submittedAt) < Date.parse(assessment.submission.submittedAt))) return null;
        return previous;
    }
    // #696: scoring v2 has controls with two questions (backups and restore
    // tests; MFA coverage and method). A bare control title then appears twice,
    // under two different answers. Name the part each question covers; an
    // unknown two-question control falls back to its question number.
    const QUESTION_ASPECT = Object.freeze({
        'NF-NCSC-MCSS-MF-01-Q1': 'coverage', 'NF-NCSC-MCSS-MF-01-Q2': 'method',
        'NF-NCSC-MCSS-DR-01-Q1': 'backups', 'NF-NCSC-MCSS-DR-01-Q2': 'restore tests'
    });
    function questionTitle(metadata, question, base) {
        const siblings = metadata.questions.filter(function (item) { return item.controlId === question.controlId; });
        if (siblings.length < 2) return base;
        return base + ': ' + (QUESTION_ASPECT[question.id] || 'question ' + (siblings.indexOf(question) + 1));
    }
    function splitQuestionTitles(metadata) {
        const names = {};
        for (const question of metadata.questions) {
            if (!Object.hasOwn(QUESTION_ASPECT, question.id)) continue;
            const control = metadata.controls.find(item => item.id === question.controlId);
            if (!control) continue;
            const title = questionTitle(metadata, question, control.title);
            if (title !== control.title) names[question.id] = title;
        }
        return names;
    }
    function implementationExplanation(v2) {
        return 'The lower figure is what you reported as in place. The higher figure shows what could be in place if ' +
            (v2 ? 'answers marked I don\'t know' : 'Unknown and Not applicable answers') + ' turn out to be in place.';
    }
    const MFA_COVERAGE = 'NF-NCSC-MCSS-MF-01-Q1', MFA_METHOD = 'NF-NCSC-MCSS-MF-01-Q2';
    function methodLabel(metadata, optionId) {
        const method = isV2(metadata) && metadata.questions.find(q => q.id === MFA_METHOD);
        const option = method && Array.isArray(method.responseOptionIds) && method.responseOptionIds.includes(optionId)
            && Array.isArray(metadata.responseOptions) && metadata.responseOptions.find(o => o.id === optionId);
        return option && option.id.startsWith('mfa_') ? option.label : '';
    }
    function methodAdvice(optionId) {
        if (['mfa_text_code', 'mfa_mixed'].includes(optionId)) return 'Move those accounts off text or email codes to an app with number matching, a passkey or a security key.';
        if (optionId === 'mfa_push') return 'Replace tap-only approvals with number matching, a passkey or a security key.';
        return '';
    }
    // #899: the login-method question's own next step follows the method chosen, so
    // nobody who uses an app is told to move off text or email codes. Key is full credit.
    function methodStep(optionId) {
        if (optionId === 'mfa_none') return 'Turn on an extra login step for those accounts, using an app, passkey or security key rather than text or email codes.';
        if (['mfa_authenticator', 'mfa_number_matching'].includes(optionId)) return 'Where the service allows it, move those accounts to a passkey or security key, starting with email and admin logins.';
        return methodAdvice(optionId);
    }
    function methodQuestionStep(metadata, questionId, optionId) {
        return isV2(metadata) && questionId === MFA_METHOD ? methodStep(optionId) : '';
    }
    // #872: NCSC NZ patching targets, shown wherever v2 asks someone to act on patching.
    const PATCHING = 'NF-NCSC-MCSS-PA-01-Q1';
    const PATCHING_TARGETS = 'Install critical fixes within 2 days for anything reachable from the internet or already being attacked, and within 2 weeks for everything else.';
    function patchingTargets(metadata, questionId) {
        return isV2(metadata) && questionId === PATCHING ? PATCHING_TARGETS : '';
    }
    function boardGap(gap) {
        return gap.title + ' (your answer: ' + gap.answer + (gap.methodLabel ? '; weakest method: ' + gap.methodLabel : '') + ')';
    }
    // identity (#655): optional { organisationName, preparedBy } for the lines under the title.
    const BOARD_NEXT_GAP = 'Agree who will take the first gap and by when. Record the owner and due date in the Improvement Plan.';
    const BOARD_NEXT_NONE = 'Agree when to repeat the check and review any answers still to confirm.';
    function boardSummary(assessment, metadata, gaps, previousInput, identity) {
        const optionOf = function (id) { const response = assessment.responses.find(function (item) { return item.itemId === id; }); return response ? response.optionId : null; };
        const previous = earlierSubmission(assessment, previousInput);
        // #887: "Sometimes, but not written down or checked" is its own group, not "Partly in place".
        const groups = [['yes', 'In place'], ['partial', 'Partly in place'], ['ad_hoc', 'Done sometimes, not written down or checked'], ['no', 'Not in place yet'], ['unknown', 'Not yet confirmed'], ['not_applicable', isV2(metadata) ? 'Marked not applicable' : 'Marked not applicable (to be confirmed)']];
        const boardGroup = function (optionId) { return optionId === 'ad_hoc' ? 'ad_hoc' : answerGroup(optionId); };
        const answerGroups = []; let changedAnswers = [];
        const who = identity && typeof identity === 'object' ? identity : {};
        const lines = ['Cyber security position: summary for the board or insurer',
            ...(typeof who.organisationName === 'string' && who.organisationName ? ['Organisation: ' + who.organisationName] : []),
            ...(typeof who.preparedBy === 'string' && who.preparedBy ? ['Prepared by: ' + who.preparedBy] : []),
            ...(typeof assessment.assessmentId === 'string' && assessment.assessmentId ? ['Assessment reference: ' + assessment.assessmentId.slice(0, 8)] : []),
            'Scope: ' + assessment.scopePopulation.description,
            (who.liveAssessmentAvailable === true ? 'Answers as at ' : 'Assessed: ') + localDate(assessment.submission.submittedAt),
            ...(previous ? ['This summary updates and supersedes the summary assessed ' + localDate(previous.submission.submittedAt) + '.'] : []),
            'Basis: self-assessment using the No Fries questionnaire adapted from New Zealand NCSC guidance. Not certification or independent assurance.'];
        if (Array.isArray(gaps) && gaps.length) lines.push('', 'What needs attention first:', ...gaps.map(function (gap, index) { return (index + 1) + '. ' + boardGap(gap); }));
        if (previous) {
            // The answers that moved, in question order, by plain title (#733).
            const label = function (optionId) { const option = (metadata.responseOptions || []).find(function (item) { return item.id === optionId; }); return option ? option.label : 'Not answered'; };
            const earlierOf = function (id) { const response = previous.responses.find(function (item) { return item.itemId === id; }); return response ? response.optionId : null; };
            const changes = metadata.questions.filter(function (question) { return earlierOf(question.id) !== optionOf(question.id); }).map(function (question) {
                const control = metadata.controls.find(function (item) { return item.id === question.controlId; });
                const title = questionTitle(metadata, question, (control ? control.title : question.prompt).replace(/^No Fries Critical Control extension — /, ''));
                return '- ' + title + ': ' + label(earlierOf(question.id)) + ' → ' + label(optionOf(question.id));
            });
            changedAnswers = changes.map(line => line.slice(2));
            lines.push('', 'Changes since the previous assessment:', ...(changes.length ? changes : ['- No answers changed.']));
        }
        groups.forEach(function (group) {
            const titles = [];
            metadata.questions.filter(function (question) { return boardGroup(optionOf(question.id)) === group[0]; }).forEach(function (question) {
                const control = metadata.controls.find(function (item) { return item.id === question.controlId; });
                // Plain titles for a board: drop the internal extension prefix.
                const title = questionTitle(metadata, question, (control ? control.title : question.prompt).replace(/^No Fries Critical Control extension — /, ''));
                if (titles.indexOf(title) === -1) titles.push(title);
            });
            if (titles.length) answerGroups.push({ label: group[1], titles });
            if (titles.length) lines.push('', group[1] + ':', ...titles.map(function (title) { return '- ' + title; }));
        });
        // #873: how much weight Not applicable answers leave out or leave not confirmed, and the rule.
        const naWeightNote = isV2(metadata) ? notApplicableWeightNote(notApplicableWeight(assessment.responses)) : '';
        if (naWeightNote) lines.push('', 'Not applicable answers: ' + naWeightNote + ' ' + NA_RULE_V2);
        // #1529: never a blank line to fill in; the same next step the board paper shows.
        lines.push('', 'Next steps: ' + (Array.isArray(gaps) && gaps.length ? BOARD_NEXT_GAP : BOARD_NEXT_NONE));
        return { text: lines.join('\n'), answerGroups, changedAnswers };
    }
    // Read-only suggestions for the current catalogue, never evidence or scores.
    // For v1, narrower questions cannot inherit a broader Partial answer. For
    // v2, report the actual question and its saved label, not its scoring credit.
    function questionnaireAnswers(assessment, metadata) {
        const title = 'Answers for your insurer or customer questionnaire';
        const footer = 'Self-assessment, not certification. Check these answers before you submit.';
        const v2 = isV2(metadata);
        const supported = assessment.status === 'submitted' && profileMatches(assessment.profileRef, metadata.profileRef) &&
            (v2 || metadata.profileRef.catalogueSha256 === '32c3f8d154ffe2be9b1270f8fa1234427a05cdea96b231588cce0b147e7d5375');
        const definitions = [
            ['mfa', 'Is multi-factor authentication (MFA) required for business email and remote access?', 'NF-NCSC-MCSS-MF-01-Q1', false,
                'Require MFA for business email and every remote-access route, and check for exceptions.',
                'Ask IT for an MFA coverage report that includes exceptions for email and remote access.'],
            ['backup-storage', 'Do you keep an offline or immutable backup copy (one that cannot be changed or deleted)?', null, false,
                'Keep a backup copy offline or locked against changes and deletion, and confirm how it is protected.',
                'Ask the backup owner for the settings showing whether a copy is offline or locked against changes and deletion.'],
            ['restore-tests', 'Have you tested restoring important systems and files from backup?', 'NF-NCSC-MCSS-DR-01-Q1', false,
                'Restore samples of important systems and files, and record the results and recovery time.',
                'Check the last restore test record for what was recovered, the result and the time taken.'],
            ['patch-speed', 'Are urgent security updates installed within the deadline your insurer or customer asks for?', null, false,
                'Confirm the required deadline, install urgent fixes within it, and keep dated installation records.',
                'Get the installation dates from your patch report and compare them with the requested deadline.'],
            ['endpoint', 'Are work devices covered by endpoint protection and endpoint detection and response (EDR)?', null, false,
                'Confirm protection and EDR coverage for work devices, with someone responsible for responding to alerts.',
                'Ask IT for the device list showing which work devices have endpoint protection and EDR.'],
            ['training', 'Do staff receive ongoing guidance on spotting and reporting phishing and scams?', 'NF-NCSC-MCSS-SA-01-Q1', false,
                'Give staff practical phishing guidance when they start and refresh it, keeping completion records.',
                'Ask the training organiser for completion records covering phishing induction and refreshers.'],
            ['incident-plan', 'Do you have an incident response plan with named roles, contacts, management support and lessons from practice or incidents?', 'NF-NCSC-MCSS-RP-01-Q1', true,
                'Write down the response plan, agree roles and contacts, practise it and record improvements.',
                'Ask the incident lead for the current response plan and notes from the last exercise or incident.'],
            ['admin-rights', 'Is access limited to job needs, with separate admin accounts and checks when people join, change roles or leave?', 'NF-NCSC-MCSS-LP-01-Q1', true,
                'Limit access to job needs, separate admin accounts, and regularly review access and staff changes.',
                'Ask whoever manages accounts for the latest access review showing who has admin rights and why.'],
            ['payment-checks', 'Are payment and bank-detail changes checked through a trusted route separate from the original request?', 'NF-NCSC-CC-SV-01-Q1', false,
                'Check payment and bank-detail changes using a known phone number or another trusted, separate route.',
                'Ask accounts for a payment-change record showing the call to a known number or another independent check.']
        ];
        if (v2) definitions.push(
            // #702: every v2 answer reaches the pack, including the asset list.
            ['assets', '', 'NF-NCSC-MCSS-AI-01-Q1', true, '', 'Ask IT for the current list of important devices, software, cloud apps and data, with owners.'],
            ['supplier-access', '', 'NF-NCSC-CC-SU-01-Q1', true, '', 'Get the supplier access list, sign-in settings and written breach-notification terms.'],
            ['email-protection', '', 'NF-NCSC-CC-EM-01-Q1', true, '', 'Ask No Fries for help checking the domain protection and phishing filter settings.']
        );
        const items = definitions.map(function ([id, question, source, allowPartial, action, evidence]) {
            if (v2 && id === 'backup-storage') source = 'NF-NCSC-MCSS-DR-01-Q1';
            if (v2 && id === 'restore-tests') source = 'NF-NCSC-MCSS-DR-01-Q2';
            // #702: v2 asks whether systems are kept up to date, not the insurer's
            // deadline; answer from it and say the deadline still needs confirming.
            const deadline = v2 && id === 'patch-speed';
            if (deadline) source = 'NF-NCSC-MCSS-PA-01-Q1';
            const sourceQuestion = source && metadata.questions.find(item => item.id === source);
            if (v2 && sourceQuestion && !deadline) {
                question = sourceQuestion.prompt;
                action = sourceQuestion.guidance.startingActions[0];
                allowPartial = true;
            }
            const responses = supported && sourceQuestion
                ? assessment.responses.filter(item => item.itemId === source) : [];
            const saved = responses.length === 1 ? responses[0].optionId : null;
            const option = v2 ? (sourceQuestion && sourceQuestion.responseOptionIds.includes(saved)
                ? ({ partly: 'partial', ad_hoc: 'partial' }[saved] || saved) : null) : saved;
            if (deadline) allowPartial = true;
            const notCovered = v2 && !source;
            const unknown = v2 && option === 'unknown';
            const answer = option === 'yes' ? 'Yes' : option === 'no' ? 'No' : option === 'partial' && allowPartial ? 'Partly'
                : notCovered ? 'Not covered by this check' : unknown ? 'Not confirmed' : v2 && option === 'not_applicable' ? 'Marked not applicable' : 'Not answered';
            const savedLabel = v2 && saved && metadata.responseOptions.find(item => item.id === saved);
            const basis = notCovered ? 'This check does not ask about this. Confirm it before answering.'
                : deadline && savedLabel ? 'From your answer to the patching question (critical updates within 2 days on anything internet-facing, 2 weeks elsewhere): ' + savedLabel.label + '. Check this meets the deadline on this form.'
                : unknown ? 'Your saved answer: I don\'t know. Confirm this before answering.'
                : !source ? 'This assessment does not ask for this detail.'
                : option === 'partial' && !allowPartial ? 'The broader answer is Partial; it does not confirm this specific detail.'
                : option === 'not_applicable' ? 'Marked Not applicable in the assessment; this is not confirmation of the control.'
                : answer === 'Not answered' ? 'The saved answers do not confirm this detail.'
                : v2 ? 'Your saved answer: ' + metadata.responseOptions.find(item => item.id === saved).label + '.'
                : 'Based on your saved ' + (option === 'partial' ? 'Partial' : answer) + ' answer; check the exact coverage before using it.';
            const methods = supported && id === 'mfa' ? assessment.responses.filter(r => r.itemId === MFA_METHOD) : [];
            const label = methods.length === 1 && methodLabel(metadata, methods[0].optionId);
            return { id: id, question: question, answer: answer, basis: basis + (label ? ' Weakest method: ' + label + '.' : ''), action: (answer === 'Yes' ? 'What good looks like: ' : 'Do this first: ') + action,
                // Usability review 12 Dec: a first step is not the whole answer, so it is not labelled "To answer Yes".
                evidence: answer === 'Yes' ? '' : 'What to keep as proof: ' + evidence };
        });
        const scope = 'Scope: ' + assessment.scopePopulation.description;
        // v2 copies the answers only; the first step and proof stay on screen (#702).
        const lines = [title, scope, ...items.map(item => item.question + '\nSuggested answer: ' + item.answer + '\n' + item.basis +
            (v2 ? '' : '\n' + item.action + (item.evidence ? '\n' + item.evidence : ''))), footer];
        return { title: title, scope: scope, items: items, footer: footer, text: lines.join('\n\n') };
    }
    // Only these two published profiles have answer-pack mappings.
    const V1_PACK_REF = Object.freeze({ ...V2_PROFILE_REF, profileVersion: '2026-09-02.1',
        catalogueSha256: '32c3f8d154ffe2be9b1270f8fa1234427a05cdea96b231588cce0b147e7d5375',
        sourceCatalogueSha256: '26ccecee78ade16607e5e8c194d585dc47c7921f2eea54b2c76776e0d961b6ee' });
    function submittedAnswerPack(assessment, metadata) {
        const version = isV2(metadata) ? 2 : profileMatches(metadata.profileRef, V1_PACK_REF) ? 1 : 0;
        if (!version || !profileMatches(assessment.profileRef, metadata.profileRef) || !projectAnswerPack) return null;
        const pack = projectAnswerPack(assessment, metadata, version, metadata.attribution);
        return pack.supported ? pack : null;
    }
    // Copies with the clipboard when the browser allows it; otherwise selects
    // the read-only text so the person can copy it themselves.
    function copySummary(win, input, status, revealInput) {
        const clipboard = win && win.navigator && win.navigator.clipboard;
        const fallback = function () { if (revealInput) revealInput(); input.focus(); if (typeof input.select === 'function') input.select(); status.textContent = 'Summary selected. Press Ctrl+C or Cmd+C to copy it.'; };
        if (!clipboard || typeof clipboard.writeText !== 'function') { fallback(); return; }
        Promise.resolve(clipboard.writeText(input.value)).then(function () { status.textContent = 'Summary copied.'; }, fallback);
    }
    // The first check consumes only the display hint. Results still use the
    // separate enquiry tag, which can also carry other campaigns.
    function checkReminder(win, consume = false) {
        const key = 'nofries-check-reminder';
        try {
            const store = win.sessionStorage;
            const raw = store.getItem(key);
            if (!raw) return '';
            const match = /^(board|scam):(\d{13})$/.exec(raw);
            const age = match ? Date.now() - Number(match[2]) : -1;
            if (age < 0 || age >= 3600000) { store.removeItem(key); return ''; }
            if (consume) store.removeItem(key);
            return match[1] === 'board'
                ? 'Finish the check to get a one-page summary for your board.'
                : 'If bank details change, call your supplier on a number you already know before paying.';
        } catch (_) { /* Blocked storage leaves the usual check. */ }
        return '';
    }
    // Read only the existing canonical source/medium/campaign tag in this tab.
    // Do not capture URL tags, normalise new values, persist or forward attribution.
    function resultsCampaign(win) {
        try {
            const tag = win.sessionStorage.getItem('nofries-enquiry-campaign');
            const match = typeof tag === 'string' && /^[a-z0-9._-]{1,40}\/[a-z0-9._-]{0,40}\/(insurance|supplier|board|scam)$/.exec(tag);
            return match ? match[1] : '';
        } catch (_) { return ''; }
    }
    // Shared with Overview so campaign presentation keeps the same copy, print,
    // enquiry availability and representative-details controls.
    // previous (#733): the earlier submitted assessment, or a promise of it.
    // The summary shows at once and gains the supersedes lines when it arrives.
    // preparedBy (#655): { name, role } saved under "Add your details", when the host has it.
    function boardSummaryBlock(node, button, win, detail, metadata, inputId, status, boardBlock = node('div', 'picture-board-summary'), addPlanControls, gaps, previous, organisationName, score, preparedBy, liveAssessmentAvailable = false) {
        const boardLabel = node('label', '', 'Board or insurer summary');
        const board = node('textarea', 'ncsc-textarea'); board.id = inputId; boardLabel.htmlFor = board.id;
        board.readOnly = true; board.rows = 8;
        const preview = node('details', 'board-paper-preview');
        const paper = node('article', 'board-paper picture-board-print');
        preview.append(node('summary', '', 'Preview board report'), paper);
        let earlier = earlierSubmission(detail, previous && typeof previous.then !== 'function' ? previous : null);
        let progress = [], progressMessage = '';
        const author = preparedBy && typeof preparedBy.name === 'string' && preparedBy.name.trim() && typeof preparedBy.role === 'string' && preparedBy.role.trim()
            ? preparedBy.name.trim() + ', ' + preparedBy.role.trim() : '';
        const reference = 'Assessment reference: ' + detail.assessmentId.slice(0, 8);
        const [lowWhole, highWhole] = [score && score.lowerDisplay, score && score.upperDisplay].map(headlines.wholePercent);
        const reported = enoughAnswersToEstimate(score) && lowWhole !== null ? 'Reported in place: ' + lowWhole + '% (' + headlines.scoreBand(lowWhole).label + ')' +
            (highWhole > lowWhole ? ', up to ' + highWhole + '% if outstanding answers are confirmed.' : '.') : '';
        function render() {
            const model = boardSummary(detail, metadata, gaps, earlier);
            // #655: the copied text carries the same organisation, author and reference as the paper,
            // and the general "Next steps" line gives way to the plan's progress when there is one.
            const lines = boardSummary(detail, metadata, gaps, earlier, { organisationName, preparedBy: author, liveAssessmentAvailable }).text.split('\n');
            // The plan's progress, or a progress message, replaces the general next step.
            if ((progress.length || progressMessage) && /^Next steps: /.test(lines[lines.length - 1])) lines.pop();
            board.value = lines.join('\n');
            const header = node('header');
            header.append(node('p', 'eyebrow', 'No Fries'), node('h1', '', 'Cyber security summary for the board'));
            if (organisationName) header.append(node('strong', '', organisationName));
            const assessed = node('time', '', (liveAssessmentAvailable === true ? 'Answers as at ' : 'Assessment date: ') + localDate(detail.submission.submittedAt));
            assessed.setAttribute('datetime', detail.submission.submittedAt); header.append(assessed);
            const ranked = node('ol');
            (gaps || []).forEach(gap => ranked.append(node('li', '', boardGap(gap))));
            paper.replaceChildren(header, node('h2', '', 'What needs attention first'),
                ranked.children.length ? ranked : node('p', '', 'No priority gaps identified in this result.'));
            if (reported) paper.append(node('p', '', reported));
            paper.append(node('p', '', 'Scope: ' + detail.scopePopulation.description));
            if (earlier) {
                paper.append(node('h2', '', 'Changes since the previous assessment'),
                    node('p', '', 'This replaces the summary assessed ' + localDate(earlier.submission.submittedAt) + '.'),
                    node('p', '', model.changedAnswers.length ? model.changedAnswers.join('; ') : 'No answers changed.'));
            }
            paper.append(node('h2', '', 'Reported answers'));
            const groups = node('dl');
            model.answerGroups.forEach(group => groups.append(node('dt', '', group.label), node('dd', '', group.titles.join('; '))));
            paper.append(groups, node('h2', '', 'Next steps'));
            if (progress.length) {
                board.value += '\nProgress on this plan (submitted answers unchanged):';
                for (const status of ['Completed', 'In progress', 'Blocked', 'Open', 'Status unavailable']) {
                    const rows = progress.filter(row => row.status === status);
                    if (!rows.length) continue;
                    const heading = status + ' (' + rows.length + ')';
                    const list = node('ul');
                    list.setAttribute('aria-label', heading);
                    board.value += '\n' + heading;
                    for (const row of rows) {
                        const item = node('li'), fields = node('dl', 'dashboard-facts');
                        fields.append(node('dt', '', 'Owner'), node('dd', '', row.owner),
                            node('dt', '', 'Due'), node('dd', '', row.due));
                        item.append(node('strong', '', row.title), fields); list.append(item);
                        board.value += '\n' + row.title + ' — Owner: ' + row.owner + ' · Due: ' + row.due;
                    }
                    paper.append(node('h3', '', heading), list);
                }
            } else {
                if (progressMessage) board.value += '\n' + progressMessage;
                paper.append(node('p', 'board-paper-next', progressMessage || (ranked.children.length
                    ? BOARD_NEXT_GAP : BOARD_NEXT_NONE)));
            }
            const footer = node('footer');
            footer.append(node('p', '', 'Source: self-assessment using the No Fries questionnaire adapted from New Zealand NCSC guidance. Not certification or independent assurance.'),
                node('p', '', reference + '. ' + (author ? 'Prepared by: ' + author + '.' : 'Author and role are not available in this report.')));
            paper.append(footer);
        }
        render();
        if (previous && typeof previous.then === 'function') previous.then(function (value) {
            if (earlierSubmission(detail, value)) { earlier = value; render(); }
        }, function () { /* No earlier result: retain the current report. */ });
        // The Results shortcut opens the paper. Overview owns its separate handoff layout.
        const manualCopy = inputId === 'ncsc-board-summary' ? node('div') : null;
        // #1097: Overview shows the paper report first; the plain text is one click away.
        const plainText = manualCopy ? null : node('details', 'board-plain-text');
        if (manualCopy) {
            manualCopy.hidden = true;
            manualCopy.append(boardLabel, board);
            boardBlock.append(manualCopy);
        } else {
            preview.open = true;
            plainText.append(node('summary', '', 'Show as plain text'), boardLabel, board);
            boardBlock.append(preview, plainText);
        }
        const boardCopy = button('Copy board summary', () => {
            if (manualCopy) manualCopy.hidden = true;
            copySummary(win, board, status, manualCopy ? () => { manualCopy.hidden = false; } : () => { plainText.open = true; });
        });
        boardCopy.classList.add('dashboard-button-secondary');
        const boardPrint = win && typeof win.print === 'function' ? button('Print board summary', () => {
            const wasOpen = preview.open;
            preview.open = true;
            try { printOnly(win, paper); } finally { preview.open = wasOpen; }
        }) : null;
        if (addPlanControls) addPlanControls(board, (rows, message = '') => { progress = rows; progressMessage = message; render(); }, boardCopy, boardPrint);
        boardBlock.append(boardCopy);
        if (boardPrint) { boardPrint.classList.add('dashboard-button-secondary'); boardBlock.append(boardPrint); }
        if (manualCopy) boardBlock.append(preview);
        return boardBlock;
    }
    // "Your top three gaps": display-only over a result the validator already
    // accepted. No re-scoring and no model call. Fixed rule:
    //   1. A gap is a question saved as "no" (not in place) or "partial".
    //      Unknown and not-applicable answers are unresolved, not gaps.
    //   2. Higher existing profile weight first (the accepted profile weights
    //      every question 1, so this does not reorder today).
    //   3. Fixed priority tier (GAP_TIER): the controls that stop the most
    //      common attacks on NZ organisations (account takeover, ransomware,
    //      invoice fraud) first. Display order only; scores are unchanged.
    //   4. "no" before "partial", matching the saved credit (0 before 1).
    //   5. Then accepted profile question order.
    const GAP_LIMIT = 3;
    // Tier 1: MFA, patching, data recovery, sensitive-request (payment change) checks.
    // Tier 2: least privilege, password manager, awareness, secure configuration.
    // Anything else, including future questions, is tier 3.
    const GAP_TIER = Object.freeze({ MF: 1, PA: 1, DR: 1, SV: 1, LP: 2, PM: 2, SA: 2, SC: 2 });
    const gapTier = itemId => {
        const code = /^NF-NCSC-(?:MCSS|CC)-([A-Z]{2})-\d\d-Q\d+$/.exec(itemId);
        return code && Object.hasOwn(GAP_TIER, code[1]) ? GAP_TIER[code[1]] : 3;
    };
    const GAP_RANK = Object.freeze({ no: 0, partial: 1 });
    const V2_GAP_LIMIT = 5;
    const V2_GAP_FACTOR = Object.freeze({ no: 100, unknown: 85, ad_hoc: 75, partly: 50, mfa_none: 100,
        mfa_text_code: 70, mfa_mixed: 70, mfa_authenticator: 45, mfa_push: 30, mfa_number_matching: 15 });
    const V2_CRITICAL_CONTROL = /^NF-NCSC-CC-(?:PM|SV|NS)-01-Q\d+$/;
    // A v2 answer that falls short of full credit, other than "I don't know".
    const v2Shortfall = optionId => Object.hasOwn(V2_GAP_FACTOR, optionId) && optionId !== 'unknown';
    const attention = row => (row.weight || 0) * V2_GAP_FACTOR[row.responseOptionId];
    const GAP_WHY = 'This control helps lower the chance or impact of a cyber incident for your business.';
    const GAP_NEXT = 'Agree who will look at this control and when you will check it again.';
    // #714: "Why it matters" on a v2 gap names the business harm in one plain
    // sentence. The profile's guidance summary is answering help for the form,
    // so it is not shown on results. Wording approved by the owner in review.
    const V2_GAP_WHY = Object.freeze({
        'NF-NCSC-MCSS-RM-01-Q1': 'Risks nobody owns tend to get no budget or attention until something goes wrong.',
        'NF-NCSC-MCSS-SA-01-Q1': 'Many attacks start with a message that tricks a staff member. People who know the signs can stop one before it costs money.',
        'NF-NCSC-MCSS-AI-01-Q1': 'You can\'t protect or update a device, app or data set you don\'t know you have, and forgotten ones are easy targets.',
        'NF-NCSC-MCSS-PA-01-Q1': 'Attackers use known flaws in out-of-date software to break in. Updates close those flaws.',
        'NF-NCSC-MCSS-MF-01-Q1': 'A stolen or guessed password is enough to take over an account unless a second login step stands in the way.',
        'NF-NCSC-MCSS-MF-01-Q2': 'Text and email codes can be intercepted or tricked out of people. Passkeys and security keys are much harder to steal.',
        'NF-NCSC-MCSS-DU-01-Q1': 'Without activity records and alerts, a break-in can go unnoticed for weeks and you can\'t tell what was taken.',
        'NF-NCSC-MCSS-LP-01-Q1': 'The more each account can reach, the more damage a stolen login or a mistake can do.',
        'NF-NCSC-MCSS-DR-01-Q1': 'If ransomware, theft or a fault wipes your files, a backup the attacker can\'t reach is how you get the business running again.',
        'NF-NCSC-MCSS-DR-01-Q2': 'A backup that has never been restored may not work when you need it. Testing shows how long recovery really takes.',
        'NF-NCSC-MCSS-RP-01-Q1': 'In the first hours of an incident, not knowing who to call or what to do costs time, money and data.',
        'NF-NCSC-CC-PM-01-Q1': 'Reused or shared passwords mean one leaked login can open several accounts. A password manager makes unique passwords practical.',
        'NF-NCSC-CC-SV-01-Q1': 'A fake bank change can divert payments. Pause, call a number on record, and do not pay unless confirmed.',
        'NF-NCSC-CC-NS-01-Q1': 'A router with its default password, or Wi-Fi shared with guests, gives a stranger a way into your business systems.',
        'NF-NCSC-CC-SU-01-Q1': 'A supplier\'s stolen login can become a way into your data. Limits and an extra login step reduce what an attacker can reach.',
        'NF-NCSC-CC-EM-01-Q1': 'If others can send email that looks like yours, your customers and staff can be tricked into paying or sharing logins.'
    });
    const gapWhy = (metadata, question) => isV2(metadata) && V2_GAP_WHY[question.id] ||
        firstText(question.guidance && question.guidance.summary) || GAP_WHY;
    const firstText = (...values) => values.find(value => typeof value === 'string' && value.trim()) || null;
    function rankedGaps(result, metadata) {
        if (!result || !Array.isArray(result.domains) || !metadata || !Array.isArray(metadata.questions)) return [];
        const rows = new Map();
        result.domains.forEach(domain => (domain.controls || []).forEach(control =>
            (control.questions || []).forEach(row => rows.set(row.itemId, row))));
        const controls = new Map((metadata.controls || []).map(control => [control.id, control]));
        const entries = metadata.questions.map((question, position) => ({ question, position, row: rows.get(question.id) }));
        const ranked = isV2(metadata)
            ? entries.filter(entry => entry.row && Object.hasOwn(V2_GAP_FACTOR, entry.row.responseOptionId))
                .sort((a, b) => attention(b.row) - attention(a.row) || (b.row.weight || 0) - (a.row.weight || 0) ||
                    Number(V2_CRITICAL_CONTROL.test(b.question.id)) - Number(V2_CRITICAL_CONTROL.test(a.question.id)) ||
                    a.position - b.position)
            : entries.filter(entry => entry.row && Object.hasOwn(GAP_RANK, entry.row.responseOptionId))
                .sort((a, b) => (b.row.weight || 0) - (a.row.weight || 0) ||
                    gapTier(a.question.id) - gapTier(b.question.id) ||
                    GAP_RANK[a.row.responseOptionId] - GAP_RANK[b.row.responseOptionId] || a.position - b.position);
        return ranked.map(({ question, row }) => {
            const control = controls.get(question.controlId), guidance = question.guidance || {};
            const plain = question.smallBusiness || {};
            const title = firstText(control && control.title, question.prompt);
            const method = rows.get(MFA_METHOD)?.responseOptionId;
            const label = question.id === MFA_COVERAGE && methodLabel(metadata, method);
            const advice = label && methodAdvice(method) || patchingTargets(metadata, question.id);
            const ownStep = methodQuestionStep(metadata, question.id, row.responseOptionId);
            return { itemId: question.id, ...(label ? { methodLabel: label } : {}), title: questionTitle(metadata, question, title.split(' — ').pop()), answer: row.answer,
                responseOptionId: row.responseOptionId,
                firstCheck: (ownStep || firstText((plain.checks || [])[0], (guidance.startingActions || [])[0]) || GAP_NEXT) + (advice ? ' ' + advice : ''),
                why: gapWhy(metadata, question),
                next: ownStep || firstText(plain.meaning, (guidance.startingActions || [])[0]) || GAP_NEXT };
        });
    }
    // The accepted profile shows three gaps; v2 shows up to five.
    // #1520: the visible list always names text or email codes (or no extra login step)
    // when that is the weakest method on an important account. If neither MFA question
    // made the top five with that method named, the method gap moves up to fifth place.
    // #1551: that move is made in the one full ranking, so Results, the board summary,
    // Board Reports and the Improvement Plan all read the same gaps in the same order,
    // whatever length each one shows.
    const WEAK_MFA = Object.freeze(['mfa_text_code', 'mfa_mixed', 'mfa_none']);
    function orderedGaps(result, metadata) {
        const ranked = rankedGaps(result, metadata);
        if (!isV2(metadata)) return ranked;
        const top = ranked.slice(0, V2_GAP_LIMIT);
        const weak = ranked.find(gap => gap.itemId === MFA_METHOD && WEAK_MFA.includes(gap.responseOptionId));
        if (!weak || top.includes(weak) || top.some(gap => gap.itemId === MFA_COVERAGE && gap.methodLabel)) return ranked;
        const rest = ranked.filter(gap => gap !== weak);
        return rest.slice(0, V2_GAP_LIMIT - 1).concat(weak, rest.slice(V2_GAP_LIMIT - 1));
    }
    function topGaps(result, metadata, limit) {
        return orderedGaps(result, metadata).slice(0, limit === undefined ? isV2(metadata) ? V2_GAP_LIMIT : GAP_LIMIT : limit);
    }
    // #1551: Results leads with three gaps. The #1520 rule still holds: a weak
    // login method named lower down takes the last of the three places.
    function leadGaps(result, metadata) {
        const top = topGaps(result, metadata), lead = top.slice(0, GAP_LIMIT);
        const named = gap => gap.itemId === MFA_METHOD && WEAK_MFA.includes(gap.responseOptionId) || gap.itemId === MFA_COVERAGE && gap.methodLabel;
        const weak = !lead.some(named) && top.slice(GAP_LIMIT).find(named);
        return weak ? lead.slice(0, GAP_LIMIT - 1).concat(weak) : lead;
    }
    // Scoring v2 only: every "I don't know" answer, in gap order, so the list
    // matches the unresolved-answer count (#877). Empty for the accepted
    // profile, where unknown answers are not gaps.
    function confirmNext(result, metadata) {
        if (!isV2(metadata)) return [];
        return rankedGaps(result, metadata).filter(gap => gap.responseOptionId === 'unknown');
    }
    // #1127: every submitted answer, including v2 Not applicable answers left out of the scoring total.
    function submittedCount(result) { return result.total + (result.notApplicableExcluded ? result.notApplicable : 0); }
    // options.confirmNext === false (#1120): the host lists Unknown answers itself, so no "Confirm these next".
    function rankedGapSection(node, result, metadata, headingId, controls, gaps = topGaps(result, metadata), help = GAP_HELP, options = {}) {
        const v2 = isV2(metadata);
        const unconfirmed = v2 && options.confirmNext !== false ? confirmNext(result, metadata) : [];
        const section = node('section', 'picture-ranked-gaps');
        // #1127: v2 leads with what to check first, which also fits Unknown answers.
        const heading = node('h3', '', v2 ? 'Start with these checks'
            : gaps.length === GAP_LIMIT ? 'Your top three gaps' : 'Your top gaps');
        heading.id = headingId; heading.tabIndex = -1; section.setAttribute('aria-labelledby', heading.id);
        const introduction = node('header', 'picture-top-gaps');
        introduction.append(heading); section.append(introduction);
        if (!gaps.length && v2) {
            introduction.append(node('p', '', 'None of your answers show a gap to fix first.'));
            return section;
        }
        if (!gaps.length) {
            introduction.append(node('p', '', 'You did not report any controls as not in place or partly in place.'));
            if (result.unknown > 0) introduction.append(node('p', 'dashboard-muted', result.unknown + (result.unknown === 1 ? ' answer is' : ' answers are') +
                ' still unknown or to confirm. Confirm ' + (result.unknown === 1 ? 'it' : 'them') + ' to check for gaps.'));
            return section;
        }
        if (options.introduction !== false) introduction.append(node('p', 'dashboard-muted', v2
            ? 'Start with the first gap below. Gaps are ordered by how much each question counts and how far your answer is from fully in place. "I don\'t know" counts as a gap.'
            : 'Start with the first gap below. Account sign-in checks, updates, backups and payment checks come first. The order is a guide based on your answers.'));
        if (help) {
            const line = node('p', 'picture-gap-help', help);
            // #1092: the company help line leads to a Managed IT enquiry.
            if (help === GAP_HELP) {
                const link = node('a', '', 'Talk to us about Managed IT'); link.href = '/contact.html?service=managed_it';
                line.append(node('span', '', ' '), link);
            }
            introduction.append(line);
        }
        // The review list removes the indent; the existing 32rem grid caps the reading width.
        const list = node('ol', 'ncsc-review-list dashboard-profile-form');
        list.setAttribute('role', 'list');
        gaps.forEach((gap, index) => {
            const item = node('li', 'picture-top-gap'); item.dataset.gapItem = gap.itemId;
            const why = node('p'), next = node('p');
            why.append(node('strong', '', 'Why it matters: '), node('span', '', gap.why));
            // Lead with the first specific check, not the restated question (#441 RANGI-13).
            next.append(node('strong', '', 'What to do next: '), node('span', '', gap.firstCheck));
            const ownerStart = /^NF-NCSC-MCSS-(RM|SA|AI|RP)-01-Q1$|^NF-NCSC-CC-SV-01-Q1$/.test(gap.itemId);
            const rank = node('span', 'dashboard-badge', String(index + 1));
            rank.setAttribute('aria-hidden', 'true');
            item.append(rank, node('h4', '', gap.title), node('p', 'dashboard-muted', 'Your answer: ' + gap.answer));
            // #714: the help line shows once above the list, not on every card.
            if (ownerStart) item.append(node('p', 'picture-gap-owner', 'You can start this with your team.'));
            item.append(why, next);
            // #1551: one short Managed IT link on each gap, without the details gate.
            if (options.fixLink === true) item.append(gapFixLink(node, gap.title));
            if (controls) item.append(...controls(gap));
            list.append(item);
        });
        section.append(list);
        if (v2 && unconfirmed.length) section.append(confirmNextSection(node, unconfirmed, gaps, headingId));
        return section;
    }
    function confirmNextSection(node, unconfirmed, gaps, headingId) {
        const confirm = node('section', 'picture-confirm-next');
        const confirmHeading = node('h4', '', 'Confirm these next');
        confirmHeading.id = headingId + '-confirm-next'; confirm.setAttribute('aria-labelledby', confirmHeading.id);
        const confirmList = node('ul', 'picture-confirm-next-list');
        unconfirmed.forEach(gap => {
            const rank = gaps.findIndex(shown => shown.itemId === gap.itemId);
            const item = node('li', '', gap.title + (rank < 0 ? '' : ' (gap ' + (rank + 1) + ' above)'));
            item.dataset.gapItem = gap.itemId; confirmList.append(item);
        });
        confirm.append(confirmHeading, node('p', 'dashboard-muted', 'You answered "I don\'t know" to ' +
            (unconfirmed.length === 1 ? 'this question' : 'these questions') + '. Find out what is in place, because ' +
            (unconfirmed.length === 1 ? 'it' : 'each one') + ' counts as a gap until you do.'), confirmList);
        return confirm;
    }
    const campaignOfferBridge = {
        scam: 'A fake invoice can start with a compromised mailbox. Once you have verified the payment details, MFA, email protection and staff awareness can help reduce the risk of another scam.',
        insurance: 'For renewal, use your gaps to choose a next step, such as testing a backup, enabling MFA or catching up on patches. Record what changed so your renewal answers reflect the work done.',
        supplier: 'Use any gaps behind your questionnaire answers to choose an improvement. For example, review access to customer files and keep the updated access list as evidence for your next answer.',
        board: 'Choose a practical improvement from your top gaps. The written progress summary can show your board what changed and what still needs attention.'
    };
    // Owner direction (28 Nov 2026): point people to No Fries for fixing gaps.
    const GAP_HELP = 'No Fries can help you fix any of these.';
    // #724: a consultant reads these pages on behalf of an organisation, so the
    // copy does not address them as its owner. The loader sets the account type
    // on <body>; it cannot yet tell a consultant's own workspace from a client's,
    // so the wording fits both.
    const CONSULTANT_GAP_HELP = 'You can plan these with this organisation in the Improvement Plan.';
    const consultantViewer = doc => Boolean(doc && doc.body && doc.body.dataset && doc.body.dataset.dashboardAccountType === 'consultant');
    const gapHelp = doc => consultantViewer(doc) ? CONSULTANT_GAP_HELP : GAP_HELP;
    // #657: the standing offer and its price, as on /pricing. One place for the dashboard copy.
    const MANAGED_SECURITY_PRICE = 'NZ$39 + GST per user / month';
    const MANAGED_SECURITY_OFFER = 'No Fries can fix these with you through Managed IT, from ' + MANAGED_SECURITY_PRICE + '.';
    // #1551: the same short link beside each gap on Results and under the board
    // summary (the Improvement Plan builds its own). It only opens the public contact page.
    const GAP_FIX_LABEL = 'Want us to fix this?';
    function gapFixLink(node, title, text = GAP_FIX_LABEL) {
        const line = node('p', 'picture-gap-fix');
        const link = node('a', '', text); link.href = '/contact.html?service=managed_it';
        if (title) link.setAttribute('aria-label', text + ' ' + title);
        line.append(link);
        return line;
    }
    function managedSecurityOffer(node, gated, win, stillCurrent, campaign) {
        const help = node('div', 'picture-next-steps-help'); help.hidden = true;
        const link = node('a', 'dashboard-button', 'Fix these with No Fries'); link.href = '/contact.html?service=managed_it';
        const pricing = node('a', '', 'See pricing and what’s included'); pricing.href = '/pricing#pricing-managed-it';
        if (campaignOfferBridge[campaign]) help.append(node('p', '', campaignOfferBridge[campaign]));
        // The links only open public pages, so they are not behind the details gate.
        const actions = node('div', ''); actions.append(link, pricing);
        help.append(node('p', 'picture-offer', MANAGED_SECURITY_OFFER), actions,
            node('p', 'dashboard-muted', 'Opens the contact form with this service named. The contact form does not include your answers.'));
        enquiryAvailable(win).then(available => { if (available && stillCurrent()) help.hidden = false; });
        return help;
    }
    // Prints one block on its own (one A4 page for the board summary): every
    // sibling along its path to <body> is hidden for print only, then
    // restored. Nothing leaves the page.
    function printOnly(win, target) {
        const doc = target.ownerDocument;
        const hidden = [];
        for (let element = target; element && element.parentElement && element !== doc.body; element = element.parentElement) {
            Array.from(element.parentElement.children || []).forEach(sibling => {
                if (sibling !== element && !sibling.classList.contains('picture-print-hide')) { sibling.classList.add('picture-print-hide'); hidden.push(sibling); }
            });
        }
        target.classList.add('picture-print-only');
        try { win.print(); } finally {
            hidden.forEach(sibling => sibling.classList.remove('picture-print-hide'));
            target.classList.remove('picture-print-only');
        }
    }
    // Mirrors js/enquiry-availability.js: a bare read-only GET of the public
    // enquiry status. Any error, non-OK reply or 5-second timeout is unavailable.
    async function enquiryAvailable(win) {
        if (!win || typeof win.fetch !== 'function' || typeof win.AbortController !== 'function') return false;
        const controller = new win.AbortController();
        let timer;
        try {
            const deadline = new Promise((_, reject) => {
                timer = setTimeout(() => { controller.abort(); reject(new Error('unavailable')); }, 5000);
            });
            const read = (async () => {
                const response = await win.fetch('/api/enquiry', { method: 'GET', credentials: 'same-origin', cache: 'no-store',
                    signal: controller.signal, headers: { Accept: 'application/json' } });
                if (!response || !response.ok) return false;
                const body = await response.json();
                return !!body && body.available === true;
            })();
            return await Promise.race([read, deadline]);
        } catch (_) {
            return false;
        } finally {
            clearTimeout(timer); controller.abort();
        }
    }
    // The accepted NCSC profile's credit rule, in credit units (scale 2):
    // Yes earns full credit, Partial half and No none. Answers still to
    // confirm earn none at the lower end and full credit at the upper end.
    // resultModel checks server results against it; the review step uses it
    // only to preview a draft, never in place of a submitted score.
    function creditUnits(semantic, weight) {
        const lower = semantic === 'yes' ? weight * 2 : semantic === 'partial' ? weight : 0;
        return { lower: lower, upper: semantic === 'unknown' ? weight * 2 : lower };
    }
    // The evaluator's decimal-half-up-one-place-v1 rounding, in tenths of a percent.
    function percentTenths(numerator, denominator) {
        const scaled = BigInt(numerator) * 1000n, whole = BigInt(denominator);
        return Number(scaled / whole + (scaled % whole * 2n >= whole ? 1n : 0n));
    }
    function percentDisplay(tenths) { return (tenths / 10).toFixed(1) + '%'; }
    // Preview of the draft only. The accepted profile weights every
    // question 1; the submitted score always comes from the server.
    function projectRange(metadata, rows) {
        if (isV2(metadata)) {
            // Scoring v2 (#399): the pinned weights and credits, in hundredths.
            let low = 0, high = 0, total = 0;
            rows.forEach(function (row) {
                // #632: a Not applicable answer is left out of the projection, as the server leaves it out of the
                // score, except on a critical question (#873), where it counts as not confirmed.
                if (row.value.optionId === 'not_applicable' && !V2_NA_NOT_CONFIRMED.includes(row.question.id)) return;
                const weight = V2_WEIGHT[row.question.id], credit = Object.hasOwn(V2_CREDIT, row.value.optionId) ? V2_CREDIT[row.value.optionId] : null;
                total += weight * 100; low += weight * (credit || 0); high += credit === null ? weight * 100 : weight * credit;
            });
            // Every scored answer Not applicable cannot happen (the method question has no
            // Not applicable answer), but never divide by zero.
            return total ? { lower: percentTenths(low, total), upper: percentTenths(high, total) } : null;
        }
        let lower = 0, upper = 0;
        rows.forEach(function (row) {
            const credit = creditUnits(row.value.optionId === 'not_applicable' ? 'unknown' : row.value.optionId, 1);
            lower += credit.lower; upper += credit.upper;
        });
        return { lower: percentTenths(lower, rows.length * 2), upper: percentTenths(upper, rows.length * 2) };
    }

    // A draft projection covers only the answers entered for this profile.
    // Empty groups have no range. Submission values always use resultModel.
    function draftOverview(assessment, metadata) {
        if (!['created', 'in-progress'].includes(assessment.status) ||
            !profileMatches(assessment.profileRef, metadata.profileRef) || !Array.isArray(assessment.responses)) return null;
        const questions = new Map(metadata.questions.map(question => [question.id, question]));
        const answers = new Map();
        for (const value of assessment.responses) {
            const question = questions.get(value.itemId);
            if (!question || answers.has(question.id) || !question.responseOptionIds.includes(value.optionId)) return null;
            answers.set(question.id, { question, value });
        }
        function range(rows) {
            const projected = rows.length && projectRange(metadata, rows);
            return { lowerPercentTenths: projected ? projected.lower : null,
                upperPercentTenths: projected ? projected.upper : null };
        }
        const all = Array.from(answers.values());
        const domains = metadata.domains.map(domain => {
            const controls = metadata.controls.filter(control => control.domainId === domain.id);
            const ids = new Set(controls.map(control => control.id));
            const rows = all.filter(row => ids.has(row.question.controlId));
            return { ...range(rows), answered: rows.length, controls: controls.map(control => ({
                questions: rows.filter(row => row.question.controlId === control.id).map(({ question, value }) => ({
                    itemId: question.id, responseOptionId: value.optionId, weight: isV2(metadata) ? V2_WEIGHT[question.id] : 1
                }))
            })) };
        });
        return { ...range(all), domains };
    }
    // Presentation only: never calculate or repair a server score in the browser.
    // A malformed result does not invalidate an acknowledged write or its answers.
    function resultModel(assessment, metadata, organisationId) {
        try {
            const submission = assessment.submission, value = submission.evaluation;
            const provenance = value.provenance;
            function requireValue(condition) { if (!condition) throw new Error('ncsc_results_unavailable'); }
            function text(value) { requireValue(typeof value === 'string' && value.length > 0 && value.length <= 4000); return value; }
            function digest(value) { requireValue(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)); return value; }
            function count(value) { requireValue(Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)); return value; }
            function percent(value, display) {
                if (value === null) { requireValue(display === null); return 'Not scored'; }
                count(value); requireValue(value <= 1000 && display === (value / 10).toFixed(1) + '%'); return display;
            }
            function range(source) {
                requireValue(source && ['scored', 'not_scored'].includes(source.status));
                if (source.status === 'not_scored') {
                    requireValue(source.lowerPercentTenths === null && source.upperPercentTenths === null && source.lowerDisplay === null && source.upperDisplay === null);
                    return 'Not scored';
                }
                requireValue(source.lowerPercentTenths !== null && source.upperPercentTenths !== null && source.lowerPercentTenths <= source.upperPercentTenths);
                const lower = percent(source.lowerPercentTenths, source.lowerDisplay), upper = percent(source.upperPercentTenths, source.upperDisplay);
                return lower === upper ? lower : lower + '–' + upper;
            }
            function coverage(source) {
                count(source.numerator); count(source.denominator); requireValue(source.numerator <= source.denominator);
                requireValue((source.denominator === 0) === (source.percentTenths === null));
                return percent(source.percentTenths, source.display);
            }
            function indexed(rows, key, expected) {
                requireValue(Array.isArray(rows) && rows.length === expected.length);
                const index = new Map(rows.map(row => [row[key], row]));
                requireValue(index.size === expected.length && expected.every(row => index.has(row.id))); return index;
            }
            requireValue(assessment.status === 'submitted' && value.schemaVersion === 1 && value.status === value.attainment.status &&
                submission.revision === assessment.revision && submission.submittedAt === assessment.updatedAt &&
                provenance.assessmentId === assessment.assessmentId && provenance.moduleId === metadata.moduleId &&
                typeof organisationId === 'string' && organisationId.trim().length > 0 && provenance.organisationId === organisationId &&
                provenance.assessmentRevision === 'rev-' + assessment.revision && provenance.scoreAsOf === submission.submittedAt &&
                profileMatches(assessment.profileRef, metadata.profileRef) && profileMatches(provenance.profileRef, metadata.profileRef));
            // Scoring v2 (#399): chosen by the stored profile reference, never by its version alone.
            const v2 = profileMatches(assessment.profileRef, V2_PROFILE_REF), scale = v2 ? 100 : 2;
            // #1008 step 2: a v2 result may score reviewer-approved Not applicable answers;
            // its applicability basis then names those decisions, so it differs from the empty one.
            const approvedOf = atom => atom.responseOrigin === 'approved_not_applicable';
            const confirmedNa = v2 && Array.isArray(value.atoms) ? value.atoms.filter(atom => atom && approvedOf(atom)).length : 0;
            if (v2) requireValue(['scoreContractVersion', 'evaluatorVersion', 'evaluatorSourceSha256', 'weightSetVersion',
                'mappingSha256', 'weightSetSha256', 'scoredAtomSetSha256', ...(confirmedNa ? [] : ['applicabilityBasisSha256'])].every(key => provenance[key] === V2_PROVENANCE[key]) &&
                provenance.roundingRule === 'decimal-half-up-one-place-v1' &&
                provenance.evaluatorId === 'no-fries-deterministic-assessment-evaluator' &&
                provenance.mappingVersion === 'framework-profile-question-mapping-v1' &&
                provenance.evidenceSnapshot.sha256 === V2_PROVENANCE.evidenceSnapshotSha256 &&
                provenance.riskContextSnapshot.sha256 === V2_PROVENANCE.riskContextSnapshotSha256 &&
                value.remediationPriority.status === 'not_calculated' && value.remediationPriority.reason === 'priority_adapter_required' &&
                value.trend.status === 'not_requested');
            else requireValue(provenance.scoreContractVersion === 'PROD-003-R1' &&
                provenance.roundingRule === 'decimal-half-up-one-place-v1' &&
                provenance.evaluatorId === 'no-fries-deterministic-assessment-evaluator' &&
                provenance.evaluatorVersion === '2026-09-02.1' &&
                provenance.evaluatorSourceSha256 === 'd27f39d71d191fc8ca63eb1c4f4df7ab2368a72732894f120ab5bc8500eddb9e' &&
                provenance.mappingVersion === 'framework-profile-question-mapping-v1' &&
                provenance.weightSetVersion === 'prod-003-r1-profile-integer-weights-v1' &&
                provenance.mappingSha256 === '84fa629455099448afeb23c7e5360b15b45dc926e652d1e6eda4bb18047dcc89' &&
                provenance.weightSetSha256 === '190b2060f31dcbe69a6e619809333d26fac4e94344048feda3a6233b080d73df' &&
                provenance.scoredAtomSetSha256 === 'b0093a01234f0ca4646629b09b01acc69f8f482b8227c49f1b98b58132f4dc42' &&
                provenance.applicabilityBasisSha256 === '88793977aebd91833cd806f85505cd53b0568a6bb5e4b45e08c4d56bd906f1eb' &&
                provenance.evidenceSnapshot.sha256 === 'bf79464bbd1d3f8c910951c55e471f4c491a336fd062acd55f942f312ceb7e86' &&
                provenance.riskContextSnapshot.sha256 === 'ca2d09c331e62808057d0645ff8fa0900ac03a41a548ab3e4aae534d31909927' &&
                value.remediationPriority.status === 'not_calculated' && value.remediationPriority.reason === 'priority_adapter_required' &&
                value.trend.status === 'not_requested');
            const domains = indexed(value.domains, 'domainId', metadata.domains);
            const controls = indexed(value.controls, 'controlId', metadata.controls);
            const atoms = indexed(value.atoms, 'itemId', metadata.questions);
            const responses = indexed(assessment.responses, 'itemId', metadata.questions);
            const evidenceLabels = { not_provided: 'Not provided', attested: 'Self-attested', documented_current: 'Current documentation',
                tested_or_observed_current: 'Currently tested or observed', independently_reviewed_current: 'Currently independently reviewed',
                stale: 'Stale', inaccessible: 'Inaccessible', disputed: 'Disputed', unavailable: 'Unavailable' };

            // Consistency checks only. Never substitute a locally derived figure.
            function percentageMatches(numerator, denominator, percentTenths) {
                count(numerator); count(denominator);
                if (denominator === 0) { requireValue(percentTenths === null); return; }
                count(percentTenths); requireValue(percentTenths <= 1000);
                const n = BigInt(numerator) * 2000n, d = BigInt(denominator), p = BigInt(percentTenths) * d * 2n;
                requireValue(p > n - d && p <= n + d);
            }
            function sum(rows, field) {
                const value = rows.reduce((total, row) => total + count(row[field]), 0); count(value); return value;
            }
            const provided = ['attested', 'documented_current', 'tested_or_observed_current', 'independently_reviewed_current'];
            const substantiated = ['documented_current', 'tested_or_observed_current', 'independently_reviewed_current'];
            const tested = ['tested_or_observed_current', 'independently_reviewed_current'];
            const allAtoms = Array.from(atoms.values());
            allAtoms.forEach(function (atom) {
                const response = responses.get(atom.itemId);
                if (v2 && approvedOf(atom)) {
                    // Approved by a reviewer: out of the range and both denominators; never a critical question.
                    requireValue(response.optionId === 'not_applicable' && !V2_NA_NOT_CONFIRMED.includes(atom.itemId) &&
                        atom.applicable === false && atom.response === 'approved_not_applicable' && atom.evidenceState === 'not_provided' &&
                        typeof atom.applicabilityDecisionId === 'string' && atom.applicabilityDecisionId.length > 0 &&
                        digest(atom.applicabilityDecisionSha256) && atom.weight === V2_WEIGHT[atom.itemId] &&
                        atom.responseCreditHundredths === null && atom.lowerCreditUnits === 0 && atom.upperCreditUnits === 0);
                    return;
                }
                const semantic = response.optionId === 'not_applicable' ? 'unknown' : response.optionId;
                const origin = response.optionId === 'not_applicable' ? 'claimed_not_applicable' : response.optionId === 'unknown' ? 'direct_unknown' : 'direct';
                requireValue(atom.applicable === true && atom.response === (v2 ? answerGroup(semantic) : semantic) && atom.responseOrigin === origin &&
                    atom.evidenceState === 'not_provided' && atom.applicabilityDecisionId === null && atom.applicabilityDecisionSha256 === null);
                if (v2) {
                    const hundredths = Object.hasOwn(V2_CREDIT, response.optionId) ? V2_CREDIT[response.optionId] : null;
                    const lower = atom.weight * (hundredths || 0);
                    requireValue(atom.weight === V2_WEIGHT[atom.itemId] && atom.responseCreditHundredths === hundredths &&
                        atom.lowerCreditUnits === lower && atom.upperCreditUnits === (hundredths === null ? atom.weight * 100 : lower));
                    return;
                }
                // The pinned accepted NCSC profile assigns weight 1 to every question.
                // Payload totals cannot authorise a different weight set.
                requireValue(atom.weight === 1);
                const credit = creditUnits(semantic, atom.weight);
                requireValue(atom.lowerCreditUnits === credit.lower && atom.upperCreditUnits === credit.upper);
            });
            function aggregateMatches(source, allRows) {
                const counts = source.countsCompletion, attainment = source.attainment, evidence = source.evidence;
                const rows = allRows.filter(atom => !approvedOf(atom)), approved = allRows.length - rows.length;
                const unknown = rows.filter(atom => atom.response === 'unknown').length;
                const claimed = rows.filter(atom => atom.responseOrigin === 'claimed_not_applicable').length;
                // v2 evaluator 2026-12-05.1 (#632, #873 Not applicable rule): a claimed
                // not-applicable answer is left out of the range and both denominators,
                // except on a critical question, where it stays in as not confirmed.
                const leftOut = atom => atom.responseOrigin === 'claimed_not_applicable' && !V2_NA_NOT_CONFIRMED.includes(atom.itemId);
                const scored = v2 ? rows.filter(atom => !leftOut(atom)) : rows;
                const open = unknown - (v2 ? rows.filter(leftOut).length : 0);
                const expected = { totalAtoms: allRows.length, applicableAtoms: rows.length, approvedNotApplicableAtoms: approved,
                    claimedNotApplicableAtoms: claimed,
                    yes: rows.filter(atom => atom.response === 'yes').length, partial: rows.filter(atom => atom.response === 'partial').length,
                    no: rows.filter(atom => atom.response === 'no').length, unknown: unknown,
                    directUnknown: rows.filter(atom => atom.responseOrigin === 'direct_unknown').length, missing: 0,
                    completionNumerator: rows.length - unknown, completionDenominator: scored.length };
                requireValue(Object.keys(expected).every(key => counts[key] === expected[key]) &&
                    counts.completionStatus === (scored.length === 0 ? 'not_scored' : open ? 'provisional' : 'complete'));
                percentageMatches(counts.completionNumerator, counts.completionDenominator, counts.completionPercentTenths);
                percent(counts.completionPercentTenths, counts.completionDisplay);
                const scoredWeight = sum(scored, 'weight');
                requireValue(attainment.creditUnitScale === scale && attainment.denominatorWeight === scoredWeight &&
                    attainment.lowerCreditUnits === sum(scored, 'lowerCreditUnits') && attainment.upperCreditUnits === sum(scored, 'upperCreditUnits') &&
                    attainment.status === (scoredWeight ? 'scored' : 'not_scored'));

                count(attainment.denominatorWeight * scale);
                percentageMatches(attainment.lowerCreditUnits, attainment.denominatorWeight * scale, attainment.lowerPercentTenths);
                percentageMatches(attainment.upperCreditUnits, attainment.denominatorWeight * scale, attainment.upperPercentTenths);
                range(attainment);
                requireValue(evidence.denominator === rows.length && Object.keys(evidence.distribution).length === Object.keys(evidenceLabels).length &&
                    Object.keys(evidenceLabels).every(key => evidence.distribution[key] === rows.filter(atom => atom.evidenceState === key).length));
                [['providedCoverage', provided], ['substantiatedCoverage', substantiated], ['testedCoverage', tested]].forEach(function (entry) {
                    const covered = evidence[entry[0]];
                    requireValue(covered.denominator === rows.length && covered.numerator === rows.filter(atom => entry[1].includes(atom.evidenceState)).length);
                    percentageMatches(covered.numerator, covered.denominator, covered.percentTenths); coverage(covered);
                });
            }
            aggregateMatches(value, allAtoms);
            metadata.domains.forEach(domain => aggregateMatches(domains.get(domain.id), allAtoms.filter(atom => atom.domainId === domain.id)));
            metadata.controls.forEach(control => aggregateMatches(controls.get(control.id), allAtoms.filter(atom => atom.controlId === control.id)));
            const projectedDomains = metadata.domains.map(domain => ({ title: domain.title, attainment: range(domains.get(domain.id).attainment),
                lowerPercentTenths: domains.get(domain.id).attainment.lowerPercentTenths,
                upperPercentTenths: domains.get(domain.id).attainment.upperPercentTenths,
                denominatorWeight: domains.get(domain.id).attainment.denominatorWeight,
                completed: domains.get(domain.id).countsCompletion.completionNumerator,
                total: domains.get(domain.id).countsCompletion.completionDenominator,
                controls: metadata.controls.filter(control => control.domainId === domain.id).map(control => {
                    const result = controls.get(control.id); requireValue(result.domainId === domain.id);
                    return { title: control.title, attainment: range(result.attainment), questions: metadata.questions.filter(question => question.controlId === control.id).map(question => {
                        const atom = atoms.get(question.id), response = responses.get(question.id);
                        const option = metadata.responseOptions.find(option => option.id === response.optionId);
                        requireValue(atom.controlId === control.id && atom.domainId === domain.id && atom.responseOptionId === response.optionId &&
                            option && Object.hasOwn(evidenceLabels, atom.evidenceState));
                        count(atom.weight); requireValue(atom.weight > 0);
                        return { itemId: question.id, responseOptionId: response.optionId, evidenceState: atom.evidenceState,
                            prompt: question.prompt, answer: option.label, evidence: evidenceLabels[atom.evidenceState], weight: atom.weight,
                            rationale: response.rationale ? text(response.rationale.text) : null,
                            actions: question.guidance.startingActions.slice(), examples: question.guidance.evidenceExamples.slice() };
                    }) };
                }) }));
            const naWeight = notApplicableWeight(Array.from(responses.values()));
            // Provenance stays in the stored record and API. It is checked here but not shown to customers.
            [provenance.organisationId, provenance.scoreAsOf, provenance.evaluatorId, provenance.evaluatorVersion,
                provenance.roundingRule, ...PROFILE_FIELDS.map(key => provenance.profileRef[key]),
                provenance.mappingVersion, provenance.weightSetVersion,
                provenance.evidenceSnapshot.id, provenance.riskContextSnapshot.id].forEach(text);
            [...['evaluatorSourceSha256', 'scopePopulationSha256', 'mappingSha256', 'weightSetSha256', 'scoredAtomSetSha256',
                'applicabilityBasisSha256', 'resolvedInputSha256'].map(key => provenance[key]),
                provenance.evidenceSnapshot.sha256, provenance.riskContextSnapshot.sha256,
                submission.responseSetSha256, value.outputSha256].forEach(digest);
            return { attainment: range(value.attainment), substantiated: coverage(value.evidence.substantiatedCoverage),
                // Validated by range(): the overall lower and upper figures, for leading with the lower one.
                lowerDisplay: value.attainment.status === 'scored' ? value.attainment.lowerDisplay : null,
                upperDisplay: value.attainment.status === 'scored' ? value.attainment.upperDisplay : null,
                denominatorWeight: value.attainment.denominatorWeight,
                lowerCreditUnits: value.attainment.lowerCreditUnits, upperCreditUnits: value.attainment.upperCreditUnits,
                completion: value.countsCompletion.completionDisplay,
                completed: value.countsCompletion.completionNumerator, total: value.countsCompletion.completionDenominator,
                partial: value.countsCompletion.partial, no: value.countsCompletion.no,
                tested: coverage(value.evidence.testedCoverage),
                // v2 (#632, #873 Not applicable rule): a claimed not-applicable answer is
                // left out of the range and the counts, not waiting for review, except on a
                // critical question, where it is counted with the unknown answers.
                pending: v2 ? 0 : count(value.countsCompletion.claimedNotApplicableAtoms),
                notApplicable: v2 ? naWeight.leftOutQuestions : 0, notApplicableExcluded: v2, notApplicableConfirmed: confirmedNa,
                notApplicableConfirmedText: notApplicableConfirmed(naWeight.leftOutQuestions, confirmedNa),
                notConfirmedNotApplicable: v2 ? naWeight.notConfirmedQuestions : 0,
                notApplicableWeight: v2 ? naWeight : null,
                notApplicableNote: v2 ? notApplicableWeightNote(naWeight) : '', notApplicableRuleText: notApplicableRule(v2),
                unknown: count(value.countsCompletion.unknown) - (v2 ? naWeight.leftOutQuestions - confirmedNa : 0),
                domains: projectedDomains };
        } catch (_) { return null; }
    }
    // Update only the private display copy. The archived profile and submitted answers retain their wording.
    function applyHelpWording(metadata) {
        for (const question of metadata.questions) {
            const plain = question.smallBusiness;
            if (typeof plain?.example === 'string') plain.example = plain.example
                .replaceAll('Your IT provider', 'The person responsible for IT')
                .replaceAll('your IT provider', 'the person responsible for IT')
                .replaceAll('the IT provider', 'the person responsible for IT')
                .replace('their IT provider’s number', 'a number for No Fries');
        }
        if (!isV2(metadata)) return;
        for (const row of [...metadata.controls, ...metadata.questions]) {
            if (row.id === 'NF-NCSC-MCSS-RP-01-Q1') row.prompt = row.prompt.replace(
                'including your IT provider and NCSC if needed', 'including technical help and NCSC if needed');
            if (row.id === 'NF-NCSC-MCSS-DU-01-Q1') row.guidance.startingActions[0] = 'Send high-risk alerts to a named person.';
            if (row.id === 'NF-NCSC-CC-EM-01-Q1') row.guidance.startingActions[0] = 'Switch on anti-spoofing and phishing filters.';
            if (row.controlId === 'NF-NCSC-CC-EM-01' || row.id === 'NF-NCSC-CC-EM-01') {
                row.guidance.evidenceExamples = row.guidance.evidenceExamples.map(example =>
                    example === 'Confirmation from your email or IT provider' ? 'Confirmation that email domain protection and phishing filters are on' : example);
            }
        }
    }
    function mount(root, options) {
        options = options || {};
        if (!root || !root.ownerDocument) throw new Error('ncsc_root_required');
        if (mounted.has(root)) mounted.get(root).destroy();
        const doc = root.ownerDocument;
        const win = options.window || doc.defaultView;
        let stopNavigation = null;
        const baseMetadata = copy(options.metadata);
        let metadata = baseMetadata;
        const client = options.client;
        const organisationId = options.organisationId;
        const initialAssessmentId = options.initialAssessmentId;
        // Opened from the first-use action: go straight to the new-assessment step if nothing is saved yet.
        let startNewWhenEmpty = options.startNew === true && initialAssessmentId === undefined && options.presentationMode === 'editable';
        // Scoring v2 (#399): further readable profiles, sent only while their flag is on.
        // Each must be exactly the pinned v2 profile (all six fields); a near
        // match would otherwise be read and scored with the accepted profile's scale.
        const profileMetadata = options.profileMetadata === undefined ? [] : copy(options.profileMetadata);
        const usable = function (value) { return !!value && value.schemaVersion === 1 && Array.isArray(value.questions) && value.questions.length > 0; };
        if (!usable(metadata) || !Array.isArray(profileMetadata) || profileMetadata.length > 4 ||
            !profileMetadata.every(function (value) { return usable(value) && value.moduleId === metadata.moduleId && !profileMatches(value.profileRef, metadata.profileRef) && isV2(value); }) ||
            initialAssessmentId !== undefined && (typeof initialAssessmentId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(initialAssessmentId)) ||
            !client || !['list', 'read', 'create', 'save', 'submit', 'normaliseCommand', 'commandByteLength'].every(function (key) { return typeof client[key] === 'function'; })) {
            throw new Error('ncsc_composition_required');
        }
        [baseMetadata, ...profileMetadata].forEach(applyHelpWording);
        const editable = options.presentationMode === 'editable';
        // Optional anonymous funnel hook (#151 F4): the composer sends at most
        // one count per step per page view. Never affects the questionnaire.
        const funnelStep = function (step) {
            if (typeof options.onFunnelStep !== 'function') return;
            try { options.onFunnelStep(step); } catch (_) { /* counts are best-effort */ }
        };
        let questions, optionById, questionById;
        // The metadata of the profile an assessment's stored reference names,
        // matched on every field, or null. The accepted profile comes first.
        function profileFor(profileRef) {
            return [baseMetadata].concat(profileMetadata).find(function (value) { return profileMatches(profileRef, value.profileRef); }) || null;
        }
        function useProfile(value) {
            metadata = value; questions = value.questions;
            optionById = new Map(value.responseOptions.map(function (item) { return [item.id, item]; }));
            questionById = new Map(questions.map(function (item) { return [item.id, item]; }));
        }
        useProfile(baseMetadata);
        const requests = new Set();
        let disposed = false;
        let epoch = 0;
        let renderedErrorKey = '[]';
        let busyAction = null;
        let editGeneration = 0;
        let selected = null;
        let acknowledged = null;
        let drafts = new Map();
        const assistanceNotes = new Map();
        // Open state of each question's "Help with this question" section,
        // kept while answering re-renders the question.
        const questionHelpOpen = new Map();
        let controlsReview = null;
        let navigationMoreToggle = null;
        let activeQuestion = 0;
        let firstQuestionReminder = '';
        let summaries = [];
        let listSearch = '';
        let listStatus = 'all';
        let nextAfter = null;
        let allowance = null;
        let listLoaded = false;
        let loading = false;
        let refreshing = false;
        let busy = false;
        let pending = null;
        // #1163: the scope being edited on an open assessment (null when not editing) and its error.
        let scopeEditing = null, scopeError = '';
        // The last scope amendment sent: retried with the same IDs until its outcome is known.
        let scopeAttempt = null;
        function scopeDirty() { return scopeEditing !== null && !!acknowledged && scopeEditing !== acknowledged.scopePopulation.description; }
        // #1582: answers being changed on a submitted check in the live assessment, by question (null when
        // not changing), and the last amendment sent, retried with the same IDs until its outcome is known.
        let answerChanges = null, answerChangeError = '', answerAttempt = null;
        let conflict = false;
        let currentChecked = true;
        let statusText = '';
        let saveStatus;
        let errors = [];
        let leave = null;
        let view = 'list';
        let declaration = '', scopeChoices = null, scopeGenerated = '';
        // #732: a correction starts a new assessment from a submitted one's scope
        // and answers. It is keyed by the new assessment's ID, so a create that is
        // retried through the save-again recovery still fills the answers in.
        const corrections = new Map();
        let content;
        let status;
        let errorBox;
        let controls;
        let dialog;
        let submitPrompt = false;
        let submitLocked = false;
        let questionRegion;
        let questionProgress, progressArc, functionSteps;
        let nextUnanswered;
        let nextUnresolved;
        // The question bar's Next button and its parent; Review and submit
        // joins them once every answer is in or on the last question (#725).
        let navigationNext = null;
        let navigationReview = null;
        let navigationReviewSlot = null;
        let navigationReady = null;
        let assistanceRequest = null;
        let assistanceGeneration = 0;
        let unloadAttached = false;
        // Review is a local presentation of the current draft. Entering it
        // saves pending answers when automatic saving is on; editing from or
        // leaving it never sends a command.
        let reviewing = false;
        let returnToReview = null;
        let autosaveTimer = null;
        // A flush requested while a save is in flight runs as soon as it ends.
        let flushQueued = false;
        const autosaveIdleMs = options.autosaveIdleMs === undefined ? AUTOSAVE_IDLE_MS : options.autosaveIdleMs;
        const autosaveEnabled = Number.isFinite(autosaveIdleMs) && autosaveIdleMs > 0;
        const autosaveRetryDelays = Array.isArray(options.autosaveRetryDelaysMs) && options.autosaveRetryDelaysMs.length <= 5 &&
            options.autosaveRetryDelaysMs.every(function (value) { return Number.isFinite(value) && value >= 0 && value <= 30000; })
            ? options.autosaveRetryDelaysMs.slice() : AUTOSAVE_RETRY_DELAYS_MS;
        let restoringQuestion = false;
        const autoAdvanceMs = options.autoAdvanceMs === undefined ? AUTO_ADVANCE_MS : options.autoAdvanceMs;
        // quickStart: the create view only sets up the default scope. arrowPick: the last answer change came from an arrow key.
        let advanceTimer = null, arrowPick = false, quickStart = false;
        const controller = { requestLeave: requestLeave, destroy: destroy, showQuestion: function (location) {
            if (!location || !live() || !acknowledged || view !== 'assessment' || reviewing || pending || leave ||
                location.assessmentId !== acknowledged.assessmentId || !Number.isInteger(location.questionIndex) ||
                location.questionIndex < 0 || location.questionIndex >= questions.length) return false;
            restoringQuestion = true;
            try { activeQuestion = location.questionIndex; renderAssessmentQuestion(); }
            finally { restoringQuestion = false; }
            return true;
        } };
        mounted.set(root, controller);
        root.replaceChildren(); root.classList.add('ncsc-questionnaire');
        const heading = node('h2', '', 'Cyber security assessment'); heading.id = 'ncsc-title';
        const alignment = node('p', 'dashboard-muted', 'A short check of your answers against NCSC guidelines.');
        status = node('p', 'ncsc-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
        root.append(heading, alignment, status);

        function live(expected) { return !disposed && mounted.get(root) === controller && (expected === undefined || expected === epoch); }
        function needsUnloadWarning() {
            return live() && view !== 'denied' && (!!pending || (view === 'create' ? !quickStart && declaration.trim().length > 0 : dirtyEntries().length > 0 || scopeDirty() || changedAnswers().length > 0));
        }
        function beforeUnload(event) {
            if (!needsUnloadWarning()) { syncUnloadWarning(); return; }
            event.preventDefault(); event.returnValue = true;
        }
        function syncUnloadWarning() {
            if (!win || typeof win.addEventListener !== 'function' || typeof win.removeEventListener !== 'function') return;
            const needed = needsUnloadWarning();
            if (needed && !unloadAttached) { win.addEventListener('beforeunload', beforeUnload); unloadAttached = true; }
            else if (!needed && unloadAttached) { win.removeEventListener('beforeunload', beforeUnload); unloadAttached = false; }
        }
        function node(tag, cls, text) {
            const result = doc.createElement(tag);
            if (cls) result.className = cls;
            if (text !== undefined && text !== null) result.textContent = String(text);
            return result;
        }
        // D-004: a scope written one item per line is shown as a list on the
        // review step. The saved-declaration panel deliberately keeps the exact
        // saved text, and the saved declaration remains the compared value.
        function scopeText(description) {
            const lines = String(description).split(/\r?\n/).map(line => line.trim().replace(/^[-*\u2022]\s+/, '')).filter(Boolean);
            if (lines.length < 2) return node('p', 'ncsc-preserve-text', description);
            const list = node('ul', 'ncsc-scope-list');
            lines.forEach(line => list.append(node('li', 'ncsc-preserve-text', line)));
            return list;
        }
        // Plain-English meanings of the words used in the progress line and the
        // finish path. Terms already explained where they appear (Resolved on
        // the finish path, * for unsaved in the question index) are not
        // repeated here.
        let glossaryOpen = false;
        function glossary() {
            const section = node('details', 'ncsc-guidance ncsc-glossary'); section.id = 'ncsc-glossary'; section.open = glossaryOpen;
            section.addEventListener('toggle', function () { glossaryOpen = section.open; });
            section.append(node('summary', '', 'What these words mean'));
            const list = node('dl');
            [['To check later', 'Answers marked Unknown, or Not applicable. They do not count as in place. You can still submit with Unknown and Not applicable answers.'],
                [isV2(metadata) ? 'Marked not applicable' : 'Marked not applicable, to confirm', 'You answered Not applicable and explained why. ' + notApplicableRule(isV2(metadata))],
                ['Saved and not saved yet', 'Saved answers are kept with this draft, so you can come back to them before you submit. Not saved yet means a change is only on this page so far.'],
                ['Reported implementation range', 'After you submit, your result is shown as a range. It leads with the lower figure. The lower figure is what you reported as in place. The higher figure adds answers still to confirm. It is not a performance score.']
            ].forEach(function (entry) { list.append(node('dt', '', entry[0]), node('dd', '', entry[1])); });
            section.append(list);
            return section;
        }
        function button(label, action, cls) {
            const result = node('button', cls || 'dashboard-button', label); const createdEpoch = epoch;
            result.type = 'button'; result.addEventListener('click', function () { if (live(createdEpoch) && root.contains(result) && !result.disabled) action(); });
            return result;
        }
        function newId() {
            const crypto = win && win.crypto || (typeof globalThis !== 'undefined' && globalThis.crypto);
            const value = options.createId ? options.createId() : crypto && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : null;
            if (!UUID.test(value || '')) throw new Error('ncsc_identifier_unavailable');
            return value;
        }
        function abortAssistance() {
            assistanceGeneration += 1;
            if (assistanceRequest) { assistanceRequest.abort(); assistanceRequest = null; }
        }
        function abortRequests() { abortAssistance(); requests.forEach(function (request) { request.abort(); }); requests.clear(); }
        async function call(method, args, expected, keepalive) {
            const request = new AbortController(); requests.add(request);
            try {
                const result = method === 'list' ? await client.list(Object.assign({}, args, { signal: request.signal }))
                    : await client[method](args, keepalive ? { signal: request.signal, keepalive: true } : { signal: request.signal });
                return live(expected) ? result : null;
            } finally { requests.delete(request); }
        }
        // #733: the submitted assessment just before the one shown, on the same
        // questions, read once per view. Uses the loaded list, or reads its first
        // page when Results was opened directly; only a complete list counts,
        // because an unloaded page could hold a submission between the two. A
        // refusal takes the normal denial path; any other failure just leaves
        // the summary without the supersedes lines.
        let previousRead = null;
        function previousSubmission() {
            const current = acknowledged, key = epoch + ':' + (current && current.assessmentId);
            if (previousRead && previousRead.key === key) return previousRead.promise;
            const expected = epoch, submittedAt = current && current.submission ? Date.parse(current.submission.submittedAt) : NaN;
            const pick = function (items) {
                return items.filter(function (item) {
                    return item.status === 'submitted' && item.assessmentId !== current.assessmentId &&
                        profileMatches(item.profileRef, current.profileRef) && Date.parse(item.updatedAt) < submittedAt;
                }).sort(function (left, right) { return right.updatedAt.localeCompare(left.updatedAt); })[0] || null;
            };
            const history = !current || !current.submission ? Promise.resolve([])
                : listLoaded ? Promise.resolve(nextAfter === null ? summaries : [])
                : call('list', { limit: 50, afterAssessmentId: null }, expected).then(function (result) {
                    return result && Array.isArray(result.assessments) && result.nextAfterAssessmentId === null ? result.assessments : [];
                });
            const promise = history.then(function (items) {
                const earlier = pick(items);
                return earlier ? call('read', earlier.assessmentId, expected).then(function (result) {
                    const value = result && result.assessment;
                    return value && value.assessmentId === earlier.assessmentId && value.status === 'submitted' ? value : null;
                }) : null;
            }).catch(function (error) {
                if (live(expected) && error && (error.statusCode === 403 || error.status === 403 || error.statusCode === 401 || error.status === 401 ||
                    error.code === 'ncsc_access_denied')) deny();
                return null;
            });
            previousRead = { key: key, promise: promise };
            return promise;
        }
        function cleanDetail(value, id) {
            const profile = value && profileFor(value.profileRef);
            if (!value || !profile || value.assessmentId !== id || value.moduleId !== profile.moduleId ||
                !Array.isArray(value.responses) || value.responses.some(function (item) { return !profile.questions.some(function (question) { return question.id === item.itemId; }); })) throw new Error('ncsc_invalid_response');
            useProfile(profile);
            const result = copy(value);
            if (result.submission) {
                const outputSha256 = value.submission && value.submission.evaluation && value.submission.evaluation.outputSha256;
                const results = resultModel(result, metadata, organisationId);
                result.submission = { revision: result.submission.revision, submittedAt: result.submission.submittedAt,
                    responseSetSha256: result.submission.responseSetSha256, results: results };
                // Kept only so the plan hand-off can name this exact submission. It is not shown.
                if (results && typeof outputSha256 === 'string' && /^[a-f0-9]{64}$/.test(outputSha256)) result.submission.outputSha256 = outputSha256;
            }
            return result;
        }
        function savedAnswer(id, source) {
            const response = (source || acknowledged).responses.find(function (item) { return item.itemId === id; });
            return response ? answer(response) : { itemId: id, optionId: null, rationale: null };
        }
        function resetDrafts() {
            drafts = new Map();
            questions.forEach(function (item) { drafts.set(item.id, { value: savedAnswer(item.id), generation: ++editGeneration }); });
        }
        function dirtyEntries() {
            if (!acknowledged) return [];
            return Array.from(drafts.values()).filter(function (item) { return !equal(item.value, savedAnswer(item.value.itemId)); });
        }
        // #1582: the answers changed from the submitted ones, in question order.
        function changedAnswers() {
            if (!answerChanges || !acknowledged) return [];
            return questions.map(function (question) { return answerChanges.get(question.id); })
                .filter(function (value) { return !!value && !equal(value, savedAnswer(value.itemId)); });
        }
        function displayedAnswer(question) {
            return acknowledged.status === 'submitted' ? savedAnswer(question.id) : drafts.get(question.id).value;
        }
        // An answer counts once it can be saved: a Not applicable answer needs
        // its explanation first (#441 RANGI-14).
        function answerComplete(value) {
            const option = optionById.get(value.optionId);
            return !!option && (option.applicable || !!value.rationale && validText(value.rationale.text));
        }
        function unansweredIndex(start) {
            for (let offset = 1; offset <= questions.length; offset += 1) {
                const index = (start + offset) % questions.length;
                if (!answerComplete(displayedAnswer(questions[index]))) return index;
            }
            return -1;
        }
        function unresolvedIndex(start) {
            for (let offset = 1; offset <= questions.length; offset += 1) {
                const index = (start + offset) % questions.length;
                if ([null, 'unknown', 'not_applicable'].includes(displayedAnswer(questions[index]).optionId)) return index;
            }
            return -1;
        }
        function updateQuestionNavigation() {
            if (!live() || !acknowledged || !questionProgress) return;
            const answered = questions.filter(question => answerComplete(displayedAnswer(question))).length;
            const missing = questions.length - answered;
            questionProgress.textContent = answered + ' of ' + questions.length + ' answered · ' +
                (missing ? 'About ' + missing + ' min left' : 'Complete');
            progressArc.setAttribute('stroke-dasharray', answered + ' ' + missing);
            const control = metadata.controls.find(item => item.id === questions[activeQuestion].controlId);
            for (const step of functionSteps.querySelectorAll('button')) {
                if (step.dataset.domain === control.domainId) step.setAttribute('aria-current', 'step');
                else step.removeAttribute('aria-current');
            }
            // A jump with nowhere to go is hidden rather than shown greyed out.
            if (nextUnanswered) nextUnanswered.hidden = nextUnanswered.disabled = unansweredIndex(activeQuestion) === -1;
            if (nextUnresolved) nextUnresolved.hidden = nextUnresolved.disabled = unresolvedIndex(activeQuestion) === -1;
            if (navigationMoreToggle) navigationMoreToggle.hidden = (!nextUnanswered || nextUnanswered.hidden) && (!nextUnresolved || nextUnresolved.hidden);
            updateReviewInNavigation(!missing);
        }
        // Once every question is answered, or on the last question, the bar
        // offers Review and submit as its main button instead of leaving a
        // faint, disabled Next as the only way forward (#441 M5-02, #725).
        function updateReviewInNavigation(allAnswered) {
            if (!navigationNext || !navigationReviewSlot || !navigationReady) return;
            const last = activeQuestion === questions.length - 1;
            const offer = editable && acknowledged.status !== 'submitted' && (allAnswered || last);
            if (offer && !navigationReview) {
                navigationReview = button('Review and submit', openReview);
                navigationReview.id = 'ncsc-navigation-review';
                navigationReviewSlot.append(navigationReview);
            } else if (!offer && navigationReview) {
                navigationReview.remove(); navigationReview = null;
            }
            // On the last question Next has nowhere to go, so it leaves the bar;
            // elsewhere it stays, as a secondary button once Review is offered.
            navigationNext.hidden = last && !!navigationReview;
            navigationNext.className = navigationReview ? 'dashboard-button dashboard-button-secondary' : 'dashboard-button';
            const ready = allAnswered && !!navigationReview;
            navigationReady.hidden = !ready;
            // One Review and submit at a time: the bar's, once it offers one (the row below hides its own).
            if (controlsReview) controlsReview.hidden = !!navigationReview;
            navigationReady.textContent = ready ? 'All ' + questions.length + ' answered. Review and submit when ready.' : '';
        }
        // True while a save is running, or an automatic save is waiting for
        // the short pause and will be allowed to send this draft.
        function savingNow() {
            if (!acknowledged || acknowledged.status === 'submitted' || !editable || !dirtyEntries().length) return false;
            return busy && !!pending && pending.command.action === 'save' || autosaveTimer !== null && canAutosave(false);
        }
        function deny() {
            abortRequests(); epoch += 1; selected = null; acknowledged = null; drafts.clear(); assistanceNotes.clear(); summaries = [];
            pending = null; busy = false; loading = false; declaration = ''; scopeChoices = null; scopeGenerated = ''; errors = []; conflict = false; reviewing = false; returnToReview = null;
            finishLeave(false); view = 'denied'; statusText = ''; render();
        }
        function fixedFailure(error) {
            if (error && (error.statusCode === 403 || error.code === 'ncsc_access_denied')) { deny(); return; }
            statusText = view === 'assessment' && !acknowledged
                ? 'The saved assessment could not be loaded. Retry this assessment or go back to the list.'
                : error && error.code === 'ncsc_request_too_large'
                ? 'This assessment is too large for this operation. Your saved answers and unsaved changes on this device are still here. ' + (view === 'create' ? 'Shorten the scope description, then try again.' : acknowledged && acknowledged.revision >= SAVE_CEILING ? 'This assessment has reached its save limit. Start a new assessment with shorter explanations.' : 'Shorten one or more explanations, save your changes, then try again.')
                : error && error.code === 'ncsc_submission_unavailable' ? 'Submission is not available yet. Your saved answers remain editable.'
                : error && error.code === 'ncsc_quota_exceeded' ? quotaMessage()
                : view === 'list' ? 'The assessment service is unavailable. Retry loading the list to check your saved work.'
                : 'The assessment service is unavailable. Your unsaved changes on this device are still here.';
            updateStatus();
        }
        function allowanceExhausted() { return !!allowance && allowance.used >= allowance.limit; }
        function allowanceUsage() {
            if (allowance.limit === 0) return 'Your plan does not include assessment submissions.';
            return allowance.used + ' of ' + allowance.limit + ' assessment ' + (allowance.limit === 1 ? 'submission' : 'submissions') + ' used on your plan.';
        }
        // Plain-English plan usage, shown before anyone starts work it cannot submit.
        function allowanceNote() {
            if (!allowance) return null;
            const exhausted = allowanceExhausted();
            const note = node('p', exhausted ? 'ncsc-warning ncsc-allowance' : 'dashboard-muted ncsc-allowance', allowanceUsage() +
                (!exhausted ? '' : allowance.limit === 0 ? ' You can still open and read your saved assessments. '
                    : ' You can still open and read your saved assessments, but you cannot submit another assessment. '));
            note.id = 'ncsc-allowance';
            if (exhausted) { const contact = node('a', '', 'Contact No Fries about more submissions'); contact.href = '/contact.html'; note.append(contact); }
            return note;
        }
        function quotaMessage() {
            // The server refused because the plan's submissions are used up; keep later views consistent with that.
            if (allowance) allowance = { used: Math.max(allowance.used, allowance.limit), limit: allowance.limit };
            return (allowance && allowance.limit === 0 ? 'This assessment was not submitted. Your plan does not include assessment submissions.'
                : allowance ? 'This assessment was not submitted. All ' + allowance.limit + ' assessment submissions on your plan have been used (' + allowance.used + ' of ' + allowance.limit + ').'
                : 'This assessment was not submitted. All assessment submissions on your plan have been used.') +
                ' Your saved answers are kept and you can still read them. To ask about more submissions, contact No Fries.';
        }
        function provenance() {
            const section = node('details', 'ncsc-provenance');
            section.append(node('summary', '', 'About this questionnaire'));
            // Joel (6 Dec 2026): a few plain lines. The full limitations stay in the profile metadata.
            const licence = node('p', '', '\u00a9 Crown copyright, GCSB on behalf of the Crown, licensed under CC BY 4.0. Changes were made. This is not an NCSC certification, score or endorsement. ');
            section.append(node('p', '', questions.length + ' questions adapted by No Fries Limited from the NCSC Cyber Security Framework and Minimum Cyber Security Standards 2025, for New Zealand businesses. They cover the main areas, not every Minimum Standard requirement.'), licence);
            if (metadata.licence) {
                const link = node('a', '', metadata.licence.label + ' (opens in a new tab)');
                if (metadata.licence.url === 'https://creativecommons.org/licenses/by/4.0/') link.href = metadata.licence.url;
                link.target = '_blank'; link.rel = 'noopener noreferrer';
                licence.append(link);
            }
            if (isV2(metadata)) {
                // NZISM starting points beside each question are No Fries interpretations.
                const nzism = node('p', 'dashboard-muted', 'NZISM starting points are No Fries interpretations of NZISM v3.9 (CC BY 4.0, changes made). ');
                const link = node('a', '', 'NZISM v3.9 (opens in a new tab)'); link.href = 'https://nzism.gcsb.govt.nz/ism-document/pdf';
                link.target = '_blank'; link.rel = 'noopener noreferrer'; nzism.append(link); section.append(nzism);
            }
            return section;
        }
        // The slide for this question: why it matters, a worked example and,
        // for government work, NZISM starting points (closed by default).
        function talkingPoints(question, points) {
            const card = node('section', 'ncsc-talking-points'); card.id = 'ncsc-talking-points-' + question.id;
            const title = node('h3', '', 'Why this matters'); title.id = card.id + '-title';
            card.setAttribute('aria-labelledby', title.id);
            card.append(node('p', 'dashboard-eyebrow', 'Question ' + (questions.indexOf(question) + 1) + ' of ' + questions.length), title, node('p', '', points[0]));
            const example = node('figure', 'ncsc-talking-example');
            const caption = node('figcaption'); caption.append(node('span', '', 'Example answer: '), node('strong', '', optionById.get(points[1]) ? optionById.get(points[1]).label : ''));
            example.append(caption, node('blockquote', '', '\u201c' + points[2] + '\u201d'));
            card.append(example);
            if (points[3]) {
                const nzism = node('details', 'ncsc-talking-nzism'); nzism.id = card.id + '-nzism';
                nzism.append(node('summary', '', 'Government work: NZISM starting points'),
                    node('p', '', points[3]), node('p', '', points[4]), node('p', 'dashboard-muted', NZISM_NOTE));
                nzism.open = questionHelpOpen.get('nzism') === true;
                nzism.addEventListener('toggle', function () { questionHelpOpen.set('nzism', nzism.open); });
                card.append(nzism);
            }
            return card;
        }
        function captureFocus(region) {
            const active = doc.activeElement;
            let ancestor = active;
            while (ancestor && ancestor !== region) ancestor = ancestor.parentElement;
            if (!active || ancestor !== region) return null;
            return { id: active.id, start: active.selectionStart, end: active.selectionEnd };
        }
        function restoreFocus(region, saved, fallback) {
            if (!saved || !live()) return;
            const replacement = saved.id && region.querySelector('[id="' + saved.id + '"]');
            const target = replacement && !replacement.disabled ? replacement : saved.id === 'ncsc-save' && saveStatus && root.contains(saveStatus) ? saveStatus : fallback;
            if (!target) return;
            if (target === fallback || target === saveStatus) target.tabIndex = -1;
            target.focus({ preventScroll: true });
            if (target === replacement && typeof target.setSelectionRange === 'function' && Number.isInteger(saved.start)) {
                target.setSelectionRange(saved.start, saved.end);
            }
        }
        function render() {
            if (!live()) return;
            options.reportDetails?.clearIfStale();
            // The open assessment's own profile; the accepted one everywhere else.
            useProfile(acknowledged && !['create', 'denied'].includes(view) && profileFor(acknowledged.profileRef) || baseMetadata);
            const focused = captureFocus(root);
            const observations = root.querySelector('.ncsc-draft-observations');
            const observationsOpen = !!(observations && observations.open && acknowledged &&
                observations.dataset.assessmentId === acknowledged.assessmentId);
            const scrollX = win && win.scrollX, scrollY = win && win.scrollY;
            questionProgress = null; progressArc = null; functionSteps = null; nextUnanswered = null; nextUnresolved = null; navigationNext = null; navigationReview = null; navigationReviewSlot = null; navigationReady = null; questionRegion = null; controlsReview = null;
            if (!acknowledged || acknowledged.status === 'submitted' || !editable) { reviewing = false; returnToReview = null; }
            // Keep the live region attached so asynchronous updates change an
            // existing accessible status rather than insert prefilled content.
            Array.from(root.children).forEach(function (child) { if (child !== heading && child !== status) child.remove(); });
            errorBox = node('div', 'ncsc-errors'); errorBox.tabIndex = -1;
            content = node('section', 'ncsc-content');
            root.append(errorBox, content);
            if (view === 'denied') content.append(node('p', '', 'This assessment is not available. Reopen the dashboard through your authenticated organisation context.'));
            else if (view === 'create') renderCreate();
            else if (acknowledged) renderAssessment(observationsOpen);
            else if (view === 'assessment' && selected) renderAssessmentRead();
            else renderList();
            // Reuse the optional disclosure so open state survives save/recovery
            // renders. Stable IDs also restore keyboard focus inside it.
            root.append(provenance()); updateStatus(); renderErrors();
            if (leave) renderLeave();
            else if (submitPrompt) renderSubmitDialog();
            else restoreFocus(root, focused, heading);
            if (focused && win && typeof win.scrollTo === 'function' && Number.isFinite(scrollY)) win.scrollTo(scrollX, scrollY);
        }
        function updateStatus() {
            syncUnloadWarning();
            if (!live() || !status) return;
            // A submitted assessment is read-only; saving progress no longer applies.
            const saved = acknowledged && acknowledged.status !== 'submitted' ? savedText() : '';
            const dirty = dirtyEntries().length;
            // Keep draft feedback beside Save so changing status text cannot move its pointer target.
            status.hidden = editable && !!acknowledged && acknowledged.status !== 'submitted' && !reviewing;
            // Only a save of answers says "Saving your answers" (#699): creating the
            // assessment, before anything is answered, says what it is doing.
            status.textContent = statusText || (busy ? busyAction === 'create' ? 'Setting up your assessment.' : busyAction === 'submit' ? 'Submitting your answers.' : 'Saving your answers. ' + saved : loading ?
                view === 'assessment' && !acknowledged ? 'Loading the selected assessment.' : 'Loading assessments.'
                : savingNow() ? 'Saving…' : saved + (dirty ? 'Newer changes are not saved yet.' : ''));
            if (saveStatus && root.contains(saveStatus)) saveStatus.textContent = status.textContent;
            if (controls) controls.querySelectorAll('button').forEach(function (control) {
                if (control.dataset.mutation === 'true') control.disabled = busy || !!pending || conflict || !currentChecked;
            });
            updateQuestionNavigation();
        }
        // Plain saved status: when the draft was last saved, in NZ time. The
        // per-answer counts live only in the progress line above the question.
        function savedText() {
            return acknowledged ? 'Last saved ' + localDate(acknowledged.updatedAt) + '. ' : '';
        }
        function edited() {
            if (!pending && !busy && !conflict) statusText = '';
            scheduleAutosave(); updateStatus();
        }
        function cancelAutosave() { if (autosaveTimer !== null) { clearTimeout(autosaveTimer); autosaveTimer = null; } }
        function scheduleAutosave(delay) {
            cancelAutosave();
            if (!autosaveEnabled || !live()) return;
            const flush = delay === 0;
            autosaveTimer = setTimeout(function () { autosaveTimer = null; autosave(flush, flush); }, flush ? 0 : autosaveIdleMs);
            if (autosaveTimer && typeof autosaveTimer.unref === 'function') autosaveTimer.unref();
            updateStatus();
        }
        // Silent: an automatic save never shows validation messages, opens a
        // dialog or sends a draft the person could not save by hand.
        function canAutosave(flush) {
            if (!autosaveEnabled || !live() || !editable || !acknowledged || acknowledged.status === 'submitted' || view !== 'assessment' ||
                busy || pending || conflict || !currentChecked || reviewing && !flush || leave || !dirtyEntries().length ||
                SAVE_CEILING - acknowledged.revision <= AUTOSAVE_RESERVE) return false;
            return questions.every(function (question) {
                const value = drafts.get(question.id).value, option = optionById.get(value.optionId);
                return !option || option.applicable || !!value.rationale && validText(value.rationale.text);
            });
        }
        // One save runs at a time. A successful save schedules the next one
        // for edits made meanwhile; see perform().
        function autosave(flush, keepalive) {
            cancelAutosave();
            if (flush && busy && pending && pending.command.action === 'save') { flushQueued = true; return; }
            // Replace "Saving…" with the real state when this save cannot go.
            if (!canAutosave(flush)) { updateStatus(); return; }
            // One automatic save may need several byte-bounded requests. Budget
            // the whole draft before sending any batch, not just its first one.
            try {
                if (planBatches(dirtyEntries()).length > SAVE_CEILING - acknowledged.revision - AUTOSAVE_RESERVE) {
                    statusText = 'Automatic saving is paused to keep room for your final changes. Use Save progress to save these answers.';
                    updateStatus(); return;
                }
            } catch (error) { updateStatus(); return; }
            flushQueued = false;
            saveAll(false, keepalive, true).catch(function () {});
        }
        // The page may be discarded after either event, so the request is
        // sent with keepalive and the same cookies and headers as any save.
        function autosaveWhenHidden() { if (doc.visibilityState === 'hidden') autosave(true, true); }
        function autosaveOnPageHide() { autosave(true, true); }
        if (autosaveEnabled && typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', autosaveWhenHidden);
        if (autosaveEnabled && win && typeof win.addEventListener === 'function') win.addEventListener('pagehide', autosaveOnPageHide);
        function returnToList() {
            abortRequests(); epoch += 1; loading = false;
            acknowledged = null; selected = null; drafts.clear(); assistanceNotes.clear(); reviewing = false; returnToReview = null; answerChanges = null;
            // Validation belongs to the departed form. Clear it before the list
            // renders, because its question controls and drafts no longer exist.
            view = 'list'; declaration = ''; scopeChoices = null; scopeGenerated = ''; errors = []; statusText = ''; loadList(false);
        }
        function renderAssessmentRead() {
            const target = selected;
            if (!loading) content.append(button('Retry loading this assessment', function () {
                if (!loading && selected === target && !acknowledged) openAssessment(target);
            }));
            content.append(button('Back to assessments', function () { requestLeave(returnToList); }, 'dashboard-text-button'));
        }
        function renderList() {
            firstQuestionReminder = '';
            if (typeof options.onLocation === 'function') options.onLocation(null);
            const introduction = node('div', 'ncsc-assessment-intro');
            introduction.append(node('p', '', 'Pick up where you left off, or view the results of a submitted assessment. Only saved progress appears here.'));
            if (editable) {
                const start = button('Start an assessment', startWithDefaultScope, summaries.length ? 'dashboard-button dashboard-button-secondary' : 'dashboard-button');
                const change = button('Change scope', openScopeBuilder, 'dashboard-text-button');
                // Starting is pointless once nothing more can be submitted; say why beside the control.
                if (allowanceExhausted()) [start, change].forEach(function (item) { item.disabled = true; item.setAttribute('aria-describedby', 'ncsc-allowance'); });
                introduction.append(start, change);
            }
            const usage = allowanceNote(); if (usage) introduction.append(usage);
            content.append(introduction);
            content.append(node('p', 'dashboard-muted', 'Most recently saved or submitted first. This order applies to the assessments loaded so far.'));
            if (!loading && listLoaded && !summaries.length) content.append(node('p', '', 'No saved assessments yet.'));
            const filters = node('div', 'ncsc-assessment-filters');
            const searchLabel = node('label', '', 'Find a saved assessment'); searchLabel.htmlFor = 'ncsc-assessment-search';
            const search = node('input'); search.type = 'search'; search.id = searchLabel.htmlFor;
            search.placeholder = 'Scope, date or assessment reference'; search.value = listSearch;
            search.setAttribute('aria-describedby', 'ncsc-assessment-filter-note');
            const statusLabel = node('label', '', 'Status'); statusLabel.htmlFor = 'ncsc-assessment-status';
            const filter = node('select'); filter.id = statusLabel.htmlFor;
            [['all', 'All assessments'], ['unfinished', 'In progress'], ['submitted', 'Submitted']].forEach(function (entry) {
                const option = node('option', '', entry[1]); option.value = entry[0]; filter.append(option);
            });
            filter.value = listStatus;
            const searchField = node('div'), statusField = node('div');
            searchField.append(searchLabel, search); statusField.append(statusLabel, filter); filters.append(searchField, statusField);
            const list = node('ul', 'ncsc-assessment-list');
            const count = node('p', 'dashboard-muted'); count.setAttribute('role', 'status'); count.setAttribute('aria-atomic', 'true');
            const note = node('p', 'dashboard-muted', nextAfter !== null
                ? 'Search applies to assessments shown so far. Load more to include older saved assessments.'
                : 'Search by scope, the date created, date last saved, or assessment reference.');
            note.id = 'ncsc-assessment-filter-note';
            const empty = node('div', 'ncsc-assessment-empty');
            const emptyCopy = node('p', '');
            empty.append(emptyCopy);
            const clear = button('Clear filters', function () {
                listSearch = ''; listStatus = 'all'; search.value = ''; filter.value = 'all'; updateList(); search.focus();
            }, 'dashboard-button dashboard-button-secondary');
            empty.append(clear);
            function updateList() {
                if (!live() || view !== 'list') return;
                list.replaceChildren();
                const query = listSearch.trim().toLowerCase();
                summaries.slice().sort(function (left, right) {
                    return right.updatedAt.localeCompare(left.updatedAt) || left.assessmentId.localeCompare(right.assessmentId);
                }).forEach(function (item) {
                    const submitted = item.status === 'submitted';
                    if (listStatus === 'submitted' && !submitted || listStatus === 'unfinished' && submitted ||
                        query && ![item.assessmentId, item.createdAt, item.updatedAt, localDate(item.createdAt), localDate(item.updatedAt),
                            item.scopePopulation ? item.scopePopulation.description : ''].some(function (value) { return value.toLowerCase().includes(query); })) return;
                    const row = node('li', 'ncsc-assessment-card');
                    const heading = node('div', 'ncsc-assessment-card-heading');
                    heading.append(node('h3', '', 'Assessment started ' + localDate(item.createdAt)),
                        node('span', 'dashboard-badge', submitted ? 'Submitted' : unfinishedStatusLabel(item)));
                    const saved = node('p', 'ncsc-assessment-saved', item.progress.answered + ' of ' + item.progress.total + ' responses saved');
                    const progress = node('progress', 'ncsc-saved-progress'); progress.max = item.progress.total; progress.value = item.progress.answered;
                    progress.setAttribute('aria-label', 'Saved responses');
                    const action = submitted ? 'View results' : editable ? 'Continue assessment' : 'View assessment';
                    const open = button(action, function () { requestLeave(function () { openAssessment(item.assessmentId); }); },
                        submitted || !editable ? 'dashboard-button dashboard-button-secondary' : 'dashboard-button');
                    open.id = 'ncsc-assessment-open-' + item.assessmentId; open.dataset.assessmentId = item.assessmentId;
                    const reference = node('p', 'dashboard-muted ncsc-preserve-text', 'Last saved: ' + item.updatedAt.replace('T', ' ').replace('Z', ' UTC') + '\nAssessment reference: ' + item.assessmentId);
                    reference.id = 'ncsc-assessment-reference-' + item.assessmentId; open.setAttribute('aria-describedby', reference.id);
                    const details = node('details', 'ncsc-assessment-reference'), summary = node('summary', '', 'Saved record details');
                    summary.id = 'ncsc-assessment-details-' + item.assessmentId; details.append(summary, reference);
                    if (item.scopePopulation) row.append(node('p', 'ncsc-assessment-scope ncsc-preserve-text', item.scopePopulation.description));
                    row.append(heading, saved, progress,
                        node('p', 'dashboard-muted ncsc-assessment-date', 'Last saved ' + localDate(item.updatedAt)), open, details); list.append(row);
                });
                const matches = list.children.length;
                const submittedLoaded = summaries.some(function (item) { return item.status === 'submitted'; });
                emptyCopy.textContent = listStatus === 'submitted' && !submittedLoaded
                    ? 'No submitted assessments yet. Results appear here once an assessment is submitted.'
                    : 'No assessments match your search and status.';
                count.textContent = matches === summaries.length
                    ? summaries.length + (summaries.length === 1 ? ' assessment' : ' assessments')
                    : matches + ' of ' + summaries.length + ' assessments';
                empty.hidden = matches !== 0 || !summaries.length;
            }
            search.addEventListener('input', function () { listSearch = search.value; updateList(); });
            filter.addEventListener('change', function () { listStatus = filter.value; updateList(); });
            if (summaries.length) content.append(filters, note, count, empty);
            updateList();
            content.append(list);
            if (listLoaded && nextAfter !== null) {
                const more = button('Load more assessments', function () { loadList(true); }, 'dashboard-button dashboard-button-secondary');
                more.id = 'ncsc-assessment-more'; more.disabled = loading; content.append(more);
            }
            if (!loading && !listLoaded) content.append(button('Retry loading assessments', function () { loadList(false); }));
        }
        async function loadList(append) {
            if (!live() || loading) return;
            const previousIds = new Set(summaries.map(function (item) { return item.assessmentId; }));
            let ownsFocus = append && doc.activeElement === root.querySelector('[id="ncsc-assessment-more"]');
            let appended = false, autoStarted = false;
            function releaseFocus() { ownsFocus = false; }
            // An old empty page cannot establish that a fresh list is empty.
            // Failed replacement reads must retain an explicit retry path.
            if (!append) { listLoaded = false; summaries = []; nextAfter = null; allowance = null; }
            const expected = epoch; loading = true; statusText = ''; render();
            // The disabled loading control temporarily hands focus to the heading.
            // Any deliberate move away cancels this request's eventual handoff.
            if (ownsFocus) heading.addEventListener('blur', releaseFocus);
            try {
                const result = await call('list', { limit: 50, afterAssessmentId: append ? nextAfter : null }, expected);
                if (!result) return;
                if (result.assessments.some(function (item) { return item.moduleId !== metadata.moduleId || !profileFor(item.profileRef); })) throw new Error('ncsc_invalid_response');
                const map = new Map((append ? summaries : []).map(function (item) { return [item.assessmentId, item]; }));
                result.assessments.forEach(function (item) { map.set(item.assessmentId, copy(item)); });
                summaries = Array.from(map.values()); nextAfter = result.nextAfterAssessmentId; listLoaded = true;
                allowance = result.submissionAllowance ? copy(result.submissionAllowance) : null;
                appended = append;
                if (startNewWhenEmpty && !append && view === 'list' && !summaries.length && !allowanceExhausted()) autoStarted = true;
                startNewWhenEmpty = false;
            } catch (error) { if (live(expected)) fixedFailure(error); }
            finally {
                heading.removeEventListener('blur', releaseFocus);
                if (live(expected)) {
                    const restorePageFocus = ownsFocus && doc.activeElement === heading && view === 'list' && !leave;
                    loading = false; render();
                    if (autoStarted && !leave) startWithDefaultScope();
                    if (restorePageFocus) {
                        const list = root.querySelector('.ncsc-assessment-list');
                        const firstNew = appended && list && Array.from(list.querySelectorAll('button')).find(function (control) {
                            return !previousIds.has(control.dataset.assessmentId);
                        });
                        const target = firstNew || root.querySelector('[id="ncsc-assessment-more"]') || root.querySelector('[id="ncsc-assessment-search"]');
                        if (target && !target.disabled) target.focus();
                    }
                }
            }
        }
        async function openAssessment(id) {
            if (!live() || loading && view === 'assessment' && selected === id) return;
            abortRequests(); epoch += 1; const expected = epoch;
            selected = id; acknowledged = null; drafts.clear(); assistanceNotes.clear(); conflict = false; scopeEditing = null; scopeError = ''; answerChanges = null; answerChangeError = ''; reviewing = false; returnToReview = null; currentChecked = true; errors = []; pending = null; view = 'assessment';
            loading = true; statusText = ''; render();
            try {
                const result = await call('read', id, expected);
                if (!result) return;
                acknowledged = cleanDetail(result.assessment, id); resetDrafts();
                activeQuestion = acknowledged.status === 'submitted' ? 0 : Math.max(0, unansweredIndex(-1));
                if (id === initialAssessmentId && acknowledged.status !== 'submitted' && Number.isInteger(options.initialQuestionIndex) &&
                    options.initialQuestionIndex >= 0 && options.initialQuestionIndex < questions.length) activeQuestion = options.initialQuestionIndex;
            } catch (error) { if (live(expected)) fixedFailure(error); }
            finally {
                if (live(expected)) {
                    loading = false; render();
                    if (questionRegion && canEdit() && win.matchMedia?.('(max-width: 480px)').matches) focusQuestionStart();
                }
            }
        }
        function focusScopeStart() {
            const first = content.querySelector('[id="ncsc-scope-headcount"]');
            if (!first) return;
            first.focus({ preventScroll: true });
            // Centre the first control so its label and the introduction clear the sticky organisation bar.
            if (typeof first.scrollIntoView === 'function') first.scrollIntoView({ block: 'center' });
        }
        // #1551: a new check opens on question 1 with the whole organisation as its scope.
        // The scope builder stays one press away under "Change scope".
        function startWithDefaultScope() {
            if (!editable || busy || pending || !live() || allowanceExhausted()) return;
            view = 'create'; declaration = DEFAULT_SCOPE; scopeChoices = null; scopeGenerated = ''; errors = []; quickStart = true; render();
            createAssessment();
        }
        function openScopeBuilder() {
            if (!editable || busy || pending || !live() || allowanceExhausted()) return;
            view = 'create'; declaration = ''; scopeChoices = null; scopeGenerated = ''; errors = []; quickStart = false; render();
            focusScopeStart();
        }
        function renderQuickStart() {
            content.append(node('p', '', 'Scope: whole organisation.'));
            controls = node('div', 'ncsc-actions ncsc-create-actions');
            if (!busy && !pending) {
                const retry = button('Start the check', function () { createAssessment(); }); retry.dataset.mutation = 'true';
                controls.append(retry, button('Change scope', openScopeBuilder, 'dashboard-text-button'));
            }
            controls.append(button('Back to assessments', function () { requestLeave(returnToList); }, 'dashboard-text-button'));
            content.append(controls);
            if (pending) renderPending();
        }
        function renderCreate() {
            if (quickStart) { renderQuickStart(); return; }
            const renderedEpoch = epoch;
            if (!scopeChoices) scopeChoices = emptyScopeChoices();
            const locked = () => busy || !!pending || !live(renderedEpoch);
            content.append(node('p', '', 'Pick what this assessment covers. We write the scope statement for you, and you can edit it.'));
            const builder = node('div', 'ncsc-scope-builder');
            const meter = node('p', 'ncsc-scope-meter'); meter.id = 'ncsc-scope-meter'; meter.setAttribute('aria-live', 'polite');
            function refresh(fromChoices) {
                const done = scopeSectionsDone(scopeChoices); meter.dataset.done = String(done);
                meter.textContent = done === 5 ? 'Scope ready' : done + ' of 5 sections chosen';
                confirmReplace.hidden = true;
                if (!fromChoices) { update.hidden = input.value === scopeGenerated; return; }
                const text = composeScope(scopeChoices);
                // Rewrite the statement only while it is still ours, so hand edits are never lost.
                if (input.value === scopeGenerated) { input.value = text; declaration = text; scopeGenerated = text; edited(); update.hidden = true; }
                else update.hidden = false;
            }
            function select(key, label) {
                const field = node('label', 'ncsc-scope-field', label), control = node('select');
                control.id = 'ncsc-scope-' + key; control.append(node('option', '', 'Choose'));
                control.children[0].value = '';
                SCOPE_CHOICES[key].forEach(function (text) { const option = node('option', '', text); option.value = text; control.append(option); });
                control.value = scopeChoices[key]; control.disabled = locked();
                control.addEventListener('change', function () { if (locked()) return; scopeChoices[key] = control.value; refresh(true); });
                field.append(control); return field;
            }
            const basics = node('div', 'ncsc-scope-row');
            const home = node('label', 'ncsc-scope-check'), homeBox = node('input'); homeBox.type = 'checkbox'; homeBox.id = 'ncsc-scope-home';
            homeBox.checked = scopeChoices.homeWorking; homeBox.disabled = locked();
            homeBox.addEventListener('change', function () { if (locked()) return; scopeChoices.homeWorking = !!homeBox.checked; refresh(true); });
            home.append(homeBox, node('span', '', 'People work from home'));
            basics.append(select('headcount', 'How many people use your systems?'), select('sites', 'Sites'), home);
            builder.append(basics);
            const compact = win?.matchMedia?.('(max-width: 36rem)')?.matches;
            const more = node(compact ? 'details' : 'div', 'ncsc-scope-more');
            if (compact) {
                more.append(node('summary', '', 'More scope choices'));
                more.open = SCOPE_GROUPS.some(([key]) => scopeChoices[key].length > 0) || Boolean(scopeChoices.otherServices);
            }
            const groups = node('div', 'ncsc-scope-groups');
            more.append(groups);
            builder.append(more);
            SCOPE_GROUPS.forEach(function (group) {
                const set = node('fieldset', 'ncsc-scope-group'); set.append(node('legend', '', group[1]));
                const chips = node('div', 'ncsc-scope-chips');
                SCOPE_CHOICES[group[0]].forEach(function (text) {
                    const chip = button(text, function () {
                        if (locked()) return;
                        const list = scopeChoices[group[0]], at = list.indexOf(text);
                        if (at >= 0) list.splice(at, 1); else list.push(text);
                        chip.setAttribute('aria-pressed', String(at < 0)); refresh(true);
                    }, 'ncsc-scope-chip');
                    chip.setAttribute('aria-pressed', String(scopeChoices[group[0]].includes(text))); chip.disabled = locked();
                    chips.append(chip);
                });
                set.append(chips);
                if (group[0] === 'services') {
                    const other = node('label', 'ncsc-scope-field', 'Other online services (separate with commas)'), otherInput = node('input');
                    otherInput.id = 'ncsc-scope-other'; otherInput.value = scopeChoices.otherServices; otherInput.maxLength = 300; otherInput.readOnly = locked();
                    otherInput.addEventListener('input', function () { if (locked()) return; scopeChoices.otherServices = otherInput.value; refresh(true); });
                    other.append(otherInput); set.append(other);
                }
                groups.append(set);
            });
            content.append(builder);
            const label = node('label', 'ncsc-scope-label', 'Your scope statement'); label.setAttribute('for', 'ncsc-scope');
            // Linked to the box so keyboard and screen reader users hear it when they reach the field.
            const note = node('p', 'dashboard-muted', 'It is a snapshot of your IT. You can change it at any time, like your answers.'); note.id = 'ncsc-scope-note';
            const input = node('textarea', 'ncsc-textarea'); input.id = 'ncsc-scope'; input.value = declaration; input.rows = 6; input.readOnly = busy || !!pending;
            input.setAttribute('aria-describedby', SCOPE_DESCRIBED_BY); input.required = true;
            input.addEventListener('input', function () { if (live(renderedEpoch) && !busy && !pending) { declaration = input.value; edited(); refresh(false); } });
            input.addEventListener('keydown', function (event) {
                if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || !live(renderedEpoch)) return;
                event.preventDefault(); if (!start.disabled) createAssessment();
            });
            const update = button('Update from my choices', function () {
                if (locked()) return;
                confirmReplace.hidden = false; keep.focus();
            }, 'dashboard-text-button'); update.id = 'ncsc-scope-update'; update.hidden = true;
            const confirmReplace = node('fieldset', 'ncsc-scope-group');
            const keep = button('Keep my text', function () {
                if (locked()) return; confirmReplace.hidden = true; input.focus();
            }, 'dashboard-text-button');
            const replace = button('Replace with my choices', function () {
                if (locked() || confirmReplace.hidden) return;
                scopeGenerated = input.value; refresh(true); input.focus();
            }, 'dashboard-text-button');
            confirmReplace.append(node('legend', '', 'Replace your edited statement?'), keep, replace);
            const help = node('p', 'dashboard-muted', 'Press Ctrl+Enter, or Cmd+Enter on a Mac, to start.'); help.id = 'ncsc-scope-help';
            content.append(label, note, input, update, confirmReplace, help);
            refresh(false);
            const usage = allowanceNote(); if (usage) content.append(usage);
            // Persona run (6 Dec 2026): on a phone the scope builder is about 3,850px tall, so the
            // create button stays in view in a bar at the bottom of the screen (#1148).
            controls = node('div', 'ncsc-actions ncsc-create-actions');
            const start = button('Create assessment', createAssessment);
            if (allowanceExhausted()) { start.disabled = true; start.setAttribute('aria-describedby', 'ncsc-allowance'); }
            else start.dataset.mutation = 'true';
            controls.append(start, button('Back to assessments', function () { requestLeave(returnToList); }, 'dashboard-text-button'));
            const actionBar = node('div', 'ncsc-scope-actions');
            actionBar.append(meter, controls);
            content.append(actionBar);
            if (pending) renderPending();
        }
        // #732: "Correct answers" on a submitted assessment. Submitted records stay
        // read-only; the correction is a new assessment with the same scope and the
        // submitted answers filled in as unsaved changes. The cost is stated first.
        function correctionOffer() {
            const box = node('section', 'ncsc-correction'); box.id = 'ncsc-correction';
            const source = acknowledged;
            // #1582 (Joel, 11 Dec 2026): in the live assessment each check is one live record, so
            // changing answers saves a new version of this check instead of starting another one.
            if (answersCanChange()) {
                const change = button('Change answers', function () {
                    if (busy || pending || !live() || answerChanges !== null || scopeEditing !== null || !answersCanChange()) return;
                    answerChanges = new Map(); answerChangeError = ''; render();
                    const title = content.querySelector('[id="ncsc-change-title"]'); if (title) title.focus();
                });
                change.id = 'ncsc-change-start'; change.dataset.mutation = 'true';
                box.append(change, node('p', 'dashboard-muted', 'Your earlier answers stay in the change history.'));
                return box;
            }
            // Dashboard declutter (Joel, 10 Dec 2026): one button and one short line, no heading.
            const cost = node('p', 'dashboard-muted', allowance && allowance.limit !== null ? 'Uses 1 submission. ' + allowanceUsage() : 'This result stays in your history.');
            const start = button('Correct answers', function () {
                if (!editable || busy || pending || !live() || allowanceExhausted()) return;
                const correction = { from: source.assessmentId, answers: source.responses.map(function (response) { return answer(response); }) };
                declaration = source.scopePopulation.description; scopeChoices = null; scopeGenerated = '';
                createAssessment(correction);
            });
            start.id = 'ncsc-correction-start'; start.dataset.mutation = 'true'; box.append(start, cost);
            return box;
        }
        // After the correction's assessment exists: fill in the submitted answers
        // this profile still asks, as unsaved changes. Anything else stays blank.
        function applyCorrection(assessmentId) {
            const pendingCorrection = corrections.get(assessmentId); corrections.delete(assessmentId);
            if (!pendingCorrection) return 0;
            let filled = 0;
            pendingCorrection.answers.forEach(function (value) {
                const question = questions.find(function (item) { return item.id === value.itemId; });
                if (!question || !value.optionId || question.responseOptionIds.indexOf(value.optionId) === -1) return;
                drafts.set(question.id, { value: value, generation: ++editGeneration }); filled += 1;
            });
            statusText = filled + (filled === 1 ? ' answer' : ' answers') + ' filled in from the submitted assessment. Change what is wrong, then submit.';
            // Save them like any other edit, so leaving now keeps the filled-in answers.
            if (filled) scheduleAutosave();
            return filled;
        }
        async function createAssessment(correction) {
            if (!editable || busy || pending || !live()) return false;
            if (allowanceExhausted()) { statusText = allowanceUsage() + (allowance.limit === 0 ? '' : ' You cannot submit another assessment.'); updateStatus(); return false; }
            if (!validText(declaration)) { errors = [{ id: 'scope', message: textError(declaration, true) }]; renderErrors(true); return false; }
            errors = []; renderErrors();
            try {
                const command = client.normaliseCommand({ assessmentId: newId(), action: 'create', idempotencyKey: newId(), expectedRevision: null, payload: { scopePopulation: { description: declaration } } });
                if (correction) corrections.set(command.assessmentId, correction);
                return await perform(command, []);
            } catch (error) { fixedFailure(error); return false; }
        }
        // #1163 (Joel, 6 Dec 2026): scope is a live snapshot of key IT information,
        // editable at any time like the answers. Saving it records a new version
        // (the earlier scope stays in history and on anything already shared).
        function scopeCanChange() {
            return editable && options.liveAssessmentAvailable === true && typeof client.amend === 'function' &&
                ['created', 'in-progress', 'submitted'].includes(acknowledged.status);
        }
        function scopePanel() {
            const panel = node('details', 'ncsc-scope'); panel.id = 'ncsc-scope-panel';
            panel.open = scopeEditing !== null;
            const submitted = acknowledged.status === 'submitted';
            const version = submitted ? 'submitted version' : 'draft version';
            panel.append(node('summary', '', submitted ? 'Scope recorded with this check (locked)' : scopeCanChange() ? 'Change scope' : 'Scope of this draft'));
            if (scopeEditing === null) {
                panel.append(node('p', 'ncsc-preserve-text', acknowledged.scopePopulation.description),
                    node('p', 'dashboard-muted', 'A snapshot of your people, devices, places and online services. ' +
                        (scopeCanChange() ? 'To record a change, save a new ' + version + '.' : '')));
                if (scopeCanChange() && answerChanges === null) {
                    const edit = button('Edit scope for a new version', function () {
                        if (busy || pending || !live()) return;
                        scopeEditing = acknowledged.scopePopulation.description; scopeError = ''; render();
                        const box = content.querySelector('[id="ncsc-scope-edit-text"]'); if (box) box.focus();
                    }, 'dashboard-button dashboard-button-secondary');
                    edit.id = 'ncsc-scope-edit'; edit.dataset.mutation = 'true'; panel.append(edit);
                }
                return panel;
            }
            const label = node('label', 'ncsc-scope-label', 'People, devices, places, online services and anything left out');
            label.setAttribute('for', 'ncsc-scope-edit-text');
            const input = node('textarea', 'ncsc-textarea'); input.id = 'ncsc-scope-edit-text'; input.value = scopeEditing; input.rows = 6;
            input.readOnly = busy; input.addEventListener('input', function () { if (!busy) { scopeEditing = input.value; syncUnloadWarning(); } });
            const explanation = node('p', 'dashboard-muted', 'Saving creates and opens a new ' + version +
                ' with the updated scope. ' + (submitted ? 'This submitted result keeps its original scope.' : 'Your earlier draft keeps its original scope.'));
            explanation.id = 'ncsc-scope-edit-help';
            input.setAttribute('aria-describedby', explanation.id);
            panel.append(explanation, label, input);
            if (scopeError) { const error = node('p', 'ncsc-scope-error', scopeError); error.id = 'ncsc-scope-edit-error'; error.setAttribute('role', 'alert'); panel.append(error); }
            const actions = node('div', 'ncsc-scope-edit-actions');
            const save = button(busy ? 'Saving scope' : 'Save new ' + version, function () { saveScope(true); }); save.id = 'ncsc-scope-save'; save.disabled = busy; save.dataset.mutation = 'true';
            const cancel = button('Cancel', function () { if (busy) return; scopeEditing = null; scopeError = ''; render(); }, 'dashboard-text-button');
            cancel.disabled = busy; actions.append(save, cancel); panel.append(actions);
            return panel;
        }
        // Returns true once the new scope is saved. `reopen` false (leaving the view) skips opening the new version.
        async function saveScope(reopen = true) {
            if (busy || pending || !live() || scopeEditing === null || !scopeCanChange()) return false;
            const description = scopeEditing;
            if (!validText(description)) { scopeError = textError(description, true); render(); return false; }
            if (description === acknowledged.scopePopulation.description) { scopeEditing = null; scopeError = ''; render(); return true; }
            // Unsaved answers are not part of the saved assessment the new scope is recorded against.
            if (dirtyEntries().length) { scopeError = 'Save your answers first, then save the scope.'; render(); return false; }
            const expected = epoch, source = acknowledged;
            // A retry after an unknown outcome repeats the same amendment, so a committed one replays.
            if (!scopeAttempt || scopeAttempt.sourceId !== source.assessmentId || scopeAttempt.revision !== source.revision ||
                scopeAttempt.description !== description) {
                scopeAttempt = { sourceId: source.assessmentId, revision: source.revision, description, assessmentId: newId(), idempotencyKey: newId() };
            }
            const attempt = scopeAttempt;
            busy = true; scopeError = ''; render();
            let receipt = null;
            try {
                receipt = await client.amend(source.assessmentId, { assessmentId: attempt.assessmentId, idempotencyKey: attempt.idempotencyKey,
                    expectedRevision: source.revision, responses: [], scopePopulation: { description } });
                if (receipt?.assessment?.assessmentId !== attempt.assessmentId) receipt = null;
            } catch (error) {
                if (live(expected) && error && (error.statusCode === 403 || error.code === 'ncsc_access_denied')) { busy = false; deny(); return false; }
                receipt = null;
                // A definite refusal ends this attempt; anything else may have committed, so keep it for the retry.
                if (error && error.statusCode >= 400 && error.statusCode < 500) scopeAttempt = null;
                if (live(expected)) scopeError = error && error.statusCode === 409 && error.code !== 'ncsc_quota_exceeded'
                    ? 'This assessment changed in another window. Go back to your assessments, open it again, then change the scope.'
                    : error && error.code === 'ncsc_quota_exceeded' ? 'You have made a lot of changes today. Try again tomorrow.'
                    : 'The scope may not have saved. Try again.';
            }
            if (!live(expected)) return false;
            busy = false;
            if (!receipt) { render(); return false; }
            scopeAttempt = null; scopeEditing = null; scopeError = ''; syncUnloadWarning();
            if (!reopen) return true;
            // Answers changed while the scope was saving are carried into the new version as unsaved changes.
            const carried = dirtyEntries().map(function (entry) { return entry.value; });
            await openAssessment(receipt.assessment.assessmentId);
            if (live() && acknowledged && acknowledged.assessmentId === receipt.assessment.assessmentId) {
                if (acknowledged.status !== 'submitted' && carried.length) {
                    carried.forEach(function (value) { if (drafts.has(value.itemId)) drafts.set(value.itemId, { value: value, generation: ++editGeneration }); });
                    scheduleAutosave(); render();
                }
                statusText = 'Scope saved. You are viewing the new ' + (acknowledged.status === 'submitted' ? 'submitted version.' : 'draft version.'); updateStatus();
            }
            return true;
        }
        // #1582: changing answers on a submitted check, only in the live assessment (#948).
        function answersCanChange() {
            return editable && options.liveAssessmentAvailable === true && typeof client.amend === 'function' &&
                !!acknowledged && acknowledged.status === 'submitted';
        }
        function workingAnswer(id) { return answerChanges && answerChanges.get(id) || savedAnswer(id); }
        function stageAnswer(value) {
            if (equal(value, savedAnswer(value.itemId))) answerChanges.delete(value.itemId); else answerChanges.set(value.itemId, value);
            syncUnloadWarning();
        }
        // Every question with its submitted answer selected. Only the answers changed here are sent.
        function renderAnswerChanges() {
            const panel = node('section', 'ncsc-change'); panel.setAttribute('aria-labelledby', 'ncsc-change-title');
            const title = node('h3', '', 'Change answers'); title.id = 'ncsc-change-title'; title.tabIndex = -1;
            panel.append(title, node('p', 'dashboard-muted', 'Change any answer, then save. Your earlier answers stay in the change history.'));
            questions.forEach(function (question, index) {
                const value = workingAnswer(question.id), saved = savedAnswer(question.id), chosen = optionById.get(value.optionId);
                const set = node('fieldset', 'ncsc-answer ncsc-change-question');
                set.append(node('legend', '', 'Question ' + (index + 1) + ': ' + plainQuestion(question)));
                question.responseOptionIds.forEach(function (id) {
                    const option = optionById.get(id), label = node('label', 'ncsc-option'), input = node('input');
                    input.type = 'radio'; input.name = 'ncsc-change-' + question.id; input.id = 'ncsc-change-' + question.id + '-' + id;
                    input.value = id; input.checked = value.optionId === id; input.disabled = busy;
                    label.setAttribute('for', input.id); label.append(input, node('span', '', option.label));
                    input.addEventListener('change', function () {
                        if (!live() || busy || !input.checked || answerChanges === null) return;
                        const old = workingAnswer(question.id);
                        const text = old.rationale ? old.rationale.text : saved.optionId === id && saved.rationale ? saved.rationale.text : '';
                        stageAnswer({ itemId: question.id, optionId: id, rationale: option.applicable ? null : { text: text } });
                        render();
                    });
                    set.append(label);
                });
                if (chosen && !chosen.applicable) {
                    const label = node('label', '', 'Why this does not apply'); label.setAttribute('for', 'ncsc-change-rationale-' + question.id);
                    const reason = node('textarea', 'ncsc-textarea'); reason.id = 'ncsc-change-rationale-' + question.id; reason.rows = 3;
                    reason.value = value.rationale ? value.rationale.text : ''; reason.readOnly = busy;
                    reason.addEventListener('input', function () {
                        if (!live() || busy || answerChanges === null) return;
                        stageAnswer({ itemId: question.id, optionId: chosen.id, rationale: { text: reason.value } });
                    });
                    set.append(label, reason);
                }
                if (value.optionId !== saved.optionId) set.append(node('p', 'dashboard-muted', 'Was: ' + (optionById.get(saved.optionId)?.label || 'Not answered')));
                panel.append(set);
            });
            if (answerChangeError) {
                const error = node('p', 'ncsc-scope-error', answerChangeError); error.id = 'ncsc-change-error'; error.setAttribute('role', 'alert'); panel.append(error);
            }
            const actions = node('div', 'ncsc-scope-edit-actions');
            const save = button(busy ? 'Saving changes' : 'Save changes', function () { saveAnswerChanges(true); }); save.id = 'ncsc-change-save'; save.disabled = busy; save.dataset.mutation = 'true';
            const cancel = button('Cancel', function () {
                if (busy) return; answerChanges = null; answerChangeError = ''; render();
                const start = content.querySelector('[id="ncsc-change-start"]'); if (start) start.focus();
            }, 'dashboard-text-button');
            cancel.id = 'ncsc-change-cancel'; cancel.disabled = busy; actions.append(save, cancel); panel.append(actions);
            content.append(panel);
        }
        // The receipt must be the sealed successor of this record with every change in it (as completedAnswerOffer checks).
        function amendedAnswers(receipt, source, attempt, responses) {
            const next = receipt && receipt.assessment, profile = next && profileFor(next.profileRef);
            return !!receipt && receipt.schemaVersion === 1 && receipt.action === 'amend' && receipt.supersedesAssessmentId === source.assessmentId &&
                !!next && next.assessmentId === attempt.assessmentId && next.status === 'submitted' && !!profile &&
                !!resultModel(next, profile, organisationId) && Array.isArray(next.responses) && responses.every(function (change) {
                    const row = next.responses.find(function (item) { return item.itemId === change.itemId; });
                    return !!row && equal(answer(row), change);
                });
        }
        // Returns true once the changes are saved. `reopen` false (leaving the view) skips opening the new version.
        async function saveAnswerChanges(reopen = true) {
            if (busy || pending || !live() || answerChanges === null || !answersCanChange()) return false;
            const responses = changedAnswers();
            if (!responses.length) { answerChanges = null; answerChangeError = ''; render(); return true; }
            const missing = responses.find(function (row) { return !optionById.get(row.optionId).applicable && (!row.rationale || !validText(row.rationale.text)); });
            if (missing) {
                answerChangeError = 'Question ' + (questions.findIndex(function (item) { return item.id === missing.itemId; }) + 1) + ': ' +
                    textError(missing.rationale ? missing.rationale.text : '', false);
                render(); const box = content.querySelector('[id="ncsc-change-rationale-' + missing.itemId + '"]'); if (box) box.focus();
                return false;
            }
            const expected = epoch, source = acknowledged, key = JSON.stringify(responses);
            // A retry after an unknown outcome repeats the same amendment, so a committed one replays (as saveScope does).
            if (!answerAttempt || answerAttempt.sourceId !== source.assessmentId || answerAttempt.revision !== source.revision || answerAttempt.key !== key) {
                answerAttempt = { sourceId: source.assessmentId, revision: source.revision, key, assessmentId: newId(), idempotencyKey: newId() };
            }
            const attempt = answerAttempt;
            busy = true; answerChangeError = ''; render();
            let receipt = null;
            try {
                receipt = await client.amend(source.assessmentId, { assessmentId: attempt.assessmentId, idempotencyKey: attempt.idempotencyKey,
                    expectedRevision: source.revision, responses: responses });
                if (!amendedAnswers(receipt, source, attempt, responses)) receipt = null;
            } catch (error) {
                if (live(expected) && error && (error.statusCode === 403 || error.code === 'ncsc_access_denied')) { busy = false; deny(); return false; }
                receipt = null;
                // A definite refusal ends this attempt; anything else may have committed, so keep it for the retry.
                if (error && error.statusCode >= 400 && error.statusCode < 500) answerAttempt = null;
                if (live(expected)) answerChangeError = error && error.code === 'ncsc_quota_exceeded' ? 'You have made a lot of changes today. Try again tomorrow.'
                    : error && error.code === 'ncsc_not_applicable_rejected' ? 'A reviewer did not accept a Not applicable answer here. Give it another answer or a new reason, then save again.'
                    : error && error.statusCode === 409 ? 'This check changed in another window. Go back to your assessments, open it again, then change your answers.'
                    : '';
            }
            if (!live(expected)) return false;
            busy = false;
            if (!receipt) { answerChangeError = answerChangeError || 'Your changes may not have saved. Try again.'; render(); return false; }
            answerAttempt = null; answerChanges = null; answerChangeError = ''; syncUnloadWarning();
            if (!reopen) return true;
            await openAssessment(receipt.assessment.assessmentId);
            if (live() && acknowledged && acknowledged.assessmentId === receipt.assessment.assessmentId) {
                statusText = 'Answers saved. These are your updated results.'; updateStatus();
            }
            return true;
        }
        function renderAssessment(observationsOpen) {
            const renderedEpoch = epoch;
            const sealed = acknowledged.status === 'submitted';
            content.append(button('Back to assessments', function () { requestLeave(returnToList); }, 'dashboard-text-button'));
            content.append(scopePanel());
            if (sealed) {
                const sealedNote = node('p', 'ncsc-sealed', 'Submitted ' + localDate(acknowledged.submission.submittedAt) + '.');
                sealedNote.id = 'ncsc-sealed'; content.append(sealedNote);
                if (answerChanges !== null && answersCanChange()) { renderAnswerChanges(); return; }
                // A change in the live assessment uses no submission.
                if (editable && (answersCanChange() || !allowanceExhausted())) content.append(correctionOffer());
                renderResults(acknowledged.submission.results);
                // Only a result that actually rendered counts; "Results are unavailable" does not.
                if (acknowledged.submission.results) funnelStep('result_viewed');
                if (dirtyEntries().length) {
                    const unsent = node('details', 'ncsc-warning'); unsent.append(node('summary', '', 'Unsaved changes on this device (' + dirtyEntries().length + ')'));
                    unsent.append(node('p', '', 'These unsaved changes on this device were not part of the submission. The question form shows the saved submission separately.'));
                    dirtyEntries().forEach(function (entry) {
                        const option = optionById.get(entry.value.optionId);
                        unsent.append(node('h3', '', questionById.get(entry.value.itemId).prompt), node('p', '', option ? option.label : 'Answer cleared'));
                        if (entry.value.rationale) unsent.append(node('p', 'ncsc-preserve-text', entry.value.rationale.text));
                    }); content.append(unsent);
                }
            }
            else if (!editable) content.append(node('p', '', 'Read-only view.'));
            if (conflict) renderConflict();
            if (pending) renderPending();
            if (reviewing) { renderReview(); return; }
            if (editable && !sealed) content.classList.add('ncsc-draft-question-page');
            const header = node('div', 'ncsc-focus-header');
            functionSteps = node('ol', 'ncsc-function-steps');
            functionSteps.setAttribute('aria-label', 'Assessment functions');
            const stepsCaption = node('p', 'dashboard-muted ncsc-function-steps-caption', 'Jump to a section'); stepsCaption.id = 'ncsc-function-steps-caption';
            functionSteps.setAttribute('aria-labelledby', stepsCaption.id); functionSteps.removeAttribute('aria-label');
            for (const domain of metadata.domains) {
                const item = node('li');
                const step = button(domain.title, () => {
                    if (!live(renderedEpoch) || !content.contains(step)) return;
                    const controls = metadata.controls.filter(control => control.domainId === domain.id);
                    activeQuestion = questions.findIndex(question => controls.some(control => control.id === question.controlId));
                    renderAssessmentQuestion();
                }, 'ncsc-function-step');
                step.id = 'ncsc-step-' + domain.id;
                step.dataset.domain = domain.id;
                item.append(step); functionSteps.append(item);
            }
            const svg = name => doc.createElementNS('http://www.w3.org/2000/svg', name);
            const ring = svg('svg');
            ring.setAttribute('viewBox', '0 0 40 40'); ring.setAttribute('aria-hidden', 'true');
            const track = svg('circle'); progressArc = svg('circle');
            for (const circle of [track, progressArc]) {
                circle.setAttribute('cx', '20'); circle.setAttribute('cy', '20'); circle.setAttribute('r', '16');
                ring.append(circle);
            }
            progressArc.setAttribute('pathLength', String(questions.length));
            progressArc.setAttribute('transform', 'rotate(-90 20 20)');
            questionProgress = node('span'); questionProgress.id = 'ncsc-draft-progress';
            const progress = node('div', 'ncsc-focus-progress'); progress.append(ring, questionProgress);
            // Dashboard declutter (Joel, 10 Dec 2026): a submitted check already lists every answer
            // in its results, so the one-at-a-time viewer opens on request below them.
            let questionHost = content;
            if (sealed) {
                questionHost = node('details', 'ncsc-sealed-answers');
                questionHost.append(node('summary', '', 'Step through your answers one at a time'));
                content.append(questionHost);
            }
            header.append(stepsCaption, functionSteps, progress); questionHost.append(header);
            questionRegion = node('div', 'ncsc-question'); questionHost.append(questionRegion); renderQuestion();
            controls = node('div', 'ncsc-actions');
            if (editable && !sealed) {
                // Autosave covers most edits, so the manual Save is secondary. It
                // stays because autosave skips drafts with an N/A that has no
                // explanation, stops near the save limit and can be turned off.
                const save = button('Save progress', function () { saveAll(false); }, autosaveEnabled ? 'dashboard-button dashboard-button-secondary' : 'dashboard-button');
                save.id = 'ncsc-save'; save.dataset.mutation = 'true';
                if (!saveStatus) saveStatus = node('p', 'ncsc-save-status'); else saveStatus.remove();
                saveStatus.id = 'ncsc-save-status'; saveStatus.setAttribute('role', 'status'); saveStatus.setAttribute('aria-live', 'polite'); saveStatus.setAttribute('aria-atomic', 'true');
                controls.append(save, saveStatus);
                controls.addEventListener('pointerdown', function (event) {
                    if (save.disabled && (event.target === save || save.contains(event.target))) event.preventDefault();
                });
                if (returnToReview) {
                    const back = button('Return to review', resumeReview, 'dashboard-button dashboard-button-secondary'); back.id = 'ncsc-return-to-review';
                    controls.append(back);
                }
                // The main action below the question; Save is secondary while
                // autosave is on, so this is the one primary button (#725).
                controlsReview = button('Review and submit', openReview, autosaveEnabled ? 'dashboard-button' : 'dashboard-button dashboard-button-secondary');
                controlsReview.id = 'ncsc-actions-review'; controlsReview.hidden = !!navigationReview;
                controls.append(controlsReview);
            } else controlsReview = null;
            questionHost.append(controls);
            if (!sealed) renderDraftObservations(observationsOpen);
        }
        // Counts and navigation from acknowledged answers only. Never evaluate a
        // draft, infer a risk ranking, or reuse another assessment's baseline.
        // Replace the saved-observations panel in place after a quiet save,
        // keeping its open state; the question being answered is not rebuilt.
        function refreshDraftObservations() {
            const old = root.querySelector('.ncsc-draft-observations');
            if (!old || !acknowledged || acknowledged.status === 'submitted' || !content.contains(old)) return;
            const open = old.open && old.dataset.assessmentId === acknowledged.assessmentId;
            const focused = old.contains(doc.activeElement) ? doc.activeElement.id : '';
            renderDraftObservations(open);
            const fresh = content.children[content.children.length - 1];
            if (!fresh || fresh === old || fresh.className !== old.className) return;
            content.removeChild(fresh);
            old.replaceChildren(...Array.from(fresh.children)); old.open = open;
            if (focused) { const target = old.querySelector('[id="' + focused + '"]'); if (target) target.focus({ preventScroll: true }); }
        }
        function renderDraftObservations(expanded) {
            const panel = node('details', 'ncsc-guidance ncsc-draft-observations');
            panel.dataset.assessmentId = acknowledged.assessmentId; panel.open = expanded;
            const summary = node('summary', '', 'Saved draft observations'); summary.id = 'ncsc-draft-observations-summary';
            panel.append(summary, node('p', 'dashboard-muted', 'Last saved ' + localDate(acknowledged.updatedAt) +
                '. Only saved answers are included. Unsaved changes are not included until a save is confirmed.'));
            panel.append(node('p', '', 'These draft observations do not change any submitted baseline.'));
            const rows = questions.map(function (question, index) { return { question: question, index: index, value: savedAnswer(question.id) }; });
            const saved = rows.filter(function (row) { return row.value.optionId !== null; }).length;
            const yes = rows.filter(function (row) { return row.value.optionId === 'yes'; }).length;
            panel.append(node('p', 'ncsc-draft-observation-counts', saved + ' of ' + questions.length + ' responses saved. ' +
                yes + ' answered Yes.'));
            if (!saved) panel.append(node('p', '', 'No saved answers yet. Observations appear after answers are saved.'));
            [
                ['Reported gaps', ['no', 'partial'], consultantViewer(doc) ? 'Check what is missing and agree a next step.' : 'Check what is missing and agree a next step with your team or No Fries.'],
                ['Information to confirm', ['unknown'], 'Ask whoever looks after these systems what is in place.'],
                ['Applicability to confirm', ['not_applicable'], 'These answers say the question does not apply. Check whether it really is outside this scope. ' +
                    (isV2(metadata) ? 'They are left out of the score.' : 'They still count as not yet met.')],
                ['Not answered in this save', [null], 'Answer these questions, or choose Unknown when you cannot confirm what is in place.']
            ].forEach(function (group) {
                const matches = rows.filter(function (row) { return group[1].includes(answerGroup(row.value.optionId)); });
                const section = node('section', 'ncsc-draft-observation-group');
                section.append(node('h3', '', group[0] + ' · ' + matches.length));
                if (matches.length) {
                    section.append(node('p', '', group[2]));
                    const list = node('ul', 'ncsc-draft-observation-list');
                    matches.forEach(function (row) {
                        const control = metadata.controls.find(function (entry) { return entry.id === row.question.controlId; });
                        const label = row.value.optionId === 'not_applicable' ? 'Not applicable, to confirm' :
                            row.value.optionId === null ? 'Unanswered' : optionById.get(row.value.optionId).label;
                        const jump = button('Question ' + (row.index + 1) + ': ' + (control ? plainControlTitle(control.title) : row.question.prompt) + ' · ' + label,
                            function () { if (questionRegion) { activeQuestion = row.index; renderAssessmentQuestion(); } }, 'dashboard-text-button');
                        jump.id = 'ncsc-draft-observation-' + row.question.id;
                        const item = node('li'); item.append(jump); list.append(item);
                    });
                    section.append(list);
                }
                panel.append(section);
            });
            panel.append(node('p', 'dashboard-muted', 'Grouped by saved answer, with questions in framework order. Open a question to review its current answer, including any newer unsaved change.'));
            content.append(panel);
        }
        // "2 Unknown and 1 not applicable", leaving out a part that is zero.
        function confirmBreakdown(unknown, notApplicable) {
            return [unknown ? unknown + ' Unknown' : '', notApplicable ? notApplicable + ' not applicable' : ''].filter(Boolean).join(' and ');
        }
        // The plain-language question people answer. The framework prompt is
        // kept for reference but never replaces it where answers are shown.
        function plainQuestion(question) { return question.smallBusiness ? question.smallBusiness.question : question.prompt; }
        // The four controls No Fries adds carry a framework label in the pinned profile. On screen the
        // control is named the same way as in the Improvement Plan; the label stays in the source details.
        // Plain-words helper lines for terms people stumble on. They sit beside the pinned
        // control titles on screen only; the profile and its hashes are not touched.
        const PLAIN_MEANING = {
            'NF-NCSC-MCSS-LP-01': 'In plain words: give each person only the access their job needs, so one stolen login cannot open everything.',
            'NF-NCSC-MCSS-SC-01': 'In plain words: change the settings that come with new software and devices so they are safer from the start.',
            'NF-NCSC-MCSS-AI-01': 'In plain words: know what devices, accounts and information you have, and which matter most.',
            'NF-NCSC-MCSS-DU-01': 'In plain words: notice odd activity early, such as logins from places you do not expect.',
            'NF-NCSC-CC-AC-01': 'In plain words: only let approved programs run on business computers, so unknown programs cannot start.',
            'NF-NCSC-CC-NS-01': 'In plain words: keep important systems and backups on a separate part of your network from guests and everyday devices.'
        };
        function plainControlTitle(title) {
            return String(title || '').replace(/^No Fries Critical Control extension\s*[—–·:-]\s*/i, '').trim() || String(title || '');
        }
        function reviewState() {
            return questions.map(function (question, index) {
                const value = drafts.get(question.id).value, saved = savedAnswer(question.id), option = optionById.get(value.optionId);
                return { question: question, index: index, value: value, option: option, unsaved: !equal(value, saved),
                    cleared: value.optionId === null && saved.optionId !== null,
                    missingRationale: !!option && !option.applicable && (!value.rationale || !validText(value.rationale.text)) };
            });
        }
        function renderReview() {
            const rows = reviewState();
            const unanswered = rows.filter(function (row) { return !row.option; }).length;
            const unexplained = rows.filter(function (row) { return row.missingRationale; }).length;
            const notApplicable = rows.filter(function (row) { return row.value.optionId === 'not_applicable'; }).length;
            const toConfirm = rows.filter(function (row) { return ['unknown', 'not_applicable'].includes(row.value.optionId); }).length;
            const unsaved = rows.filter(function (row) { return row.unsaved; }).length;
            const panel = node('section', 'ncsc-review'); panel.setAttribute('aria-labelledby', 'ncsc-review-title');
            const title = node('h3', '', 'Check your answers'); title.id = 'ncsc-review-title'; title.tabIndex = -1;
            panel.append(title);
            const counts = node('ul', 'ncsc-review-counts'); counts.id = 'ncsc-review-counts';
            [(questions.length - unanswered) + ' of ' + questions.length + ' answered', unanswered + ' unanswered',
                unexplained + ' N/A ' + (unexplained === 1 ? 'answer needs' : 'answers need') + ' an explanation',
                unsaved + (unsaved === 1 ? ' answer is' : ' answers are') + ' not saved yet'].forEach(function (text) { counts.append(node('li', '', text)); });

            const blockers = [];
            if (unanswered) blockers.push('answer ' + unanswered + (unanswered === 1 ? ' question' : ' questions') + ' (Unknown is allowed)');
            if (unexplained) blockers.push('explain ' + unexplained + ' N/A ' + (unexplained === 1 ? 'answer' : 'answers'));
            const readiness = node('p', blockers.length ? 'ncsc-review-blocked' : 'ncsc-review-ready', blockers.length
                ? 'Before you can submit, ' + blockers.join(' and ') + '.'
                // Mention only what applies: no N/A sentence without N/A answers.
                : 'Every question has an answer.' + (notApplicable ? ' ' + (notApplicable === 1 ? 'Your not applicable answer has an explanation.' : 'Each not applicable answer has an explanation.') : '') +
                    (toConfirm ? ' ' + toConfirm + (toConfirm === 1 ? ' answer is' : ' answers are') + ' still to confirm (' + confirmBreakdown(toConfirm - notApplicable, notApplicable) +
                        '). You can submit with ' + (toConfirm === 1 ? 'it' : 'them') + ', but ' + (toConfirm === 1 ? 'it does' : 'they do') + ' not count as in place.' : ''));
            readiness.id = 'ncsc-review-readiness'; readiness.tabIndex = -1; panel.append(readiness);
            // Name each question that blocks submitting, with a jump to it (#669).
            const incomplete = rows.filter(function (row) { return !row.option || row.missingRationale; });
            if (incomplete.length) {
                const jumps = node('ul', 'ncsc-review-jumps'); jumps.id = 'ncsc-review-jumps';
                incomplete.forEach(function (row) {
                    const item = node('li');
                    item.append(button('Question ' + (row.index + 1) + ': ' + plainQuestion(row.question) + (row.option ? ' (needs an explanation)' : ''),
                        function () { editFromReview(row.index); }, 'dashboard-text-button'));
                    jumps.append(item);
                });
                const missing = node('details', 'ncsc-guidance');
                missing.append(node('summary', '', 'Questions to finish (' + incomplete.length + ')'), jumps);
                panel.append(missing);
            }
            const reviewDetails = node('details', 'ncsc-guidance ncsc-review-details');
            reviewDetails.append(node('summary', '', 'Completion details'), counts, glossary());
            // Usability pass (Joel, 10 Dec 2026): a bar of the draft answers in place of a count line.
            const mix = answerMix(function (question) { const row = rows.find(function (entry) { return entry.question.id === question.id; }); return row ? row.value.optionId : null; });
            mix.classList.add('ncsc-review-mix');
            panel.append(mix, reviewDetails);
            renderReviewRange(panel, rows, unanswered);
            const scope = node('section', 'ncsc-review-scope'); scope.append(node('h4', '', 'Assessment scope'), scopeText(acknowledged.scopePopulation.description));
            reviewDetails.append(scope);
            const list = node('ol', 'ncsc-review-list');
            rows.forEach(function (row) {
                const item = node('li', 'ncsc-review-item' + (row.unsaved ? ' ncsc-review-unsaved' : '') + (!row.option || row.missingRationale ? ' ncsc-review-incomplete' : ''));
                item.id = 'ncsc-review-item-' + row.question.id;
                const control = metadata.controls.find(function (entry) { return entry.id === row.question.controlId; });
                const question = node('details', 'ncsc-review-question');
                const topic = control ? plainControlTitle(questionTitle(metadata, row.question, control.title)) : 'Question';
                question.append(node('summary', '', (row.index + 1) + '. ' + topic), node('h4', '', plainQuestion(row.question)));
                item.append(question);
                // Keep the exact question and the optional framework wording with its answer.
                if (row.question.smallBusiness) {
                    const wording = node('details', 'ncsc-review-framework'); wording.append(node('summary', '', 'Full framework question'), node('p', '', row.question.prompt));
                    question.append(wording);
                }
                const answerText = row.option ? (row.option.applicable ? row.option.label : 'N/A (pending claim)') : row.cleared ? 'Unanswered (answer cleared)' : 'Unanswered';
                // A coloured chip; the "Answer:" prefix stays for screen readers.
                const answer = node('p', 'ncsc-review-answer'); answer.dataset.answer = row.option ? answerGroup(row.value.optionId) : 'none';
                answer.append(node('span', 'ncsc-review-answer-label', 'Answer:'), node('span', '', answerText));
                item.append(answer);
                if (row.option && !row.option.applicable) {
                    item.append(row.missingRationale ? node('p', 'ncsc-review-problem', 'N/A explanation missing. Add an explanation before submitting.')
                        : node('p', 'ncsc-preserve-text', 'N/A explanation: ' + row.value.rationale.text));
                }
                if (row.unsaved) item.append(node('p', 'ncsc-review-badge', 'Not saved yet'));
                const edit = button('Edit', function () { editFromReview(row.index); }, 'dashboard-text-button');
                edit.append(node('span', 'ncsc-edit-number', ' question ' + (row.index + 1)));
                edit.id = 'ncsc-review-edit-' + row.question.id; item.append(edit);
                list.append(item);
            });
            panel.append(list);
            controls = node('div', 'ncsc-actions ncsc-review-actions');
            const consequence = node('p', 'dashboard-muted', (unsaved ? 'When you submit, your ' + unsaved + ' unsaved ' + (unsaved === 1 ? 'answer is' : 'answers are') + ' saved first, then these answers are used. ' : 'When you submit, these saved answers are used. ') +
                'Your scope and answers are then locked.');
            consequence.id = 'ncsc-review-consequence';
            const confirm = button('Save and submit assessment', requestSubmit); confirm.id = 'ncsc-review-submit'; confirm.dataset.mutation = 'true'; confirm.setAttribute('aria-describedby', consequence.id);
            controls.append(confirm, button('Back to questions', closeReview, 'dashboard-text-button'));
            if (allowanceExhausted()) panel.append(allowanceNote());
            panel.append(consequence, controls);
            content.append(panel);
        }
        function renderReviewRange(panel, rows, unanswered) {
            const pendingRows = rows.filter(function (row) { return row.value.optionId === 'not_applicable'; });
            const section = node('section', 'ncsc-review-range'); section.id = 'ncsc-review-range';
            section.setAttribute('aria-labelledby', 'ncsc-review-range-title');
            const heading = node('h4', '', 'Projected implementation range'); heading.id = 'ncsc-review-range-title'; section.append(heading);
            const method = node('details', 'ncsc-guidance ncsc-review-method');
            method.append(node('summary', '', 'How this is scored'));
            const count = pendingRows.length;
            // Mention not applicable answers only when there are some (#297).
            if (count) section.append(node('p', '', count + (count === 1 ? ' answer' : ' answers') + ' marked not applicable' + (isV2(metadata) ? '.' : ', to confirm.')));
            if (unanswered) {
                section.append(node('p', '', 'Answer ' + unanswered + ' more ' +
                    (unanswered === 1 ? 'question' : 'questions') + ' to see your projected range.'));
            } else {
                const range = projectRange(metadata, rows) || { lower: null, upper: null };
                const shown = range.lower === null ? 'not scored' : range.lower === range.upper ? percentDisplay(range.lower) : percentDisplay(range.lower) + '–' + percentDisplay(range.upper);
                const value = node('p', '', 'With your current answers, reported implementation would be ' + shown + '.'); value.id = 'ncsc-review-range-value';
                section.append(value);
                if (range.lower !== null && range.lower !== range.upper) method.append(node('p', '', implementationExplanation(isV2(metadata))));
                if (count && isV2(metadata)) {
                    const weight = notApplicableWeight(rows.map(function (row) { return row.value; }));
                    if (weight.leftOutQuestions) method.append(node('p', '', notApplicableLeftOut(weight.leftOutQuestions)));
                    method.append(node('p', '', notApplicableWeightNote(weight)));
                }
                else if (count) {
                    const widened = percentTenths(count * creditUnits('unknown', 1).upper, rows.length * 2);
                    method.append(node('p', '', 'Answers marked not applicable, to confirm, are not counted as in place: they add nothing to the lower figure and full credit to the upper figure. Yours widen the range by ' +
                        (widened / 10).toFixed(1) + ' percentage points.'));
                }
            }
            if (count) {
                method.append(node('p', '', notApplicableRule(isV2(metadata)) + ' If you can say what is in place, change the answer to Yes, Partial or No.'));
                const list = node('ul', 'ncsc-review-pending-list');
                pendingRows.forEach(function (row) {
                    const change = button('Change question ' + (row.index + 1), function () { editFromReview(row.index); }, 'dashboard-text-button');
                    change.id = 'ncsc-review-pending-edit-' + row.question.id;
                    const item = node('li'); item.append(change); list.append(item);
                });
                method.append(list);
            }
            method.append(node('p', 'dashboard-muted', 'This is a preview of your draft. The results page shows the figures calculated from the submitted answers.'));
            section.append(method);
            panel.append(section);
        }
        function focusTarget(target) {
            if (!target || !live()) return;
            if (['H3', 'LEGEND'].includes(String(target.tagName).toUpperCase())) target.tabIndex = -1;
            target.focus();
        }
        function openReview() {
            if (!live() || !editable || !acknowledged || acknowledged.status === 'submitted' || leave) return;
            autosave(true);
            reviewing = true; returnToReview = null; errors = []; render();
            focusTarget(content.querySelector('.ncsc-review-blocked') || content.querySelector('[id="ncsc-review-title"]'));
        }
        function closeReview() {
            if (!live() || !reviewing) return;
            reviewing = false; returnToReview = null; render();
            focusTarget(questionRegion && questionRegion.querySelector('legend'));
        }
        function editFromReview(index) {
            if (!live() || !reviewing || !Number.isInteger(index) || index < 0 || index >= questions.length) return;
            reviewing = false; returnToReview = questions[index].id; activeQuestion = index; render();
            focusTarget(questionRegion && questionRegion.querySelector('legend'));
        }
        function resumeReview() {
            if (!live() || !returnToReview || !acknowledged || acknowledged.status === 'submitted') return;
            const id = returnToReview; reviewing = true; returnToReview = null; errors = []; render();
            focusTarget(content.querySelector('[id="ncsc-review-edit-' + id + '"]') || content.querySelector('[id="ncsc-review-title"]'));
        }
        function canEdit() { return editable && acknowledged && acknowledged.status !== 'submitted' && !conflict && !(pending && pending.command.action === 'submit'); }
        // The same source Overview uses for "Plan this": this displayed submission, not the latest or the first saved plan.
        function displayedPlanSource() {
            const detail = acknowledged, submission = detail && detail.submission, profile = detail && detail.profileRef;
            const outputSha256 = submission && submission.outputSha256;
            const keys = ['frameworkId', 'frameworkVersion', 'profileId', 'profileVersion', 'catalogueSha256', 'sourceCatalogueSha256'];
            if (!detail || detail.status !== 'submitted' || !submission || !submission.results) return null;
            if (typeof detail.assessmentId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(detail.assessmentId)) return null;
            if (!Number.isSafeInteger(detail.revision) || detail.revision < 0 || detail.revision > 128) return null;
            if (typeof detail.revisionSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(detail.revisionSha256)) return null;
            if (typeof outputSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(outputSha256)) return null;
            if (!profile || typeof profile !== 'object') return null;
            const profileRef = {};
            for (let index = 0; index < keys.length; index += 1) {
                const key = keys[index], item = profile[key];
                if (typeof item !== 'string' || !item || item.length > 200 || key.endsWith('Sha256') && !/^[a-f0-9]{64}$/.test(item)) return null;
                profileRef[key] = item;
            }
            return { assessmentId: detail.assessmentId, revision: detail.revision, revisionSha256: detail.revisionSha256, profileRef: profileRef, outputSha256: outputSha256 };
        }
        function renderResults(results) {
            const token = epoch, assessment = acknowledged.assessmentId;
            options.reportDetails?.begin(() => live(token) && view === 'assessment' && selected === assessment);
            const section = node('section', 'ncsc-results'); section.setAttribute('aria-label', 'Assessment results');
            section.append(node('h2', '', 'Assessment results'));
            const countOf = function (ids) { return questions.filter(function (question) { return ids.includes(answerGroup(savedAnswer(question.id).optionId)); }).length; };
            const toFix = countOf(['no', 'partial']), toCheck = countOf(['unknown', 'not_applicable']);
            const plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : many); };
            content.append(section);
            const campaign = resultsCampaign(win);
            // The score leads: one card with the figure and a bar, before any lists.
            const panel = results ? node('div', 'ncsc-result-detail') : section;
            if (results) {
                const columns = node('div', 'ncsc-result-columns');
                columns.append(renderScorecard(results), panel);
                section.append(columns);
            }
            if (toFix || toCheck) panel.append(node('p', 'ncsc-verdict', 'You have ' + plural(toFix, 'gap', 'gaps') + ' to fix and ' + plural(toCheck, 'answer', 'answers') + ' to check.'));
            const reportJumps = node('div', 'dashboard-group-links');
            if (results && options.openResultDetails) reportJumps.append(button('Explore saved NCSC details',
                () => options.openResultDetails(assessment)));
            reportJumps.setAttribute('role', 'group');
            reportJumps.setAttribute('aria-label', 'Result reports');
            const handoff = node('div', 'ncsc-followup-summary');
            const boardExportGate = options.boardExportGate || (content => content());
            // Keep the same gated anchor and keyboard focus while one shared probe settles.
            const showOffer = !consultantViewer(doc);
            const availability = showOffer ? enquiryAvailable(win) : null;
            let offered = false;
            const resultHelp = (label, full = false) => {
                const slot = node('div', full ? 'picture-next-steps-help' : 'ncsc-results-contact');
                if (full && campaignOfferBridge[campaign]) slot.append(node('p', '', campaignOfferBridge[campaign]));
                slot.append(node('p', 'picture-offer', MANAGED_SECURITY_OFFER));
                // The link only opens the public contact page, so it is not behind the details gate.
                slot.append((() => {
                    const link = node('a', 'dashboard-button');
                    function show(available) {
                        link.textContent = available ? 'Fix these with us' : 'Email hello@nofries.nz';
                        link.href = available ? '/contact.html?service=managed_it' : 'mailto:hello@nofries.nz';
                        if (label) link.setAttribute('aria-label', link.textContent + ': ' + label);
                    }
                    show(false);
                    availability.then(available => { if (live()) show(available); });
                    return link;
                })());
                const pricing = node('a', '', 'See pricing and what’s included'); pricing.href = '/pricing#pricing-managed-it';
                slot.append(pricing);
                return slot;
            };
            // #1551: everything after the lead sits in closed drop-downs, in one fixed order, so Results is short.
            // Without a score there is no lead, so the sections stay open on the page.
            const fold = title => {
                if (!results) return panel;
                const details = node('details', 'ncsc-results-fold');
                details.append(node('summary', '', title)); panel.append(details);
                return details;
            };
            function appendBoardSummary(target) {
                const section = node('section', 'ncsc-board-next-step picture-summary');
                const copied = node('p', 'dashboard-muted'); copied.setAttribute('role', 'status');
                const heading = node('h3', '', 'Share this assessment summary'); heading.id = 'ncsc-board-summary-heading';
                section.append(heading);
                if (options.boardExportGate) section.append(node('p', 'dashboard-muted',
                    'Your profile identifies who prepared the copy or printout of this assessment.'));
                section.append(boardExportGate(details => boardSummaryBlock(node, button, win, acknowledged, metadata, 'ncsc-board-summary', copied, undefined, undefined, topGaps(results, metadata), previousSubmission(), options.displayName, results, details, options.liveAssessmentAvailable)), copied);
                // #1551: screen only, outside the details gate, the printed paper and the copied text.
                if (showOffer && results && topGaps(results, metadata).length) section.append(gapFixLink(node, '', 'Want us to fix these?'));
                if (campaign === 'board' && topGaps(results, metadata, 1).length) {
                    section.append(node('p', '', 'Use a reported gap to agree a next action, an owner and a date with your board.'),
                        button('Go to your top gaps', function () {
                            focusTarget(panel.querySelector('[id="ncsc-results-top-gaps"]'));
                        }, 'dashboard-button dashboard-button-secondary'));
                }
                target.append(section);
            }
            // The lead: score (in the card beside this panel), the top three gaps, one offer and the plan link.
            const lead = results ? leadGaps(results, metadata) : undefined;
            if (results) {
                panel.append(rankedGapSection(node, results, metadata, 'ncsc-results-top-gaps', undefined, lead, showOffer ? '' : gapHelp(doc), { introduction: false, confirmNext: false, fixLink: showOffer }));
                if (showOffer) { panel.append(resultHelp('', true)); offered = true; }
                appendPlanFollowUp(panel);
            }
            if (campaign === 'scam') {
                const payment = questionnaireAnswers(acknowledged, metadata).items.find(item => item.id === 'payment-checks');
                const section = node('section', 'ncsc-payment-next-step');
                section.append(node('h3', '', payment.answer === 'No' ? 'Payment-check gap and next step' : 'Check payment changes safely'),
                    node('p', '', payment.answer === 'No'
                        ? 'Your saved No answer reports a gap in checking payment and bank-detail changes through a trusted, separate route.'
                        : 'Confirm how payment and bank-detail changes are checked. These saved answers do not establish a payment-check gap.'));
                const paymentChecks = node('ol');
                paymentChecks.append(
                    node('li', '', 'Pause the payment when the account details change.'),
                    node('li', '', 'Call a number already in your records. Do not use contact details from the new request.'),
                    node('li', '', 'Record who confirmed the details and when. If you cannot confirm the change, do not pay yet.'));
                section.append(paymentChecks);
                panel.append(section);
                if (showOffer && !offered) { panel.append(resultHelp('', true)); offered = true; }
            }
            if (results) panel.append(reportJumps);
            if (results && results.domains.length) fold('Score by NCSC function').append(functionScores(results));
            const followUps = fold('Follow-ups');
            const unconfirmed = results ? confirmNext(results, metadata) : [];
            if (unconfirmed.length) followUps.append(confirmNextSection(node, unconfirmed, lead, 'ncsc-results-top-gaps'));
            // Point to the actual list. Critical Not applicable answers can affect
            // the range without appearing in the list of "I don't know" answers.
            if (results && (toCheck || toFix)) {
                const label = unconfirmed.length ? 'Review ' + plural(unconfirmed.length, 'unknown answer', 'unknown answers')
                    : toCheck ? 'Review follow-ups' : 'See what to fix first';
                const action = button(label, () => {
                    const target = unconfirmed.length ? followUps.querySelector('h4') : toCheck ? followUps.querySelector('summary')
                        : panel.querySelector('[id="ncsc-results-top-gaps"]');
                    if (toCheck) followUps.open = true;
                    if (unconfirmed.length) target.tabIndex = -1;
                    focusTarget(target);
                    target.scrollIntoView?.({ block: 'center' });
                }, 'dashboard-button ncsc-result-action');
                section.querySelector('.ncsc-result-metric-main').append(action);
            }
            renderNextSteps(followUps, lead, toCheck, handoff);
            if (results && options.appendFrameworkComparison) options.appendFrameworkComparison(fold('Compare checks'));
            // The board summary is on Results for every visit, not only when a campaign tag survived sign-up (#441 G04).
            // With Board Reports ready, the board document lives there (link above), not in a second drop-down here.
            if (!root.dataset.boardReportsRoute && (results || campaign === 'board' || campaign === 'insurance')) appendBoardSummary(fold('Board summary'));
            const sources = new Map();
            const pack = submittedAnswerPack(acknowledged, metadata);
            if (pack) renderQuestionnaireAnswers(panel, results, fold('Insurer answers'), pack, sources);
            if (!results) {
                panel.append(node('p', 'ncsc-warning', 'Results are unavailable for this submission. Your saved answers remain below. Reopen the assessment to try again.'),
                    button('Retry loading results', async function () {
                        if (loading) return; const expected = epoch; await refreshCurrent(false, expected); if (live(expected)) render();
                    }, 'dashboard-button dashboard-button-secondary'));
                return;
            }
            // Link only to rendered report headings, opening the drop-down that holds each one.
            // The controls within each report keep their own gates.
            const boardRoute = root.dataset.boardReportsRoute;
            // Usability review 12 Dec: one control per output. The drop-downs below already hold the
            // summary and the insurer answers, so the only shortcut left is to Board Reports when it exists.
            const destinations = boardRoute ? [['Board summary', 'ncsc-board-summary-heading']] : [];
            for (const [label, id] of destinations) {
                if (label === 'Board summary') {
                    const link = node('a', 'dashboard-text-button', label);
                    link.href = '#' + boardRoute;
                    link.addEventListener('click', function (event) {
                        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        requestLeave(() => { win.location.hash = link.hash; });
                    });
                    reportJumps.append(link);
                    continue;
                }
                const heading = panel.querySelector('[id="' + id + '"]');
                if (heading) reportJumps.append(button(label, () => {
                    openFolds(heading, panel);
                    const preview = heading.parentElement.querySelector('.board-paper-preview');
                    if (preview) preview.open = true;
                    focusTarget(heading);
                }, 'dashboard-text-button'));
            }
            reportJumps.hidden = !reportJumps.children.length;
            panel.append(scoreDetails(results));
            if (isV2(metadata)) fold('NZISM references').append(nzismView(panel, results, sources));
            const questionDetails = fold('Every answer');
            results.domains.forEach(function (domain) {
                const detail = node('details', 'ncsc-result-domain'); detail.append(node('summary', '', domain.title + ' — ' + domain.attainment));
                // One drop-down per function. Topics inside it are headed sections, not more drop-downs.
                domain.controls.forEach(function (control) {
                    const item = node('section', 'ncsc-result-control'); item.append(node('p', 'ncsc-result-control-title', plainControlTitle(control.title) + ' — ' + control.attainment));
                    control.questions.forEach(function (question) {
                        const prompt = node('h4', '', question.prompt);
                        prompt.id = 'ncsc-source-' + question.itemId; prompt.tabIndex = -1;
                        item.append(prompt, node('p', '', 'Saved answer: ' + question.answer + '. Weight: ' + question.weight + '.'));
                        if (question.rationale) item.append(node('p', 'ncsc-preserve-text', 'Why it is marked not applicable: ' + question.rationale));
                        const back = node('div');
                        sources.set(question.itemId, { prompt, back });
                        item.append(back);
                        [['Suggested next actions', question.actions], ['Useful evidence', question.examples]].forEach(function (group) {
                            const heading = node('h4', '', group[0]);
                            if (group[0] === 'Suggested next actions') { heading.id = 'ncsc-improvement-' + question.itemId; heading.tabIndex = -1; }
                            item.append(heading); const list = node('ul'); group[1].forEach(function (text) { list.append(node('li', '', text)); }); item.append(list);
                        });
                    }); detail.append(item);
                }); questionDetails.append(detail);
            });
        }
        // The view consumes the same evaluated rows as Every answer. A reference
        // has no score and cannot decide whether a government control applies.
        function nzismView(panel, results, sources) {
            const section = node('section', 'ncsc-nzism-view');
            const pin = metadata.profileRef;
            section.append(node('h3', '', 'NZISM for government work'),
                node('p', '', 'Check the controls your agency or customer requires. These topic links do not establish compliance or certification.'),
                node('p', 'dashboard-muted', 'No Fries NCSC check ' + pin.profileVersion + ' · Submitted ' +
                    localDate(acknowledged.submission.submittedAt) + '. Answers and evidence below belong to that check.'),
                node('p', 'dashboard-muted', 'No Fries interpretation of NZISM v3.9, November 2025. © Crown, GCSB. CC BY 4.0, changes made.'));
            const field = node('label', 'dashboard-field', 'Find a topic, control or CID');
            const filter = node('input');
            filter.type = 'search';
            filter.autocomplete = 'off';
            field.append(filter);
            const count = node('p', 'dashboard-muted');
            count.setAttribute('role', 'status');
            const list = node('ul', 'dashboard-attention-list');
            const entries = [], missing = [];
            for (const domain of results.domains) for (const control of domain.controls) for (const question of control.questions) {
                const source = questions.find(q => q.id === question.itemId);
                const title = plainControlTitle(questionTitle(metadata, source, control.title)).replace(': ', ' · ');
                const points = TALKING_POINTS[question.itemId];
                if (!points?.[3]) { missing.push(title); continue; }
                const references = points[3], item = node('li', 'dashboard-attention-item');
                const manual = node('a', '', 'NZISM v3.9 · ' + references);
                manual.href = 'https://nzism.gcsb.govt.nz/ism-document/pdf';
                manual.setAttribute('aria-label', manual.textContent + ' (PDF opens in a new tab)');
                manual.target = '_blank';
                manual.rel = 'noopener noreferrer';
                const jump = button('View NCSC answer', function () {
                    const saved = sources.get(question.itemId);
                    if (!saved) return;
                    saved.back.replaceChildren(button('Back to NZISM references', function () {
                        const target = list.contains(item) ? jump : filter;
                        openFolds(target, panel);
                        focusTarget(target);
                    }, 'dashboard-text-button'));
                    openFolds(saved.prompt, panel);
                    focusTarget(saved.prompt);
                }, 'dashboard-text-button');
                jump.setAttribute('aria-label', 'View NCSC answer for ' + title);
                item.append(node('h4', '', title), manual,
                    node('p', '', 'Saved answer · ' + question.answer),
                    node('p', '', 'Evidence · ' + question.evidence),
                    node('p', 'picture-scope', points[4]), jump);
                // Index each number in abbreviated ranges such as 16.7.42.C.01–03.
                const expanded = references.replace(/(\d+\.\d+\.\d+\.C\.)(\d\d)–(\d\d)/g, (_, prefix, first, last) =>
                    Array.from({ length: Number(last) - Number(first) + 1 }, (v, i) => prefix + String(Number(first) + i).padStart(2, '0')).join(' '));
                entries.push({ item, terms: [title, references, expanded].join(' ').toLowerCase() });
            }
            function search() {
                const term = (filter.value || '').trim().toLowerCase();
                const matching = entries.filter(entry => entry.terms.includes(term));
                count.textContent = matching.length ? matching.length + ' of ' + entries.length + ' linked answers' :
                    'No matching answers. Try a topic or control number.';
                list.replaceChildren(...matching.map(entry => entry.item));
            }
            filter.addEventListener('input', search);
            search();
            section.append(field, count, list);
            if (missing.length) section.append(node('p', 'dashboard-muted', 'Topics without a mapping · ' + missing.join(' · ')));
            return section;
        }
        // Open every drop-down between a target and the panel, so a jump or a printout shows it.
        function openFolds(target, panel) {
            for (let parent = target.parentElement; parent && parent !== panel; parent = parent.parentElement) {
                if (parent.tagName === 'DETAILS') parent.open = true;
            }
        }
        // A bar drawn from the figures already shown as text, so it is hidden from screen readers.
        function meter(lowerTenths, upperTenths) {
            const bar = node('span', 'ncsc-meter'); bar.setAttribute('aria-hidden', 'true');
            const clamp = value => Math.max(0, Math.min(100, value));
            if (Number.isFinite(upperTenths) && upperTenths > lowerTenths) {
                const range = node('span', 'ncsc-meter-range'); range.style.width = clamp(upperTenths / 10) + '%'; bar.append(range);
            }
            if (Number.isFinite(lowerTenths)) { const fill = node('span', 'ncsc-meter-fill'); fill.style.width = clamp(lowerTenths / 10) + '%'; bar.append(fill); }
            return bar;
        }
        function displayTenths(display) { const value = parseFloat(String(display || '')); return Number.isFinite(value) ? Math.round(value * 10) : null; }
        function renderScorecard(results) {
            const card = node('section', 'ncsc-scorecard'); card.setAttribute('aria-label', 'Your score at a glance');
            card.classList.add('check-headline'); card.tabIndex = -1;
            const metrics = node('div', 'ncsc-result-metrics'); card.append(metrics);
            function metric(title, value, valueClass) {
                const item = node('section', 'ncsc-result-metric'); item.append(node('h3', '', title), node('p', valueClass, value));
                metrics.append(item);
                return item;
            }
            const headline = headlines.ncsc(results);
            const main = metric('What you have in place', headline?.headline || 'Result unavailable', 'ncsc-result-value');
            main.classList.add('ncsc-result-metric-main');
            if (headline?.band) main.append(headlines.bandBadge(doc, headline.band));
            if (headline && enoughAnswersToEstimate(results)) {
                main.append(meter(displayTenths(results.lowerDisplay), displayTenths(results.upperDisplay)));
                if (headline.note) main.append(node('p', 'ncsc-result-upper', headline.note));
            } else if (headline) {
                main.append(node('p', '', results.unknown + ' answers still to confirm. Only ' + results.completed + ' of ' + results.total +
                    ' answers are Yes, Partial or No. Most answers are Unknown or Not applicable, so the range is too wide to be useful. Range so far: ' + results.attainment + '.' +
                    (editable && !allowanceExhausted() ? ' Start a new assessment once more answers are known.' : '')));
            }
            // #1551 item 6: the one statement on screen, under the score.
            main.append(node('p', 'ncsc-result-basis', 'Based on your own answers.'));
            // #1127 (persona run, 6 Dec 2026): a check answered all "I don't know" read
            // "0 of 16 answered", as if nothing had been sent. Lead with what was submitted.
            // v2 leaves a non-critical Not applicable answer out of total, so add it back to count what was submitted.
            const submittedMetric = metric('Answer totals', submittedCount(results) + ' submitted' + (results.notApplicable ? ' (' + results.notApplicable + ' not applicable)' : ''), 'ncsc-submitted-count');
            submittedMetric.append(node('p', '', results.completed + ' of ' + results.total + ' answered Yes, Partial or No (' + results.completion + ').'));
            submittedMetric.classList.add('ncsc-answer-totals');
            submittedMetric.append(answerMix());
            return card;
        }
        // Each NCSC function as a bar, shown in its own drop-down under the lead (#1551).
        function functionScores(results) {
            const list = node('ul', 'ncsc-function-bars');
            results.domains.forEach(function (domain) {
                const item = node('li');
                item.append(node('span', 'ncsc-function-name', domain.title), meter(domain.lowerPercentTenths, domain.upperPercentTenths), node('span', 'ncsc-function-value', domain.attainment));
                list.append(item);
            });
            return list;
        }
        // Dashboard declutter (Joel, 10 Dec 2026): a bar of the saved answers in place of a paragraph.
        // The legend carries the same counts as text, so the bar itself is hidden from screen readers.
        function answerMix(optionFor) {
            const groups = [['yes', 'Yes'], ['partial', 'Partial'], ['no', 'No'], ['unknown', 'Unknown'], ['not_applicable', 'Not applicable']];
            const counts = new Map(groups.map(group => [group[0], 0]));
            questions.forEach(function (question) {
                const group = answerGroup(optionFor ? optionFor(question) : savedAnswer(question.id).optionId);
                if (counts.has(group)) counts.set(group, counts.get(group) + 1);
            });
            const total = Array.from(counts.values()).reduce((sum, count) => sum + count, 0);
            const wrap = node('div', 'answer-mix');
            if (!total) return wrap;
            const bar = node('div', 'answer-mix-bar'); bar.setAttribute('aria-hidden', 'true');
            const legend = node('ul', 'answer-mix-legend');
            groups.forEach(function (group) {
                const count = counts.get(group[0]);
                if (!count) return;
                const part = node('span', 'answer-mix-' + group[0]); part.style.flexGrow = String(count); bar.append(part);
                const key = node('li', 'answer-mix-' + group[0]); key.append(node('strong', '', String(count)), node('span', '', ' ' + group[1])); legend.append(key);
            });
            wrap.append(bar, legend);
            return wrap;
        }
        // After the gaps and the offer, so the next step is plain: plan the gaps.
        // The link carries this submission, so an older saved plan is not offered in its place.
        function appendPlanFollowUp(panel) {
            const planSource = displayedPlanSource();
            if (typeof options.openImprovement !== 'function' || !planSource) return;
            const follow = node('section', 'ncsc-plan-followup');
            const link = node('a', 'dashboard-button dashboard-button-secondary', 'Make your improvement plan'); link.href = '#improvement-plan';
            link.addEventListener('click', function (event) {
                event.preventDefault();
                if (live()) options.openImprovement(planSource);
            });
            follow.append(link);
            panel.append(follow);
            if (typeof options.hasPlan === 'function') Promise.resolve().then(() => options.hasPlan(planSource)).then(exists => {
                if (exists === true && live() && root.contains(follow)) link.textContent = 'Open improvement plan';
            }, () => {});
        }
        // How the figures are worked out: one drop-down at the end, not paragraphs between the results.
        function scoreDetails(results) {
            const details = node('details', 'ncsc-result-method ncsc-results-fold');
            details.append(node('summary', '', 'How the score works'),
                node('p', '', 'Risk priority: Not calculated. Suggested actions follow framework order, not risk order. Trend: Not shown here. To compare submitted assessments, ' +
                    (options.openResultDetails ? 'open the saved NCSC details.' : 'use Change over time on the Overview.')));
            if (results.lowerCreditUnits !== results.upperCreditUnits) details.append(node('p', '', implementationExplanation(isV2(metadata))));
            if (results.notApplicable) details.append(node('p', '', notApplicableLeftOut(results.notApplicable, results.notApplicableConfirmed)));
            if (results.notApplicableNote) details.append(node('p', '', results.notApplicableNote));
            // results.unknown already includes answers marked not applicable, so state one total.
            details.append(node('p', '', results.unknown ? 'Answers still to confirm: ' + results.unknown + ' (' + confirmBreakdown(results.unknown - results.pending, results.pending) + ').'
                : 'Every answer is confirmed as Yes, Partial or No' + (results.notApplicable ? ', or marked not applicable.' : '.')));
            if (results.notConfirmedNotApplicable) details.append(node('p', '', 'Answers still to confirm include ' + results.notConfirmedNotApplicable +
                ' marked not applicable on a critical question. ' + NA_RULE_V2));
            details.append(node('p', '', isV2(metadata)
                ? 'Each question has a weight from 1 to 3, shown below. Yes, in place and checked earns its full weight, Partly in place half, Sometimes a quarter and No nothing. Extra login methods earn from 30% for text or email codes to full weight for a passkey or security key. The lower end gives I don\'t know nothing; the upper end gives it full weight. ' + NA_RULE_V2 + ''
                : 'No Fries weights every question equally: Yes earns 1, Partial 0.5 and No 0. The lower end gives answers still to confirm 0; the upper end gives them 1. Not applicable answers count as not yet met, and they stay in your result. There is no review that changes that.'));
            return details;
        }
        function renderNextSteps(panel, gaps, toCheck, handoff) {
            // Top gaps are already shown as cards above, so this list starts after them (no repeats, no drop-down).
            const section = node('section', 'ncsc-next-steps');
            const shown = new Set((Array.isArray(gaps) ? gaps : []).map(gap => gap.itemId));
            // In a drop-down its summary is the heading.
            if (String(panel.tagName).toUpperCase() !== 'DETAILS') {
                const heading = node('h3', '', shown.size ? 'Other follow-ups' : 'Suggested follow-ups'); heading.id = 'ncsc-next-steps-heading'; section.setAttribute('aria-labelledby', heading.id);
                section.append(heading);
            }
            const list = node('ol'), summary = providerSummary(acknowledged, metadata, gaps, consultantViewer(doc));
            const rest = summary.items.filter(entry => !shown.has(entry.itemId));
            rest.forEach(function (entry) {
                const item = node('li'); item.append(node('strong', '', entry.title)); if (entry.owner) item.append(node('p', 'dashboard-muted', entry.owner)); item.append(node('p', '', entry.action)); list.append(item);
            });
            const followUpCount = list.children.length;
            if (toCheck && !consultantViewer(doc)) section.append(node('p', 'dashboard-muted', 'Not sure who to ask? No Fries can check these with you.'));
            if (followUpCount > 3) Array.prototype.forEach.call(list.children, function (item, index) { if (index >= 3) item.hidden = true; });
            if (followUpCount) section.append(list);
            if (followUpCount > 3) {
                const items = Array.prototype.slice.call(list.children);
                const more = button('Show all ' + followUpCount + ' follow-ups', function () {
                    items.forEach(function (item) { item.hidden = false; });
                    more.remove();
                    // The button is gone, so keep keyboard focus on the first follow-up it revealed.
                    items[3].tabIndex = -1; items[3].focus();
                }, 'dashboard-button dashboard-button-secondary');
                section.append(more);
            }
            if (!summary.items.length) section.append(node('p', '', consultantViewer(doc) ? 'Every answer is Yes. Check these answers and agree when to review them.' : 'You answered Yes throughout. No Fries can check these answers with you and agree when to review them.'));
            else if (!followUpCount) section.append(node('p', '', 'Nothing else to follow up beyond the gaps above.'));
            const label = node('label', '', 'Copy this summary into an email or document'); label.htmlFor = 'ncsc-provider-summary';
            const input = node('textarea', 'ncsc-textarea'); input.id = label.htmlFor; input.readOnly = true; input.rows = 8; input.value = summary.text;
            // The text shows only if copying fails, so it can be selected by hand.
            label.hidden = true; input.hidden = true;
            const copied = node('p', 'dashboard-muted'); copied.setAttribute('role', 'status');
            const actions = node('div', 'picture-toolbar');
            actions.append(button('Copy summary', function () { copySummary(win, input, copied, function () { label.hidden = false; input.hidden = false; }); }, 'dashboard-button dashboard-button-secondary'));
            // Paper gets the summary itself, not the whole dashboard (#662): title,
            // scope, date and the follow-ups, with no navigation or account details.
            const printed = node('pre', 'picture-summary-print', summary.text); printed.setAttribute('aria-hidden', 'true');
            if (win && typeof win.print === 'function') actions.append(button('Print these results', function () { printOnly(win, printed); }, 'dashboard-button dashboard-button-secondary'));
            handoff.append(actions, printed, copied, label, input);
            section.append(handoff);
            panel.append(section);
        }
        function draftLibrary(actions, status, section, pack, source) {
            if (!editable || typeof options.reviewedAnswers !== 'function') return;
            const secondary = 'dashboard-button dashboard-button-secondary';
            const active = () => live() && root.contains(actions) && acknowledged === source;
            const message = error => error?.message === 'draft_changed' ?
                'The check or saved answer changed. Reopen Results to review it.' : 'Saved drafts are unavailable. Try again.';
            const open = button('Review and reuse answers', async () => {
                open.disabled = true;
                status.textContent = 'Loading drafts…';
                try {
                    const { answers } = await options.reviewedAnswers(source);
                    if (!active()) return;
                    const rows = Array.from(section.querySelectorAll('li'));
                    for (const item of pack.items) {
                        const row = rows.find(el => el.getAttribute('data-answer-id') === item.id);
                        if (!row) continue;
                        const box = node('div', 'ncsc-questionnaire-answer-controls');
                        const saved = answers.find(answer => answer.id === item.id);
                        const start = button(saved ? 'Review saved draft' : 'Review draft', () => edit(box, item, saved, start), secondary);
                        box.append(start); row.append(box);
                    }
                    status.textContent = 'Copy all, print and CSV use the check answers.';
                    open.hidden = true;
                    section.querySelector('.ncsc-answer-list')?.querySelector('button')?.focus();
                } catch (error) {
                    if (active()) { status.textContent = message(error); open.disabled = false; }
                }
            }, secondary);
            actions.append(open);
            function edit(box, item, saved, start) {
                const field = node('textarea', 'ncsc-textarea');
                field.rows = 4; field.maxLength = 1000; field.value = item.answer;
                field.setAttribute('aria-label', 'Draft for ' + item.question);
                const basis = 'NCSC self-assessment · ' + localDate(source.submission.submittedAt);
                const current = [basis, item.sourceQuestion, item.answer, item.followUp].filter(Boolean).join('\n');
                let reuse = false;
                box.replaceChildren(node('p', 'dashboard-muted', basis + ' · ' + item.sourceQuestion));
                const notice = node('p', 'dashboard-muted'); notice.setAttribute('role', 'status');
                const review = node('input'); review.type = 'checkbox';
                const label = node('label'); label.append(review, node('span', '', ' I reviewed this draft against our settings.'));
                const valid = () => active() && root.contains(box) && box.contains(field);
                const refresh = () => { save.disabled = !review.checked || !field.value.trim(); };
                const reset = () => { review.checked = false; refresh(); notice.textContent = ''; };
                if (saved) {
                    const changed = saved.sourceAssessmentId !== source.assessmentId || saved.sourceRevisionSha256 !== source.revisionSha256 ||
                        saved.question !== item.question || saved.originalAnswer !== item.answer || saved.followUp !== item.followUp;
                    const previous = [changed && 'Earlier check · ' + localDate(saved.submittedAt),
                        saved.wordingReviewedAt && 'Original review · ' + localDate(saved.wordingReviewedAt),
                        changed && saved.question !== item.question && saved.question,
                        changed && saved.originalAnswer, changed && saved.followUp,
                        'Draft reviewed ' + localDate(saved.reviewedAt), saved.answer].filter(Boolean).join('\n');
                    box.append(node('p', 'ncsc-preserve-text', previous));
                    if (saved.question === item.question && saved.sourceQuestionId === item.sourceQuestionId) {
                        box.append(button('Use previous wording', () => {
                            reuse = true; field.value = saved.answer; reset(); field.focus();
                        }, secondary));
                    }
                }
                const cancel = button('Cancel', () => { box.replaceChildren(start); start.focus(); }, secondary);
                const save = button('Save reviewed draft', async () => {
                    const answer = field.value.trim();
                    if (!review.checked || !answer || !valid()) return;
                    const command = { id: item.id, revisionSha256: source.revisionSha256, answer, reviewed: true, reuse, expectedVersion: saved?.version || 0 };
                    const controls = Array.from(box.querySelectorAll('button')).concat(field, review);
                    controls.forEach(el => { el.disabled = true; });
                    notice.textContent = 'Saving…';
                    try {
                        const receipt = await options.reviewedAnswers(source, command);
                        if (!valid()) return;
                        const copy = button('Copy reviewed draft', async () => {
                            copy.disabled = true;
                            try {
                                const fresh = await options.reviewedAnswers(source);
                                if (!active() || !root.contains(copy)) return;
                                const latest = fresh.answers.find(row => row.id === item.id);
                                if (!latest || latest.version !== receipt.version || latest.answer !== answer || latest.sourceAssessmentId !== source.assessmentId ||
                                    latest.sourceRevisionSha256 !== source.revisionSha256) throw new Error('draft_changed');
                                const origin = latest.wordingReviewedAt && 'Wording from the check on ' + localDate(latest.wordingSubmittedAt) +
                                    ', reviewed ' + localDate(latest.wordingReviewedAt);
                                field.value = [item.question, answer, current, origin, 'Reviewed ' + localDate(latest.reviewedAt),
                                    pack.attribution, pack.licenceUrl].filter(Boolean).join('\n');
                                copySummary(win, field, notice, () => { field.hidden = false; });
                            } catch (error) { notice.textContent = message(error); }
                            finally { copy.disabled = false; }
                        }, secondary);
                        field.disabled = false; field.readOnly = true; field.hidden = true;
                        notice.textContent = 'Draft saved for this organisation.';
                        box.replaceChildren(notice, node('p', 'ncsc-preserve-text', answer), copy, field);
                        copy.focus();
                    } catch (error) {
                        if (!valid()) return;
                        controls.forEach(el => { el.disabled = false; }); reset(); notice.textContent = message(error);
                    }
                });
                field.addEventListener('input', reset); review.addEventListener('change', refresh); refresh();
                const actions = node('div'); actions.append(save, cancel);
                box.append(field, label, actions, notice); field.focus();
            }
        }
        // Shown once (#717): the heading, then Copy, Print and CSV, then the answers. Links reach the whole panel.
        function renderQuestionnaireAnswers(panel, results, into, pack, sources) {
            const section = node('section', 'ncsc-questionnaire-answers');
            const title = node('h3', '', 'Answers for your insurer or customer questionnaire');
            title.id = 'ncsc-questionnaire-answers-title'; section.setAttribute('aria-labelledby', title.id);
            const scope = 'Scope: ' + acknowledged.scopePopulation.description;
            section.append(title);
            const gated = typeof options.questionnaireExportGate === 'function';
            if (gated) section.setAttribute('data-export-ready', 'false');
            function exports() {
                const controls = node('div', 'ncsc-questionnaire-answer-controls');
                const actions = node('div', 'picture-toolbar');
                const text = [title.textContent, scope, ...pack.items.map(item =>
                    item.question + '\n' + item.answer + (item.followUp ? '\nNext step: ' + item.followUp : '')), pack.note].join('\n\n');
                const status = node('p', 'dashboard-muted'); status.setAttribute('role', 'status');
                const input = node('textarea', 'ncsc-textarea'); input.id = 'ncsc-questionnaire-answer-text';
                input.setAttribute('aria-label', 'Answers to copy'); input.rows = 12; input.readOnly = true; input.hidden = true;
                input.value = text;
                function selectText() {
                    input.hidden = false; input.focus(); if (typeof input.select === 'function') input.select();
                    status.textContent = 'Summary selected. Press Ctrl+C or Cmd+C to copy it.';
                }
                actions.append(button('Copy all', async function () {
                    try {
                        await win.navigator.clipboard.writeText(text);
                        input.hidden = true;
                        status.textContent = 'Summary copied.';
                    } catch (_) { selectText(); }
                }, 'dashboard-button dashboard-button-secondary'));
                // The answers sit in a closed drop-down on screen; open it so the printout holds every answer.
                if (win && typeof win.print === 'function') actions.append(button('Print answers', () => {
                    openFolds(section, panel);
                    printOnly(win, section);
                }, 'dashboard-button dashboard-button-secondary'));
                const csv = node('a', 'dashboard-button dashboard-button-secondary', 'Download CSV');
                // Only maintained questionnaire text goes into cells, never free-text assessment fields.
                const rows = [['Question', 'Draft answer', 'Next step'], ...pack.items.map(item => [item.question, item.answer, item.followUp || ''])];
                const contents = rows.map(row => row.map(cell => '"' + cell.replace(/"/g, '""') + '"').join(',')).join('\r\n');
                csv.setAttribute('href', 'data:text/csv;charset=utf-8,' + encodeURIComponent(contents));
                csv.setAttribute('download', 'questionnaire-answers.csv');
                actions.append(csv); controls.append(actions, status, input);
                draftLibrary(actions, status, section, pack, acknowledged);
                if (gated) section.setAttribute('data-export-ready', 'true');
                return controls;
            }
            section.append(gated ? options.questionnaireExportGate(exports) : exports(), node('p', '', scope), node('p', '', pack.note));
            const first = resultsCampaign(win) === 'supplier' && pack.items.find(item => item.followUp);
            if (first) section.append(button('Jump to the first answer to verify', () => focusTarget(section.querySelector('[id="ncsc-supplier-first-evidence"]')), 'dashboard-button dashboard-button-secondary'));
            const list = node('ol', 'ncsc-answer-list');
            const total = pack.items.length;
            const remaining = pack.items.filter(item => item.followUp).length;
            const review = node('div', 'ncsc-questionnaire-answer-controls');
            const count = node('p', '', remaining + ' of ' + total + ' answers to check.');
            count.setAttribute('role', 'status');
            review.append(count);
            if (remaining && remaining < total) {
                const filter = button('Show only answers to check', function () {
                    const filtered = !list.classList.contains('ncsc-to-check');
                    if (filtered) list.classList.add('ncsc-to-check');
                    else list.classList.remove('ncsc-to-check');
                    filter.textContent = filtered ? 'Show all answers' : 'Show only answers to check';
                    count.textContent = filtered ? 'Showing only answers to check (' + remaining + ' of ' + total + ').' :
                        remaining + ' of ' + total + ' answers to check.';
                }, 'dashboard-button dashboard-button-secondary');
                review.append(filter, node('p', 'dashboard-muted', 'Copy, print and CSV include all answers.'));
            }
            section.append(review);
            pack.items.forEach(function (item, index) {
                const row = node('li', item.followUp ? '' : 'ncsc-checked-row'); row.setAttribute('data-answer-id', item.id);
                row.value = index + 1;
                const question = node('h4', '', item.question);
                if (item === first) { question.id = 'ncsc-supplier-first-evidence'; question.tabIndex = -1; }
                row.append(question, node('p', '', item.answer));
                if (item.followUp) {
                    const mapped = results && item.sourceQuestionId;
                    const action = node('p', '', item.followUp);
                    action.id = 'ncsc-pack-next-' + item.id; action.tabIndex = -1;
                    const link = node('a', '', mapped ? 'View source question and next steps' : 'See what to check');
                    const targetId = mapped ? 'ncsc-source-' + item.sourceQuestionId : action.id;
                    link.href = '#' + targetId;
                    if (!mapped) { action.hidden = true; link.setAttribute('aria-expanded', 'false'); link.setAttribute('aria-controls', action.id); }
                    link.addEventListener('click', function (event) {
                        event.preventDefault();
                        const source = sources.get(item.sourceQuestionId);
                        if (mapped && !source) return;
                        const target = mapped ? source.prompt : action;
                        if (mapped) {
                            // Several drafts can share one source. Return to the row that opened it.
                            source.back.replaceChildren(button('Back to this insurer answer', function () {
                                openFolds(question, panel);
                                question.tabIndex = -1;
                                focusTarget(question);
                            }, 'dashboard-text-button'));
                        } else { target.hidden = false; link.setAttribute('aria-expanded', 'true'); }
                        openFolds(target, panel);
                        focusTarget(target);
                    });
                    row.append(link, action);
                }
                list.append(row);
            });
            section.append(list, node('footer', '', pack.attribution));
            into.append(section);
        }
        function renderQuestion() {
            if (!live() || !questionRegion || !acknowledged) return;
            if (!restoringQuestion && typeof options.onLocation === 'function') options.onLocation({ assessmentId: acknowledged.assessmentId, questionIndex: activeQuestion });
            abortAssistance();
            const focused = captureFocus(questionRegion);
            questionRegion.replaceChildren();
            const renderedEpoch = epoch;
            const question = questions[activeQuestion];
            // Browse back to earlier blanks without treating later, unseen questions as skipped.
            const skipped = questions.slice(0, activeQuestion).filter(item => !displayedAnswer(item).optionId);
            const ring = progressArc.parentElement;
            const progress = ring.parentElement;
            const skippedMenu = editable && acknowledged.status !== 'submitted' && skipped.length ? node('details', 'ncsc-guidance') : null;
            if (skippedMenu) {
                const label = 'Skipped questions (' + skipped.length + ')';
                const summary = node('summary', '', label);
                summary.id = 'ncsc-skipped-questions';
                skippedMenu.append(summary);
                for (const item of skipped) {
                    const index = questions.indexOf(item);
                    skippedMenu.append(button('Question ' + (index + 1) + ': ' + plainQuestion(item), function () {
                        if (!live() || !questionRegion.contains(skippedMenu)) return;
                        activeQuestion = index; renderAssessmentQuestion();
                    }, 'dashboard-text-button'));
                }
                const link = node('a');
                link.href = '#ncsc-skipped-questions';
                link.title = label;
                link.setAttribute('aria-describedby', summary.id);
                link.append(questionProgress);
                link.addEventListener('click', function (event) {
                    event.preventDefault();
                    if (!live() || !questionRegion.contains(skippedMenu)) return;
                    skippedMenu.open = true;
                    focusTarget(summary);
                });
                progress.replaceChildren(ring, link);
            } else progress.replaceChildren(ring, questionProgress);
            const entry = acknowledged.status === 'submitted' ? { value: savedAnswer(question.id) } : drafts.get(question.id);
            const control = metadata.controls.find(function (item) { return item.id === question.controlId; });
            const domain = metadata.domains.find(function (item) { return control && item.id === control.domainId; });
            const layout = node('div', 'ncsc-focus-layout');
            const answers = node('div', 'ncsc-focus-answers');
            const draftColumn = editable && acknowledged.status !== 'submitted' ? node('div', 'ncsc-question-column') : null;
            if (draftColumn) draftColumn.append(answers);
            layout.append(draftColumn || answers); questionRegion.append(layout);
            answers.append(node('p', 'dashboard-eyebrow', [domain && domain.title, control && plainControlTitle(control.title)].filter(Boolean).join(' · ')));
            if (activeQuestion !== 0 || !draftColumn) firstQuestionReminder = '';
            if (firstQuestionReminder) answers.append(node('p', 'dashboard-muted', firstQuestionReminder));
            // The worked examples describe the accepted profile's questions and answers only.
            const inputGuidance = isV2(metadata) ? undefined : QUESTION_INPUT_GUIDANCE[question.id];
            const sealed = acknowledged.status === 'submitted';
            // #1551: every v2 question carries its own plain-words line; it replaces the framework summary under the question.
            const plainLine = question.plainWords ? 'In plain words: ' + question.plainWords : control && PLAIN_MEANING[control.id];
            const plainHint = !sealed && !question.smallBusiness && !inputGuidance && plainLine;
            if (plainLine && !plainHint) answers.append(node('p', 'dashboard-muted ncsc-plain-meaning', plainLine));
            // A stable id lets a save that re-renders the page keep focus on the
            // question text instead of dropping it to the page heading.
            const legend = node('legend', '', plainQuestion(question));
            legend.id = 'ncsc-question-text'; legend.tabIndex = -1;
            const fieldset = node('fieldset', 'ncsc-answer'); fieldset.append(legend);
            if (sealed || !question.smallBusiness) {
                const hint = node('p', 'ncsc-input-guidance' + (plainHint ? ' ncsc-plain-meaning' : ''), sealed ? 'This is the answer you submitted. ' + (answersCanChange() ? 'Use Change answers to update it.' : 'Submitted answers cannot be changed.')
                    : inputGuidance ? inputGuidance.consider : plainHint || question.guidance && question.guidance.summary || question.prompt);
                hint.id = 'ncsc-input-guidance-' + question.id; fieldset.setAttribute('aria-describedby', hint.id); fieldset.append(hint);
            }
            // The choices follow the question directly. The example, checks, full
            // framework wording and answer meanings sit in one native disclosure
            // after them, closed by default at every width (#720) so the choices and
            // Next stay in view; the person's own open or closed choice is remembered.
            const help = node('details', 'ncsc-question-help'); help.id = 'ncsc-question-help-' + question.id;
            help.append(node('summary', '', 'Help with this question'));
            if (question.smallBusiness) {
                help.append(node('p', 'ncsc-input-example', 'Example: ' + question.smallBusiness.example));
                const checks = node('ul');
                question.smallBusiness.checks.forEach(function (text) { checks.append(node('li', '', text)); });
                help.append(node('h3', '', 'What to check'), checks,
                    node('h3', '', 'Full framework question'), node('p', '', question.prompt));
            } else if (isV2(metadata) && question.id === 'NF-NCSC-CC-SV-01-Q1') {
                help.append(node('p', '', question.guidance.summary));
            }
            const meanings = node('div', 'ncsc-help-answers'); meanings.append(node('h3', '', 'What the answers mean'));
            const meaningList = node('ul');
            question.responseOptionIds.forEach(function (id) {
                const option = optionById.get(id); const item = node('li');
                item.append(node('strong', '', option.label + ': '), node('span', '', ANSWER_GUIDANCE[id] + (id === 'not_applicable' ? ' ' + notApplicableRule(isV2(metadata), question.id) : ''))); meaningList.append(item);
            });
            meanings.append(meaningList); help.append(meanings);
            help.open = questionHelpOpen.has(question.id) ? questionHelpOpen.get(question.id) : false;
            help.addEventListener('toggle', function () { if (live(renderedEpoch)) questionHelpOpen.set(question.id, help.open); });
            if (acknowledged.status === 'submitted') fieldset.append(node('p', 'dashboard-badge', 'Your answer: ' + (optionById.get(entry.value.optionId)?.label || 'Not answered')));
            const tiles = node('div', 'ncsc-answer-tiles'); fieldset.append(tiles);
            const writable = canEdit();
            question.responseOptionIds.forEach(function (id) {
                const option = optionById.get(id); const label = node('label', 'ncsc-option');
                const input = node('input'); input.type = 'radio'; input.name = 'ncsc-answer-' + question.id; input.id = 'ncsc-answer-' + question.id + '-' + id;
                input.value = id; input.checked = entry.value.optionId === id; input.disabled = !writable;
                const title = node('strong', '', option.label); title.id = input.id + '-label';
                const definition = node('span', 'dashboard-muted ncsc-option-help', TILE_HINT[id]); definition.id = input.id + '-help';
                input.setAttribute('aria-labelledby', title.id); input.setAttribute('aria-describedby', definition.id);
                const description = node('span'); description.append(title, node('br', 'ncsc-option-break'), definition);
                label.setAttribute('for', input.id); label.append(input, description);
                input.addEventListener('change', function () {
                    if (!live(renderedEpoch) || !writable || !canEdit() || !input.checked) return;
                    const old = drafts.get(question.id).value;
                    const firstAnswer = questions.every(function (item) { return displayedAnswer(item).optionId === null; });
                    drafts.set(question.id, { value: { itemId: question.id, optionId: id, rationale: option.applicable ? null : { text: old.rationale ? old.rationale.text : '' } }, generation: ++editGeneration });
                    renderQuestion(); edited();
                    if (firstAnswer) funnelStep('first_answer');
                    const current = questionRegion.querySelector('[id="' + input.id + '"]'); if (current) current.focus();
                    scheduleAdvance(question, id);
                });
                tiles.append(label);
            });
            // Arrow keys move between answers in a radio group, so they choose without moving on.
            tiles.addEventListener('keydown', function (event) { arrowPick = /^Arrow/.test(event && event.key || ''); });
            answers.append(fieldset);
            const selectedOption = optionById.get(entry.value.optionId);
            if (selectedOption && !selectedOption.applicable) {
                const label = node('label', '', 'Why this does not apply'); label.setAttribute('for', 'ncsc-rationale-' + question.id);
                const rationale = node('textarea', 'ncsc-textarea'); rationale.id = 'ncsc-rationale-' + question.id; rationale.value = entry.value.rationale ? entry.value.rationale.text : '';
                rationale.rows = 6; rationale.required = true; rationale.readOnly = !writable;
                // Say at once why the answer is not saved yet, instead of only when Save progress is pressed.
                const needed = node('p', 'ncsc-rationale-needed', autosaveEnabled ? 'Add an explanation to save this answer.' : 'Add an explanation before you save this answer.');
                needed.id = 'ncsc-rationale-needed-' + question.id;
                const showNeeded = function () {
                    needed.hidden = !writable || validText(rationale.value) || errors.some(function (item) { return item.id === question.id; });
                    rationale.setAttribute('aria-describedby', (needed.hidden ? '' : needed.id + ' ') + 'ncsc-rationale-help-' + question.id);
                };
                showNeeded();
                const scopeHelp = writable && inputGuidance && inputGuidance.notApplicable ? inputGuidance.notApplicable + ' ' : '';
                const help = node('p', 'dashboard-muted', scopeHelp + 'Explain why this does not apply, in up to 4,000 characters. ' + notApplicableRule(isV2(metadata), question.id)); help.id = 'ncsc-rationale-help-' + question.id;
                rationale.addEventListener('input', function () {
                    if (!live(renderedEpoch) || !writable || !canEdit()) return;
                    drafts.set(question.id, { value: { itemId: question.id, optionId: selectedOption.id, rationale: { text: rationale.value } }, generation: ++editGeneration });
                    showNeeded(); edited();
                });
                answers.append(label, needed, rationale, help);
            }
            if (writable) {
                const clear = button('Clear answer', function () {
                    drafts.set(question.id, { value: { itemId: question.id, optionId: null, rationale: null }, generation: ++editGeneration }); renderQuestion(); edited();
                }, 'dashboard-text-button');
                clear.id = 'ncsc-clear-answer'; answers.append(clear);
            }
            const side = node('aside', 'ncsc-focus-help'); side.setAttribute('aria-label', 'Question guidance');
            const points = isV2(metadata) && TALKING_POINTS[question.id];
            const rationale = points?.[0] || question.guidance?.summary;
            if (rationale) {
                const context = node('section', 'ncsc-question-context assessment-desktop-only');
                context.append(node('h3', '', 'Why this matters'), node('p', '', rationale));
                side.append(context);
            }
            if (points) {
                const examples = node('details', 'ncsc-guidance');
                examples.append(node('summary', '', 'See examples'), talkingPoints(question, points));
                const key = 'example-' + question.id;
                examples.open = questionHelpOpen.get(key) === true;
                examples.addEventListener('toggle', function () { if (live(renderedEpoch)) questionHelpOpen.set(key, examples.open); });
                side.append(examples);
            }
            side.append(help); layout.append(side);
            const guidance = node('details', 'ncsc-guidance'); guidance.append(node('summary', '', 'Guidance and evidence examples'));
            if (inputGuidance) guidance.append(node('p', 'ncsc-input-example', 'Example: ' + inputGuidance.example));
            if (question.guidance) {
                guidance.append(node('p', '', question.guidance.summary));
                [['Evidence examples', question.guidance.evidenceExamples], ['Starting actions', question.guidance.startingActions]].forEach(function (pair) {
                    guidance.append(node('h3', '', pair[0])); const list = node('ul'); (pair[1] || []).forEach(function (text) { list.append(node('li', '', text)); }); guidance.append(list);
                });
            }
            guidance.append(node('p', 'dashboard-muted', 'Evidence examples are records you can consult to check your answer.'));
            if (Array.isArray(question.sources) && question.sources.length) {
                guidance.append(node('h3', '', 'Why we ask'), node('p', 'dashboard-muted', metadata.sourceDisclosure));
                const sources = node('ul');
                question.sources.forEach(function (source) {
                    // Keep the protected assessment open while consulting official guidance.
                    let url;
                    try { url = new URL(source.url); } catch (_) { return; }
                    if (url.protocol !== 'https:' || url.hostname !== 'www.ncsc.govt.nz' || url.port ||
                        url.username || url.password || url.search || url.hash) return;
                    const link = node('a', '', source.title + ' (opens in a new tab)');
                    link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
                    const item = node('li'); item.append(link, node('span', '', ' · Catalogue source verified ' + source.lastVerifiedAt)); sources.append(item);
                });
                guidance.append(sources);
            }
            help.append(guidance);
            renderAssistance(question, writable, side);
            if (!sealed) side.append(glossary());
            const nav = node('div', 'ncsc-question-navigation ncsc-navigation-static');
            const previous = button('Previous question', function () {
                if (questionRegion.contains(previous) && activeQuestion > 0) { activeQuestion -= 1; renderAssessmentQuestion(); }
            }, 'dashboard-button dashboard-button-secondary'); previous.disabled = activeQuestion === 0;
            const next = button('Next question', function () {
                if (questionRegion.contains(next) && activeQuestion < questions.length - 1) { activeQuestion += 1; renderAssessmentQuestion(); }
            }); next.disabled = activeQuestion === questions.length - 1;
            // Fixed slots, filled by updateReviewInNavigation, so nothing in the
            // bar is moved (and focus is kept) when the last answer arrives.
            const reviewSlot = node('span', 'ncsc-navigation-review-slot');
            const ready = node('p', 'ncsc-navigation-ready'); ready.id = 'ncsc-navigation-ready'; ready.hidden = true;
            ready.setAttribute('role', 'status');
            const navigationActions = node('div', 'ncsc-navigation-actions'); navigationActions.append(previous, next, reviewSlot);
            nav.append(ready);
            navigationNext = next; navigationReview = null; navigationReviewSlot = reviewSlot; navigationReady = ready;
            // Narrow screens group the two jump buttons under More. DOM order is the tab order.
            const more = node('div', 'ncsc-navigation-more ncsc-navigation-collapsed'); more.id = 'ncsc-navigation-more';
            const moreToggle = button('More', function () {
                const expanded = moreToggle.getAttribute('aria-expanded') !== 'true';
                moreToggle.setAttribute('aria-expanded', String(expanded));
                more.classList[expanded ? 'remove' : 'add']('ncsc-navigation-collapsed');
            }, 'dashboard-button dashboard-button-secondary ncsc-navigation-more-toggle');
            moreToggle.id = 'ncsc-navigation-more-toggle'; navigationMoreToggle = moreToggle; moreToggle.setAttribute('aria-expanded', 'false'); moreToggle.setAttribute('aria-controls', more.id);
            navigationActions.append(moreToggle, more);
            nextUnanswered = null;
            if (acknowledged.status !== 'submitted') {
                const jump = button('Next unanswered question', function () {
                    if (!questionRegion.contains(jump)) return;
                    const index = unansweredIndex(activeQuestion);
                    if (index !== -1) { activeQuestion = index; renderAssessmentQuestion(); }
                }, 'dashboard-text-button');
                nextUnanswered = jump; more.append(jump);
            }
            const unresolved = button('Next question still to confirm', function () {
                if (!questionRegion.contains(unresolved)) return;
                const index = unresolvedIndex(activeQuestion);
                if (index !== -1) { activeQuestion = index; renderAssessmentQuestion(); }
            }, 'dashboard-text-button');
            nextUnresolved = unresolved; more.append(unresolved);
            nav.append(navigationActions);
            (draftColumn || questionRegion).append(nav);
            if (skippedMenu) (draftColumn || questionRegion).append(skippedMenu);
            updateQuestionNavigation();
            stopNavigationFit();
            const header = functionSteps.parentElement;
            const fitNavigation = function () {
                if (!nav.isConnected) { stopNavigationFit(); return; }
                header.classList[win && header.offsetHeight > win.innerHeight / 3 ? 'add' : 'remove']('ncsc-stepper-static');
            };
            fitNavigation();
            // Re-check when the header changes size (text size) or the screen does
            // (rotation, browser bars); stopped when the question is replaced.
            const watcher = win && typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(fitNavigation) : null;
            if (watcher) watcher.observe(header);
            if (win && typeof win.addEventListener === 'function') win.addEventListener('resize', fitNavigation);
            stopNavigation = function () {
                if (watcher) watcher.disconnect();
                if (win && typeof win.removeEventListener === 'function') win.removeEventListener('resize', fitNavigation);
            };
            applyInlineErrors();
            restoreFocus(questionRegion, focused, fieldset.querySelector('legend'));
        }
        function renderAssistance(question, writable, side) {
            if (acknowledged.status === 'submitted') assistanceNotes.clear();
            const assistant = options.assistance;
            const assisted = writable && assistant && typeof assistant.suggest === 'function';
            const panel = node('details', 'ncsc-guidance');
            // Without AI the panel is plain guidance; do not promise help that is switched off.
            panel.append(node('summary', '', assisted ? 'Help me answer this question' : 'How to answer this question'));
            panel.append(node('p', '', question.guidance && question.guidance.summary || question.prompt));
            const extra = isV2(metadata) && Object.hasOwn(V2_ANSWER_HELP, question.id) && V2_ANSWER_HELP[question.id];
            if (extra) {
                const more = node('p', 'ncsc-answer-help', extra.text); more.id = 'ncsc-answer-help-' + question.id;
                panel.append(more);
                if (extra.links.length) {
                    const list = node('ul', 'ncsc-answer-help-links');
                    extra.links.forEach(function (pair) {
                        const link = node('a', '', pair[0] + ' (opens in a new tab)'); link.href = pair[1];
                        link.target = '_blank'; link.rel = 'noopener noreferrer';
                        const item = node('li'); item.append(link); list.append(item);
                    });
                    panel.append(list);
                }
            }
            panel.append(node('p', 'dashboard-muted', 'Describe what actually happens, who manages it, and what information supports it. Unknown is a valid answer.' + (assisted ? ' AI suggestions need your review and do not verify evidence.' : '')));
            // #1506: without AI this is plain guidance, so it goes inside the one
            // "Help with this question" section instead of a second button beside it.
            const help = !assisted && Array.from(side.children).find(child => child.classList.contains('ncsc-question-help'));
            if (help) {
                const anchor = help.children[1] || null;
                [node('h3', '', 'How to answer')].concat(Array.from(panel.children).slice(1))
                    .forEach(part => anchor ? help.insertBefore(part, anchor) : help.append(part));
                return;
            }
            side.append(panel);
            if (!assisted) return;
            const label = node('label', '', 'Describe your setup or paste relevant information');
            const notes = node('textarea', 'ncsc-textarea'); notes.id = 'ncsc-assistance-notes-' + question.id;
            notes.value = assistanceNotes.get(question.id) || '';
            notes.maxLength = 4000; label.setAttribute('for', notes.id);
            panel.append(label, notes, node('p', 'dashboard-muted', 'Use only information approved for this assessment. Do not include passwords, tokens or personal information.'));
            panel.append(node('p', 'dashboard-muted', 'Notes stay only while this assessment is open. They are not saved with answers and will be cleared when you leave or refresh.'));
            const output = node('div'); output.setAttribute('role', 'status'); output.setAttribute('aria-live', 'polite');
            const panelLive = () => live() && canEdit() && questionRegion && questionRegion.contains(notes);
            async function requestHelp(explainOnly) {
                if (!panelLive()) return;
                if (!explainOnly && !validText(notes.value)) {
                    output.replaceChildren(node('p', '', 'Enter relevant information in 1–4,000 characters first.')); return;
                }
                abortAssistance();
                const request = new AbortController(); assistanceRequest = request;
                const token = assistanceGeneration, localGeneration = editGeneration, revision = acknowledged.revision;
                const assessmentId = acknowledged.assessmentId, expectedEpoch = epoch, inputText = notes.value;
                const valid = () => live(expectedEpoch) && token === assistanceGeneration && canEdit() &&
                    acknowledged.assessmentId === assessmentId && acknowledged.revision === revision &&
                    questions[activeQuestion].id === question.id && localGeneration === editGeneration && notes.value === inputText;
                requestButton.disabled = true; explainButton.disabled = true;
                output.replaceChildren(node('p', '', explainOnly ? 'Explaining the question. Your notes are not sent and your answer has not changed.' : 'Preparing a suggestion. Your answer has not changed.'));
                const timer = setTimeout(() => { request.abort(); if (valid()) {
                    assistanceGeneration += 1; requestButton.disabled = false; explainButton.disabled = false;
                    output.replaceChildren(node('p', '', 'Assistance timed out. Your answer has not changed.'));
                } }, 30000);
                try {
                    const suggestion = await assistant.suggest({ assessmentId, revision, questionId: question.id,
                        mode: explainOnly ? 'explain' : 'suggest', notes: explainOnly ? '' : inputText }, { signal: request.signal });
                    if (!valid()) return;
                    // Treat all model text as data. The server adapter must perform
                    // full citation/provenance and tenant validation before this DTO.
                    if (!suggestion || suggestion.questionId !== question.id || suggestion.status !== 'suggested_not_confirmed' ||
                        !validText(suggestion.explanation) || suggestion.optionId !== null && !question.responseOptionIds.includes(suggestion.optionId) ||
                        !Array.isArray(suggestion.followUp) || suggestion.followUp.length > 3 || !suggestion.followUp.every(validText) ||
                        !Array.isArray(suggestion.citations) || suggestion.citations.length > 8 ||
                        !suggestion.citations.every(c => c && validText(c.sourceId) && validText(c.quote)) ||
                        suggestion.optionId !== null && !suggestion.citations.length ||
                        suggestion.optionId === 'not_applicable' && !validText(suggestion.rationale) ||
                        suggestion.optionId !== 'not_applicable' && suggestion.rationale !== null) throw new Error();
                    if (explainOnly && (suggestion.optionId !== null || suggestion.citations.length)) throw new Error();
                    output.replaceChildren(node('p', '', suggestion.explanation));
                    suggestion.citations.forEach(c => output.append(node('p', 'ncsc-preserve-text', c.sourceId + ': “' + c.quote + '”')));
                    suggestion.followUp.forEach(q => output.append(node('p', '', q)));
                    if (suggestion.optionId !== null) {
                        output.append(node('p', '', 'Suggested answer: ' + optionById.get(suggestion.optionId).label));
                        if (suggestion.rationale) output.append(node('p', '', 'Proposed N/A rationale: ' + suggestion.rationale));
                        output.append(button('Use this answer in my draft', function () {
                            if (!valid()) return;
                            drafts.set(question.id, { value: { itemId: question.id, optionId: suggestion.optionId,
                                rationale: suggestion.rationale === null ? null : { text: suggestion.rationale } }, generation: ++editGeneration });
                            renderQuestion(); edited();
                            statusText = 'Suggestion added to your unsaved draft. Review it and use Save progress to record the answer. AI provenance logging is not enabled in this source preview.';
                            updateStatus();
                        }));
                    }
                } catch (_) { if (valid()) output.replaceChildren(node('p', '', 'Assistance is unavailable. Your answer has not changed; you can continue manually.')); }
                finally { clearTimeout(timer); if (token === assistanceGeneration) { assistanceRequest = null; requestButton.disabled = false; explainButton.disabled = false; } }
            }
            const requestButton = button('Suggest an answer', function () { return requestHelp(false); });
            const explainButton = button('Explain this question', function () { return requestHelp(true); });
            notes.addEventListener('input', function () {
                if (!panelLive()) return;
                // Browser maxlength is not the memory boundary (paste/programmatic input).
                assistanceNotes.set(question.id, notes.value.slice(0, 4000));
                abortAssistance(); requestButton.disabled = false; explainButton.disabled = false; output.replaceChildren();
            });
            panel.append(explainButton, requestButton, button('Clear these notes', function () {
                if (!panelLive()) return;
                assistanceNotes.delete(question.id); notes.value = ''; abortAssistance();
                requestButton.disabled = false; explainButton.disabled = false; output.replaceChildren(); notes.focus();
            }), output);
        }
        // #1551: a picked answer moves to the next question after a short pause, with focus on its
        // heading. Not after an arrow key, Not applicable (it needs a reason) or the last question.
        function scheduleAdvance(question, optionId) {
            if (advanceTimer !== null) { clearTimeout(advanceTimer); advanceTimer = null; }
            const byArrow = arrowPick; arrowPick = false;
            const index = questions.indexOf(question), expected = epoch;
            if (byArrow || !(autoAdvanceMs > 0) || !optionById.get(optionId).applicable || index !== activeQuestion || index >= questions.length - 1) return;
            advanceTimer = setTimeout(function () {
                advanceTimer = null;
                if (!live(expected) || view !== 'assessment' || reviewing || leave || submitPrompt || !questionRegion || !canEdit() ||
                    activeQuestion !== index || drafts.get(question.id).value.optionId !== optionId ||
                    doc.activeElement && doc.activeElement !== doc.body && !questionRegion.contains(doc.activeElement)) return;
                activeQuestion = index + 1; renderAssessmentQuestion();
            }, autoAdvanceMs);
        }
        function renderAssessmentQuestion() {
            if (!live()) return;
            renderQuestion(); focusQuestionStart();
        }
        function focusQuestionStart() {
            const legend = questionRegion.querySelector('legend'); legend.tabIndex = -1; legend.focus({ preventScroll: true });
            // Navigation is often pressed from below the question; bring the new question into view.
            if (typeof questionRegion.scrollIntoView === 'function') questionRegion.scrollIntoView({ block: 'start' });
        }
        function validateDraft(requireComplete) {
            errors = [];
            questions.forEach(function (question) {
                const value = drafts.get(question.id).value; const option = optionById.get(value.optionId);
                if (value.optionId === null && requireComplete) errors.push({ id: question.id, message: 'Choose an answer, including Unknown when appropriate.' });
                else if (option && !option.applicable && (!value.rationale || !validText(value.rationale.text))) errors.push({ id: question.id, message: textError(value.rationale && value.rationale.text, false) });
            });
            renderErrors(errors.length > 0); return !errors.length;
        }
        function answerErrorTarget(question) {
            return Array.from(questionRegion.querySelectorAll('textarea')).find(function (input) { return input.id === 'ncsc-rationale-' + question.id; }) ||
                Array.from(questionRegion.querySelectorAll('input')).find(function (input) { return input.id === 'ncsc-answer-' + question.id + '-' + question.responseOptionIds[0]; });
        }
        function applyInlineErrors() {
            if (!questionRegion) return;
            const question = questions[activeQuestion]; const error = errors.find(function (item) { return item.id === question.id; });
            if (!error) return;
            const message = node('p', 'ncsc-inline-error', error.message); message.id = 'ncsc-error-' + question.id; questionRegion.append(message);
            const rationale = questionRegion.querySelector('[id="ncsc-rationale-' + question.id + '"]');
            const inputs = rationale ? [rationale] : Array.from(questionRegion.querySelectorAll('input')).filter(function (input) { return input.type === 'radio'; });
            if (!rationale) {
                const fieldset = questionRegion.querySelector('fieldset');
                fieldset.setAttribute('aria-describedby', ((fieldset.getAttribute('aria-describedby') || '') + ' ' + message.id).trim());
            }
            inputs.forEach(function (input) {
                input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', ((input.getAttribute('aria-describedby') || '') + ' ' + message.id).trim());
            });
        }
        function renderErrors(focus) {
            if (!live() || !errorBox) return;
            errorBox.replaceChildren(); errorBox.hidden = !errors.length;
            if (reviewing) {
                const readiness = content.querySelector('.ncsc-review-blocked');
                const jumps = content.querySelector('.ncsc-review-jumps');
                if (readiness) readiness.hidden = !!errors.length;
                if (jumps) jumps.hidden = !!errors.length;
            }
            if (errors.length) {
                errorBox.setAttribute('role', 'alert'); errorBox.append(node('h3', '', 'Please check these answers'));
                const list = node('ul'); errors.forEach(function (error) {
                    const question = questions.find(function (item) { return item.id === error.id; });
                    const row = node('li'); const link = node('a', '', (question ? 'Question ' + (questions.indexOf(question) + 1) : 'Assessment scope') + ': ' + error.message);
                    link.href = error.id === 'scope' ? '#ncsc-scope' : drafts.get(error.id).value.optionId === 'not_applicable'
                        ? '#ncsc-rationale-' + error.id : '#ncsc-answer-' + error.id + '-' + question.responseOptionIds[0];
                    link.addEventListener('click', function (event) {
                        event.preventDefault(); if (!live()) return;
                        if (error.id !== 'scope') {
                            activeQuestion = questions.findIndex(function (item) { return item.id === error.id; });
                            if (reviewing) { reviewing = false; returnToReview = error.id; render(); }
                            renderAssessmentQuestion();
                        }
                        const input = error.id === 'scope' ? content.querySelector('textarea') : answerErrorTarget(question);
                        if (input) input.focus();
                    }); row.append(link); list.append(row);
                }); errorBox.append(list);
            }
            if (view === 'create') {
                const input = content.querySelector('textarea');
                if (input) {
                    if (errors.length) { input.setAttribute('aria-invalid', 'true'); errorBox.id = 'ncsc-scope-error'; input.setAttribute('aria-describedby', SCOPE_DESCRIBED_BY + ' ncsc-scope-error'); }
                    else { input.removeAttribute('aria-invalid'); input.setAttribute('aria-describedby', SCOPE_DESCRIBED_BY); }
                }
            }
            // Repaint the question only when its errors change; a clean check
            // before each autosave must not rebuild the tiles being tapped (#699).
            const errorKey = JSON.stringify(errors);
            if (questionRegion && acknowledged && (errorKey !== renderedErrorKey || focus)) renderQuestion();
            renderedErrorKey = errorKey;
            if (focus && errors.length) errorBox.focus();
        }
        function planBatches(entries) {
            const batches = []; let batch = [];
            const sorted = entries.slice().sort(function (a, b) { return a.value.itemId < b.value.itemId ? -1 : a.value.itemId > b.value.itemId ? 1 : 0; });
            function size(items) { return client.commandByteLength({ assessmentId: selected, action: 'save', idempotencyKey: PLACEHOLDER, expectedRevision: SAVE_CEILING, payload: { responses: items.map(function (item) { return item.value; }) } }); }
            sorted.forEach(function (entry) {
                if (size([entry]) > LIMIT) throw new Error('single_answer_too_large');
                if (batch.length && size(batch.concat(entry)) > LIMIT) { batches.push(batch); batch = []; }
                batch.push({ value: copy(entry.value), generation: entry.generation });
            });
            if (batch.length) batches.push(batch);
            if (batches.length > SAVE_CEILING - acknowledged.revision) throw new Error('save_capacity_exceeded');
            return batches;
        }
        async function saveAll(drain, keepalive, automatic) {
            if (!live() || !editable || !acknowledged || acknowledged.status === 'submitted' || busy || pending || conflict || !currentChecked) return false;
            const expected = epoch;
            do {
                if (!validateDraft(false)) return false;
                let batches;
                try { batches = planBatches(dirtyEntries()); }
                catch (error) { statusText = error.message === 'save_capacity_exceeded' ? 'There are not enough remaining save revisions for this draft. No new batch was sent.' : 'An answer cannot fit in a save request. Correct the draft; no text has been truncated.'; updateStatus(); return false; }
                for (const batch of batches) {
                    if (!live(expected) || pending || conflict) return false;
                    try {
                        const command = client.normaliseCommand({ assessmentId: selected, action: 'save', idempotencyKey: newId(), expectedRevision: acknowledged.revision, payload: { responses: batch.map(function (item) { return item.value; }) } });
                        if (!await perform(command, batch, false, keepalive && client.commandByteLength(command) <= KEEPALIVE_LIMIT, automatic === true)) return false;
                    } catch (error) { if (live(expected)) fixedFailure(error); return false; }
                }
                if (!live(expected)) return false;
            } while (drain && dirtyEntries().length);
            return !dirtyEntries().length || !drain;
        }
        function unfinishedStatusLabel(item) {
            const answered = item.progress && Number.isFinite(item.progress.answered) ? item.progress.answered : 0;
            return answered > 0 ? 'In progress' : 'Not started';
        }
        function requestSubmit() {
            if (!live() || submitPrompt || submitLocked || busy || pending || conflict || !currentChecked || leave ||
                !reviewing || !editable || !acknowledged || acknowledged.status === 'submitted') return;
            if (!validateDraft(true)) return;
            submitPrompt = true; renderSubmitDialog();
        }
        function renderSubmitDialog() {
            if (!live() || !submitPrompt) return;
            removeDialog();
            dialog = node('dialog', 'ncsc-leave-dialog ncsc-submit-dialog');
            dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'ncsc-submit-title');
            const title = node('h3', '', 'Submit this assessment?'); title.id = 'ncsc-submit-title';
            dialog.append(title, node('p', '', 'Submit to record this scope and these answers together. This version will be read-only.' +
                (scopeCanChange() ? ' Later scope changes create a new submitted version.' : '')));
            const submit = button('Submit', acceptSubmit);
            const cancel = button('Cancel', cancelSubmit, 'dashboard-text-button');
            dialog.append(submit, cancel);
            dialog.addEventListener('keydown', function (event) {
                if (!live() || !submitPrompt) return;
                if (event.key === 'Escape') { event.preventDefault(); cancelSubmit(); }
                if (event.key === 'Tab') {
                    const items = Array.from(dialog.querySelectorAll('button')).filter(function (item) { return !item.disabled; });
                    const index = items.indexOf(doc.activeElement);
                    const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
                    event.preventDefault(); if (items[next]) items[next].focus();
                }
            });
            dialog.addEventListener('cancel', function (event) { event.preventDefault(); if (live() && submitPrompt) cancelSubmit(); });
            root.append(dialog);
            if (typeof dialog.showModal !== 'function') {
                submitPrompt = false; removeDialog(); dialog = null;
                statusText = 'This browser cannot open the confirmation. The assessment was not submitted.'; updateStatus(); return;
            }
            try { dialog.showModal(); cancel.focus(); }
            catch (error) {
                submitPrompt = false; removeDialog(); dialog = null;
                statusText = 'The confirmation could not open. The assessment was not submitted.'; updateStatus();
            }
        }
        function acceptSubmit() {
            if (!live() || !submitPrompt || submitLocked) return;
            submitLocked = true; submitPrompt = false; removeDialog(); dialog = null;
            statusText = 'Submitting your assessment. This can take a few seconds.'; updateStatus();
            Promise.resolve(submitAssessment()).finally(function () { submitLocked = false; });
        }
        function cancelSubmit() {
            if (!submitPrompt) return;
            submitPrompt = false; removeDialog(); dialog = null;
            const opener = live() ? root.querySelector('[id="ncsc-review-submit"]') : null;
            if (opener) opener.focus();
        }
        async function submitAssessment() {
            if (!live() || busy || pending || conflict || !currentChecked || !acknowledged || acknowledged.status === 'submitted' || !editable) return;
            if (!validateDraft(true)) return;
            const expected = epoch;
            if (!await saveAll(true) || !live(expected) || pending || dirtyEntries().length || !validateDraft(true)) return;
            try {
                const command = client.normaliseCommand({ assessmentId: selected, action: 'submit', idempotencyKey: newId(), expectedRevision: acknowledged.revision, payload: {} });
                await perform(command, [], false, false, true);
            } catch (error) { if (live(expected)) fixedFailure(error); }
        }
        // Replay the same command after a 503. A committed submit returns its
        // receipt without consuming another submission from the allowance.
        async function sendWithAutomaticRetry(command, expected, operation, automatic) {
            const delays = !automatic ? [] : command.action === 'submit' ? [500] : autosaveRetryDelays;
            for (let attempt = 0; ; attempt += 1) {
                try { return await call(command.action, command, expected, operation.keepalive); }
                catch (error) {
                    if (attempt >= delays.length || !error || error.statusCode !== 503 || error.code === 'ncsc_access_denied' ||
                        !live(expected) || pending !== operation) throw error;
                    statusText = command.action === 'submit' ? 'Submission is taking longer than usual. Checking the result.'
                        : 'Saving is taking longer than usual. Trying again automatically.';
                    updateStatus();
                    await new Promise(function (resolve) { const timer = setTimeout(resolve, delays[attempt]); if (timer && typeof timer.unref === 'function') timer.unref(); });
                    if (!live(expected) || pending !== operation) throw error;
                }
            }
        }
        async function perform(command, captures, retry, keepalive, automatic) {
            if (!live() || busy || pending && !retry) return false;
            const expected = epoch;
            if (!retry) pending = { command: command, captures: captures, uncertain: false, keepalive: keepalive === true };
            const operation = pending; busy = true; busyAction = operation && operation.command ? operation.command.action : null; statusText = '';
            const focusBeforeMutation = doc.activeElement;
            operation.restoreSave = focusBeforeMutation && (focusBeforeMutation.id === 'ncsc-save' || focusBeforeMutation.id === 'ncsc-save-status');
            // Keep Save mounted while a request runs; a second press cannot hit a replacement control.
            if (command.action === 'save' && !reviewing) {
                updateStatus();
                if (operation.restoreSave && saveStatus && root.contains(saveStatus)) { saveStatus.tabIndex = -1; saveStatus.focus({ preventScroll: true }); }
            } else render();
            let failed = false;
            try {
                const result = await sendWithAutomaticRetry(command, expected, operation, automatic === true && !retry);
                if (!result || !live(expected) || pending !== operation) return false;
                const detail = cleanDetail(result.assessment, command.assessmentId);
                if (command.action === 'create') {
                    selected = command.assessmentId; acknowledged = detail; resetDrafts(); declaration = ''; scopeChoices = null; scopeGenerated = ''; view = 'assessment'; activeQuestion = 0;
                    firstQuestionReminder = !summaries.length && !consultantViewer(doc) ? checkReminder(win, true) : '';
                    applyCorrection(command.assessmentId);
                } else if (!acknowledged || detail.revision >= acknowledged.revision) {
                    const old = acknowledged; acknowledged = detail;
                    questions.forEach(function (question) {
                        const draft = drafts.get(question.id); const captured = captures.find(function (item) { return item.value.itemId === question.id; });
                        if (captured && draft.generation === captured.generation || !captured && equal(draft.value, savedAnswer(question.id, old))) {
                            drafts.set(question.id, { value: savedAnswer(question.id), generation: draft.generation });
                        }
                    });
                }
                pending = null; busy = false; errors = [];
                statusText = acknowledged.status === 'submitted' ? 'Assessment submitted. Your answers are now read-only.'
                    : dirtyEntries().length ? savedText() + 'Newer changes are not saved yet.' : 'Your progress is saved. ' + savedText().trim();
                // The read-only answers start from question 1, not the last question edited.
                if (command.action === 'submit' && acknowledged.status === 'submitted') activeQuestion = 0;
                if (operation.uncertain) {
                    if (!await refreshCurrent(false, expected)) return false;
                    statusText = conflict ? 'The current saved version differs from your draft. Choose how to continue.' : 'The operation is confirmed and the current saved version has been checked. Review any unsaved changes on this device before saving again.';
                }
                return !conflict;
            } catch (error) {
                if (!live(expected) || pending !== operation) return false;
                failed = true;
                busy = false;
                if (error && (error.statusCode === 403 || error.code === 'ncsc_access_denied')) { deny(); return false; }
                const ambiguous = !error || error.ambiguous === true || error.statusCode === 503 || ![400, 403, 404, 405, 409, 413].includes(error.statusCode);
                if (ambiguous) {
                    operation.uncertain = true; statusText = 'This operation is unconfirmed. Retry the same operation to establish its result. Your unsaved changes on this device are still here.';
                } else {
                    pending = null;
                    if (error.statusCode === 409 && command.action !== 'create' && !['ncsc_quota_exceeded', 'ncsc_submission_unavailable'].includes(error.code)) await refreshCurrent(true, expected);
                    else fixedFailure(error);
                }
                return false;
            } finally {
                if (live(expected)) {
                    const focusCreatedQuestion = command.action === 'create' && !failed && !pending && !conflict && !leave &&
                        view === 'assessment' && acknowledged && acknowledged.status === 'created' &&
                        (!doc.activeElement || doc.activeElement === doc.body || root.contains(doc.activeElement));
                    const focusFailure = failed && (doc.activeElement === heading || doc.activeElement === status || doc.activeElement === saveStatus) && !leave && view !== 'denied';
                    const restoreSave = operation.restoreSave && doc.activeElement === saveStatus;
                    busy = false;
                    // A confirmed background save changes nothing on the question
                    // being answered, so update the status and progress in place.
                    // Rebuilding the question here replaced its answer tiles and
                    // Next button mid-tap on slow phones, and the tap was lost
                    // (#699 M4-04).
                    const quiet = !failed && command.action === 'save' && !pending && !conflict && !operation.uncertain &&
                        view === 'assessment' && !reviewing && !leave && !submitPrompt && !errors.length && questionRegion && root.contains(questionRegion);
                    if (quiet) { updateStatus(); updateQuestionNavigation(); refreshDraftObservations(); } else render();
                    if (focusCreatedQuestion && questionRegion) focusQuestionStart();
                    if (!failed && command.action === 'save' && !pending && !conflict && dirtyEntries().length) scheduleAutosave(flushQueued ? 0 : undefined);
                    else flushQueued = false;
                    if (restoreSave && !pending && !conflict) { const save = root.querySelector('[id="ncsc-save"]'); if (save && !save.disabled) save.focus({ preventScroll: true }); }
                    if (!failed && command.action === 'submit' && !pending && !conflict && acknowledged && acknowledged.status === 'submitted') {
                        // #1551: a confirmed submit stays on this assessment's Results, never Overview.
                        // Confirm the submission where the person is looking, not only in an off-screen heading.
                        const sealedNote = root.querySelector('[id="ncsc-sealed"]');
                        if (sealedNote) { sealedNote.tabIndex = -1; sealedNote.focus({ preventScroll: true }); if (typeof sealedNote.scrollIntoView === 'function') sealedNote.scrollIntoView({ block: 'start' }); }
                    }
                    if (focusFailure) { const feedback = status.hidden && saveStatus && root.contains(saveStatus) ? saveStatus : status; feedback.tabIndex = -1; feedback.focus({ preventScroll: true }); }
                }
            }
        }
        async function refreshCurrent(forceConflict, expected) {
            if (refreshing || !live(expected)) return false;
            refreshing = true;
            const before = acknowledged;
            const captured = new Map(Array.from(drafts.entries()).map(function (pair) { return [pair[0], { generation: pair[1].generation, value: copy(pair[1].value) }]; }));
            loading = true; currentChecked = false;
            try {
                const result = await call('read', selected, expected);
                if (!result) return false;
                const fresh = cleanDetail(result.assessment, selected);
                if (fresh.revision < acknowledged.revision) throw new Error('ncsc_revision_regressed');
                acknowledged = fresh;
                questions.forEach(function (question) {
                    const local = drafts.get(question.id); const original = captured.get(question.id);
                    const unchanged = local.generation === original.generation;
                    const wasClean = equal(original.value, savedAnswer(question.id, before));
                    if (unchanged && wasClean) drafts.set(question.id, { value: savedAnswer(question.id, fresh), generation: ++editGeneration });
                    else if (!equal(savedAnswer(question.id, before), savedAnswer(question.id, fresh)) && !equal(local.value, savedAnswer(question.id, fresh))) conflict = true;
                });
                conflict = conflict || forceConflict; currentChecked = true;
                return true;
            } catch (error) {
                if (live(expected)) { conflict = true; fixedFailure(error); statusText = 'The current saved version could not be checked. Reload it before making another change.'; }
                return false;
            } finally { if (live(expected)) { loading = false; refreshing = false; } }
        }
        function renderPending() {
            const panel = node('section', 'ncsc-warning');
            const creating = busyAction === 'create';
            panel.append(node('h3', '', busy ? creating ? 'Setting up your assessment' : 'Saving your answers' : 'We could not confirm the save'),
                node('p', '', busy ? creating ? 'Please wait a moment. Your scope stays on this page until it finishes.' : 'Please wait and do not submit again. Your answers stay on this page until the save finishes.' : 'Your answers are still on this page. Use the retry button below; do not start again.'));
            if (!busy) panel.append(button('Try the save again', function () { if (pending && !busy) perform(pending.command, pending.captures, true); }));
            content.append(panel);
        }
        function renderConflict() {
            const panel = node('section', 'ncsc-warning'); panel.append(node('h3', '', 'These answers were changed somewhere else'), node('p', '', 'Someone saved newer answers to this assessment, in another tab or on another device, after you opened it. Your unsaved answers are still here.'), node('p', '', 'Keep my answers puts your answers on top of the newer saved ones so you can review and save them. Use saved answers drops your unsaved changes.'));
            renderConflictDifferences(panel);
            panel.append(button('Reload current saved answers', async function () { const expected = epoch; await refreshCurrent(true, expected); if (live(expected)) render(); }));
            if (acknowledged.status !== 'submitted') {
                const keep = button('Keep my answers', function () { if (!currentChecked) return; conflict = false; statusText = 'Your answers are kept on top of the newer saved ones. Review them, then save.'; render(); });
                keep.disabled = !currentChecked; panel.append(keep);
            }
            panel.append(button('Use saved answers', function () { resetDrafts(); conflict = !currentChecked; errors = []; statusText = 'Showing saved answers.'; render(); }, 'dashboard-text-button')); content.append(panel);
        }
        // Once the newest saved answers are loaded, name each question where this
        // page's answer differs from them, with both answers.
        function renderConflictDifferences(panel) {
            if (!currentChecked || acknowledged.status === 'submitted') return;
            const differences = dirtyEntries().map(function (entry) {
                return { index: questions.findIndex(function (question) { return question.id === entry.value.itemId; }), mine: entry.value, saved: savedAnswer(entry.value.itemId) };
            }).filter(function (item) { return item.index !== -1; }).sort(function (a, b) { return a.index - b.index; });
            if (!differences.length) return;
            const label = function (value) { const option = optionById.get(value.optionId); return option ? option.label : 'No answer'; };
            panel.append(node('p', '', differences.length === 1 ? '1 answer on this page differs from the newer saved answers:' : differences.length + ' answers on this page differ from the newer saved answers:'));
            const list = node('ul', 'ncsc-conflict-differences');
            differences.forEach(function (item) {
                const row = node('li');
                const sameOption = item.mine.optionId === item.saved.optionId;
                row.append(node('strong', '', 'Question ' + (item.index + 1) + ': ' + plainQuestion(questions[item.index])), node('br'),
                    node('span', '', 'Your answer: ' + label(item.mine) + (sameOption ? ', with a different explanation' : '') + ' · Saved answer: ' + label(item.saved)));
                list.append(row);
            });
            panel.append(list);
        }
        function hasDraft() { return view === 'create' ? declaration.length > 0 : dirtyEntries().length > 0 || scopeDirty() || changedAnswers().length > 0; }
        function requestLeave(commit) {
            if (!live()) return Promise.resolve(false);
            if (submitPrompt) { submitPrompt = false; removeDialog(); dialog = null; }
            if (leave) return leave.promise;
            if (pending || busy) { statusText = 'Resolve the running or unconfirmed operation before leaving this view.'; updateStatus(); return Promise.resolve(false); }
            if (!hasDraft()) { if (typeof commit === 'function') commit(); return Promise.resolve(true); }
            let resolve;
            const promise = new Promise(function (done) { resolve = done; });
            leave = { promise: promise, resolve: resolve, commit: commit, epoch: epoch, focus: doc.activeElement };
            renderLeave(); return promise;
        }
        function renderLeave() {
            if (!live() || !leave) return;
            removeDialog();
            dialog = node('dialog', 'ncsc-leave-dialog'); dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'ncsc-leave-title');
            const title = node('h3', '', 'Leave with unsaved changes?'); title.id = 'ncsc-leave-title';
            dialog.append(title, node('p', '', 'Save your changes, discard your unsent changes, or stay here.'));
            const save = button('Save and leave', async function () {
                const decision = leave; if (!decision) return;
                save.disabled = true; discard.disabled = true;
                // #1163: answers first, then a changed scope (which is recorded against the saved answers).
                let ok = view === 'create' ? await createAssessment() : !dirtyEntries().length || await saveAll(true);
                if (ok && view !== 'create' && scopeDirty()) ok = await saveScope(false);
                if (ok && view !== 'create' && changedAnswers().length) ok = await saveAnswerChanges(false);
                if (live(decision.epoch) && leave === decision) { decision.showErrors = !ok && errors.length > 0; finishLeave(ok); }
            });
            save.disabled = busy || !!pending;
            const discard = button('Discard unsent changes', function () { if (pending || busy) return; if (acknowledged) resetDrafts(); scopeEditing = null; scopeError = ''; answerChanges = null; answerChangeError = ''; declaration = ''; scopeChoices = null; scopeGenerated = ''; errors = []; finishLeave(true); }, 'dashboard-text-button');
            const stay = button('Stay here', function () { finishLeave(false); }, 'dashboard-text-button');
            discard.disabled = busy || !!pending; dialog.append(save, discard, stay);
            dialog.addEventListener('keydown', function (event) {
                if (!live() || !leave) return;
                if (event.key === 'Escape') { event.preventDefault(); finishLeave(false); }
                if (event.key === 'Tab') {
                    const items = Array.from(dialog.querySelectorAll('button')).filter(function (item) { return !item.disabled; });
                    const index = items.indexOf(doc.activeElement); const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
                    event.preventDefault(); if (items[next]) items[next].focus();
                }
            });
            dialog.addEventListener('cancel', function (event) { event.preventDefault(); if (live() && leave) finishLeave(false); });
            root.append(dialog);
            if (typeof dialog.showModal !== 'function') {
                finishLeave(false); statusText = 'This browser cannot open the leave dialog. Save your changes before navigating.'; updateStatus(); return;
            }
            try { dialog.showModal(); stay.focus(); }
            catch (error) { finishLeave(false); statusText = 'The leave dialog could not open. Your unsaved changes on this device are still here.'; updateStatus(); }
        }
        function removeDialog() {
            if (!dialog) return;
            if (dialog.open && typeof dialog.close === 'function') dialog.close();
            if (dialog.parentElement) dialog.parentElement.removeChild(dialog);
        }
        function finishLeave(allowed) {
            syncUnloadWarning();
            if (!leave) return;
            const decision = leave; leave = null;
            removeDialog(); dialog = null;
            if (live(decision.epoch)) {
                if (allowed && typeof decision.commit === 'function') decision.commit();
                else if (!allowed && decision.showErrors && errorBox && errors.length) errorBox.focus();
                else if (!allowed && decision.focus && typeof decision.focus.focus === 'function') {
                    let ancestor = decision.focus;
                    while (ancestor && ancestor !== root) ancestor = ancestor.parentElement;
                    if (ancestor === root) decision.focus.focus();
                    else { const target = questionRegion && questionRegion.querySelector('textarea') || root.querySelector('h2'); if (target) { target.tabIndex = -1; target.focus(); } }
                }
            }
            decision.resolve(allowed === true && live());
        }
        function stopNavigationFit() { const stop = stopNavigation; stopNavigation = null; if (stop) stop(); }
        function destroy() {
            if (disposed) return;
            disposed = true; epoch += 1; options.reportDetails?.clearIfStale(); abortRequests(); cancelAutosave(); stopNavigationFit();
            if (advanceTimer !== null) { clearTimeout(advanceTimer); advanceTimer = null; }
            if (autosaveEnabled && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', autosaveWhenHidden);
            if (autosaveEnabled && win && typeof win.removeEventListener === 'function') win.removeEventListener('pagehide', autosaveOnPageHide);
            syncUnloadWarning();
            submitPrompt = false; submitLocked = false;
            if (leave) { leave.resolve(false); leave = null; }
            removeDialog(); dialog = null;
            pending = null; drafts.clear(); assistanceNotes.clear(); summaries = []; selected = null; acknowledged = null; declaration = ''; scopeChoices = null; scopeGenerated = ''; errors = []; reviewing = false; returnToReview = null;
            if (mounted.get(root) === controller) { root.replaceChildren(); mounted.delete(root); }
        }
        render();
        if (initialAssessmentId === undefined) loadList(false);
        else openAssessment(initialAssessmentId);
        return controller;
    }
    return Object.freeze({ mount: mount, completedPlanAnswer, completedAnswerOffer, consultantViewer, gapHelp, managedSecurityPrice: MANAGED_SECURITY_PRICE, gapFixLink, gapWhy, splitQuestionTitles, topGaps, leadGaps, confirmNext, v2Shortfall, rankedGapSection, resultModel: resultModel, submittedAnswerPack, submittedCount, draftOverview, providerSummary: providerSummary, boardSummary: boardSummary, implementationExplanation, questionnaireAnswers: questionnaireAnswers, resultsCampaign: resultsCampaign, boardSummaryBlock: boardSummaryBlock, printOnly: printOnly, managedSecurityOffer: managedSecurityOffer, copySummary: copySummary, enoughAnswersToEstimate: enoughAnswersToEstimate, notApplicableLeftOut: notApplicableLeftOut,
        checkReminder, notApplicableRule: notApplicableRule, notApplicableWeight: notApplicableWeight, notApplicableWeightNote: notApplicableWeightNote,
        notApplicableNotConfirmedItemIds: V2_NA_NOT_CONFIRMED });
}));
