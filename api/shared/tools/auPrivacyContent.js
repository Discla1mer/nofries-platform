(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesAuPrivacyCheckContent = factory();
}(globalThis, function () {
    'use strict';
    const base = 'https://www.oaic.gov.au/privacy/';
    const resources = {};
    const sources = {
        act: 'https://www.legislation.gov.au/C2004A03712/latest/text',
        scope: base + 'privacy-guidance-for-organisations-and-government-agencies/organisations/small-business',
        principles: base + 'australian-privacy-principles/australian-privacy-principles-guidelines',
        ndb: base + 'notifiable-data-breaches/quick-reference-guide-for-responding-to-data-breaches',
        automated: base + 'australian-privacy-principles/australian-privacy-principles-guidelines/chapter-1-app-1-open-and-transparent-management-of-personal-information'
    };
    const scopeNote = 'For private businesses in Australia that handle personal information. Use annual turnover for any financial year since 2002. For a business that operated for part of a year, project a full year from that period.';
    const turnoverChoices = { over: 'More than A$3 million', small: 'A$3 million or less', unknown: 'Not sure' };
    const exceptionChoices = { health: 'Health-service exception', other: 'Another exception may apply',
        none: 'Checked the list — none apply', unknown: 'Not sure' };
    function coverageStep(turnover, exception) {
        if (turnover === 'over') return 'The business generally falls under the federal Act. Start with APP 1 below and check that your privacy policy describes what you do.';
        if (exception === 'health') return 'The health-service exception applies regardless of turnover. Start with APP 5 below and review the notice people receive when you collect health information.';
        if (turnover === 'small' && exception === 'none') return 'The small-business exemption may apply. Keep your reasons and review any duties specific to an activity, state, territory or contract.';
        if (turnover || exception) return 'Check the OAIC small-business checklist before deciding. Some exceptions cover a whole business and others cover only particular activities.';
        return 'Choose a turnover range to see where to start.';
    }
    const breachNote = 'If you suspect an eligible breach, contain it and assess promptly. Take all reasonable steps to finish the assessment within 30 calendar days of becoming aware of grounds for suspicion. If you have reasonable grounds to believe there was unauthorised access or disclosure (or loss likely to lead to it) likely to cause serious harm, and remedial action has not prevented that risk, notify the OAIC and people at risk as soon as practicable, unless an exception applies. Do not wait 30 days to notify.';
    const automatedNote = 'From 10 December 2026, extra APP 1 privacy policy disclosures apply where you arrange for a program to use personal information to make, or directly and substantially help make, decisions reasonably expected to significantly affect a person’s rights or interests. Identify the kinds of decisions and personal information involved.';
    const rows = [
        ['Privacy responsibilities', 'Could a customer find your current privacy policy and get a complaint to someone who can act?', 'Give someone responsibility for the policy. Test the complaints contact and update the policy to match what you actually do.'],
        ['Anonymous enquiries', 'Can someone ask a general question without giving their identity where it is lawful and practicable?', 'Try the enquiry form without a name. Remove compulsory identification unless a named interaction is necessary.'],
        ['What you collect', 'Do you collect only personal information you reasonably need, with extra care for sensitive information?', 'Check each field on one form. Remove unnecessary fields and check consent or another valid basis before collecting sensitive information.'],
        ['Unexpected information', 'If someone sends information you did not request, can staff decide whether you could lawfully have collected it?', 'Use a misdirected attachment as a drill. If you could not have collected it, destroy or de-identify it as soon as practicable where lawful and reasonable.'],
        ['Notices at collection', 'When you collect details, directly or from another source, do people get the relevant collection notice?', 'Walk through one sign-up and one referral. Explain why you collect the details, usual recipients and how to contact you at or before collection, or as soon as practicable afterwards.'],
        ['Using or sharing information', 'Before reusing a customer list, do you check the original purpose and whether the new use is allowed?', 'Choose a proposed new use. Record the original purpose and the consent or other exception you rely on if the purpose changes.'],
        ['Direct marketing', 'Do you check when using personal information for marketing is allowed and make opting out easy?', 'Test one opt-out from request to removal. Check which marketing rules apply to that channel.'],
        ['Overseas disclosures', 'Before disclosing personal information overseas, do you check who receives it and how they protect it?', 'Trace one overseas disclosure. Check your reasonable steps to protect the information, or document the exception that applies.'],
        ['Government identifiers', 'Do you avoid using a government identifier as your own customer number?', 'Use an internal reference instead of a Medicare number. Check any use, disclosure or adoption of a government identifier against the limited exceptions.'],
        ['Accurate information', 'Do you check that details are accurate, current and complete, and relevant when used or shared?', 'Before sending the next customer list, check that its recipients, details and purpose still match.'],
        ['Security and disposal', 'Do you protect personal information and remove it when it is no longer needed and retention is not required?', 'Check who can open one folder of personal information. Set a disposal date subject to retention duties, then confirm destruction or de-identification.'],
        ['Access requests', 'Could you find and provide someone’s own information, or explain a lawful refusal and their complaint options?', 'Practise an access request. Check identity proportionately, search the right systems and prepare a response without revealing someone else’s details.'],
        ['Corrections', 'Can someone correct a mistake and learn what happened if you refuse?', 'Trace one correction across your records. Check when earlier recipients should be told and how the person can attach a statement if you refuse.']
    ];
    const questions = rows.map(([title, prompt, action], i) => ({ id: 'app' + (i + 1), title, prompt, action }));
    questions.push({ id: 'ndb', title: 'Notifiable Data Breaches', prompt: 'Could staff contain a breach, assess likely serious harm and notify the right people without waiting for a deadline?', action: 'Run a lost-device scenario. Name who contains it, assesses serious harm, documents remedial action and notifies the OAIC and people at risk.' });
    const scope = { covered: 'The federal Act applies', potentially_exempt: 'We may be exempt', unsure: 'We need to check' };
    const choices = { yes: 'Yes', partly: 'Partly', no: 'No', unknown: 'Not sure' };
    const privacyActUrl = 'https://www.legislation.gov.au/C2004A03712/latest/text';
    const conditionLabels = {
        ndbCovered: 'The entity and information are covered by the NDB scheme.',
        suspectedWithoutBelief: 'There are reasonable grounds for suspicion, without reasonable grounds yet to believe an eligible breach occurred.',
        beliefEligibleBreach: 'There are reasonable grounds to believe an eligible data breach occurred after considering any effective remedial action.',
        assessmentException: 'A statutory exception to this assessment duty has been confirmed.',
        notificationException: 'A statutory exception to the relevant notification duty has been confirmed.',
        appEntity: 'The organisation is an APP entity for this activity.',
        decisionProgram: 'The entity arranged for a program to make or directly and substantially assist the decision.',
        individualInformation: 'The program uses personal information about that individual for the decision.',
        significantEffect: 'The decision could reasonably be expected to significantly affect that individual’s rights or interests.',
        reportingBusiness: 'The entity meets section 26’s reporting-business definition, including the applicable turnover test or critical infrastructure category.',
        cyberImpact: 'A past, current or imminent cyber incident has affected the entity, or could reasonably be expected to affect it, directly or indirectly.',
        cyberPayment: 'An extorting entity made a demand to benefit from that incident or impact. The reporting entity gave the related payment or benefit, or learned another entity gave it on its behalf.'
    };
    function lawEdition(id, version, title, label, url, effectiveOn, scopeFields, exceptionFields, proof) {
        const conditions = names => names.map(field => ({ field, value: 'yes' }));
        return { id, version, title, sourceType: 'law', citation: { label, url }, effectiveOn, reviewOn: '2027-01-09',
            publication: 'published', appliesWhen: conditions(scopeFields), exceptions: conditions(exceptionFields), requiredProof: [proof] };
    }
    const eventEditions = [
        lawEdition('au.privacy.ndb.assessment', '1', 'Assess a suspected eligible data breach', 'Privacy Act 1988, s 26WH',
            privacyActUrl, '2018-02-22', ['ndbCovered', 'suspectedWithoutBelief'], ['assessmentException'],
            'When suspicion arose, the steps taken to assess the breach and the decision reached.'),
        lawEdition('au.privacy.ndb.notification', '1', 'Notify an eligible data breach', 'Privacy Act 1988, ss 26WK–26WL',
            privacyActUrl, '2018-02-22', ['ndbCovered', 'beliefEligibleBreach'], ['notificationException'],
            'A reviewed statement and a record of when the Commissioner and individuals were notified, or why an exception applied.'),
        lawEdition('au.privacy.app1.automated-decisions', '2026-12-10.1', 'Disclose qualifying automated decisions in the privacy policy',
            'Privacy and Other Legislation Amendment Act 2024, Schedule 1, Part 15', 'https://www.legislation.gov.au/C2024A00128/asmade/text',
            '2026-12-10', ['appEntity', 'decisionProgram', 'individualInformation', 'significantEffect'], [],
            'The relevant register entry and a reviewed policy describing the kinds of information and decisions covered.'),
        lawEdition('au.cyber-security.payment-report', '2026-12-09', 'Report a qualifying ransomware payment', 'Cyber Security Act 2024, ss 26–27',
            'https://www.legislation.gov.au/C2024A00098/latest/text', '2025-05-30', ['reportingBusiness', 'cyberImpact', 'cyberPayment'], [],
            'A record of the payment or awareness time and the reporting receipt, retained in the organisation’s own incident system.')
    ];
    Object.assign(resources, { eventEditions, conditionLabels });
    function isValidAnswers(answers) {
        if (!answers || ![Object.prototype, null].includes(Object.getPrototypeOf(answers)) || typeof answers !== 'object') return false;
        return Object.entries(answers).every(([id, value]) => typeof value === 'string' && (id === 'scope'
            ? Object.hasOwn(scope, value) : questions.some(q => q.id === id) && Object.hasOwn(choices, value)));
    }
    function nextActions(answers) {
        if (!isValidAnswers(answers)) return [];
        const actions = [];
        if (answers.scope !== 'covered') actions.push('Use the OAIC small-business checklist to confirm which rules apply to your activities. Keep your reasons with your privacy policy.');
        for (const id of ['ndb', 'app11', ...questions.map(q => q.id).filter(id => id !== 'app11' && id !== 'ndb')]) {
            const response = answers[id];
            if (response && response !== 'yes') actions.push(questions.find(q => q.id === id).action);
        }
        return actions.slice(0, 3);
    }
    return { ...resources, sources, scopeNote, turnoverChoices, exceptionChoices, coverageStep, breachNote, automatedNote, scope, choices, questions, isValidAnswers, nextActions };
}));
