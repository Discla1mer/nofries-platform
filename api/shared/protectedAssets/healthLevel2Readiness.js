// Read-only: the host supplies the selected organisation's current submitted check.
// No storage, network requests, scores or automatic assertions of maturity.
(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesHealthLevel2Readiness = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const base = 'https://www.ncsc.govt.nz/protect-your-organisation/';
    const letter = 'https://www.health.govt.nz/system/files/2026-05/4-letter-upholding-information-security-standards.pdf';
    const guidance = 'https://www.ncsc.govt.nz/assets/guidance/Documents/NCSC-minimum-cyber-security-standards-guidance-2025-v3.pdf';
    const versions = ['2026-09-02.1', '2026-11-28.1'];
    // Order prioritises the two areas named in the letter, not a ranking by the NCSC.
    const topics = [
        ['MF', 'Multi-factor authentication', 'multi-factor-authentication', 'Compare sign-in settings against the list of accounts accessing health information. Record exceptions, who owns them and when they will be reviewed.'],
        ['LP', 'Least privilege', 'least-privilege', 'Pick one person who changed roles. Can you show which access was removed, who checked it and when? Include privileged and external accounts.'],
        ['RM', 'Risk management', 'risk-management', 'Find a risk affecting health information. Check that it has an owner, an agreed action and a dated review.'],
        ['SA', 'Security awareness', 'security-awareness', 'Check one recent starter and one existing team member received guidance relevant to their role. Record when it will be refreshed.'],
        ['AI', 'Asset importance', 'assets-and-their-importance', 'Trace where a health record is held or shared without recording patient details here. Check which systems are critical and who owns each one.'],
        ['SC', 'Secure configuration of software', 'secure-configuration-of-software', 'Compare one critical system with your agreed secure settings and record any exceptions and follow-up.'],
        ['PA', 'Patching', 'patching-minimum-standards', 'Compare a recent security update with your patching plan. Check dates and exceptions for critical and internet-facing systems.'],
        ['DU', 'Detect unusual behaviour', 'detect-unusual-behaviour', 'Follow one test alert from a critical system to the person responsible. Record whether the alert reached them.'],
        ['DR', 'Data recovery', 'data-recovery', 'Check that important systems and data are backed up regularly, and that at least one copy is offline or cannot be changed and is protected by a separate administrator sign-in that uses MFA. Then find the latest restore exercise. Check that someone opened the restored data and recorded the outcome without copying patient records.'],
        ['RP', 'Response planning', 'response-planning', 'Find a dated practice run of your incident plan. Check who owned the follow-up actions and whether they were completed.']
    ];
    const labels = new Map(Object.entries({ yes: 'Reported in place', partial: 'Reported partly in place',
        partly: 'Reported partly in place', ad_hoc: 'Reported occasional practice', no: 'Reported not in place',
        unknown: 'Not known', not_applicable: 'Reported not applicable; check the scope',
        mfa_key: 'Security key or passkey', mfa_number_matching: 'Number matching', mfa_push: 'Push approval',
        mfa_authenticator: 'Authenticator code', mfa_text_code: 'Text or email code', mfa_mixed: 'Mixed methods including text or email',
        mfa_none: 'No extra sign-in step' }));
    const mounts = new WeakMap();
    function mount(container, { assessment, organisationId, isCurrent }) {
        mounts.get(container)?.destroy();
        if (typeof isCurrent !== 'function' || !isCurrent()) return null;
        const doc = container.ownerDocument;
        function el(tag, text) {
            const node = doc.createElement(tag);
            if (text !== undefined) node.textContent = text;
            return node;
        }
        function link(text, url) {
            const node = el('a', text);
            node.setAttribute('href', url);
            return node;
        }
        const section = el('section');
        section.setAttribute('aria-label', 'Health Level 2 readiness');
        section.append(el('h2', 'Health Level 2 readiness'),
            el('p', 'For organisations that access, collect, manage or share personal health information. The 2 March 2026 health sector letter says these organisations must, as a minimum, comply with CS-CMM Level 2, with a specific focus on access controls and multi-factor authentication.'),
            el('p', 'Level 2 means planned and tracked: the practice is established and repeatable in the teams in scope. Your cyber check suggests where to look for evidence; it does not establish a maturity level.'));
        const provenance = assessment?.submission?.evaluation?.provenance;
        const version = assessment?.profileRef?.profileVersion;
        const valid = typeof organisationId === 'string' && organisationId.trim() && provenance?.organisationId === organisationId &&
            assessment?.status === 'submitted' && assessment.moduleId === 'cyber_security' && provenance.moduleId === assessment.moduleId &&
            provenance.assessmentId === assessment.assessmentId && assessment.profileRef?.profileId === 'nz-ncsc-mcss-2025-v3-sme' &&
            versions.includes(version) && Array.isArray(assessment.responses);
        if (valid) {
            function answer(code, n) {
                const matches = assessment.responses.filter(r => r?.itemId === 'NF-NCSC-MCSS-' + code + '-01-Q' + n);
                return matches.length === 1 && labels.get(matches[0].optionId) || 'No usable answer';
            }
            section.append(el('h3', 'What to check next'), el('p', 'Start with access and sign-in. The evidence prompts below are No Fries suggestions, not extra requirements.'));
            for (const [code, title, slug, action] of topics) {
                const row = el('details');
                row.open = ['MF', 'LP'].includes(code);
                row.append(el('summary', title), el('p', code === 'SC' && version === versions[1]
                    ? 'Not directly asked in this version of the cyber check.' : answer(code, 1)));
                if (version === versions[1] && code === 'MF') row.append(el('p', 'Sign-in method: ' + answer(code, 2)));
                if (version === versions[1] && code === 'DR') row.append(el('p', 'Restore testing: ' + answer(code, 2)));
                row.append(el('p', action), link('NCSC guidance: ' + title, base + slug + '/'));
                section.append(row);
            }
        } else {
            section.append(el('p', assessment ? 'No matching submitted cyber check is available for this organisation.'
                : 'Complete a cyber check for this organisation to see its answers alongside evidence prompts.'));
        }
        section.append(el('h3', 'Sources'), link('Health NZ and Ministry of Health letter, 2 March 2026 (PDF)', letter),
            el('p'), link('NCSC Minimum Cyber Security Standards guidance (PDF), pages 3–5', guidance));
        const credit = el('p', 'Adapted by No Fries Limited from the NCSC Cyber Security Framework and Minimum Cyber Security Standards 2025, © Crown copyright, GCSB on behalf of the Crown. No Fries added the mapping and evidence prompts. No NCSC endorsement is implied. ');
        credit.append(link('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'));
        section.append(credit);
        container.append(section);
        const handle = { destroy() { section.remove(); if (mounts.get(container) === handle) mounts.delete(container); } };
        mounts.set(container, handle);
        return handle;
    }
    return { mount };
}));
