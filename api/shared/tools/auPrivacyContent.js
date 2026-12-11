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
        automated: base + 'australian-privacy-principles/australian-privacy-principles-guidelines/chapter-1-app-1-open-and-transparent-management-of-personal-information',
        tfn: base + 'privacy-legislation/the-privacy-act/tax-file-numbers'
    };
    const scopeNote = 'For private businesses in Australia that handle personal information. Use annual turnover for any financial year since 2002. For a business that operated for part of a year, project a full year from that period.';
    const turnoverChoices = { over: 'More than A$3 million', small: 'A$3 million or less', unknown: 'Not sure' };
    const exceptionChoices = { health: 'Health-service exception', other: 'Another exception may apply',
        none: 'Checked the list — none apply', unknown: 'Not sure' };
    // Businesses the Act covers whatever their turnover (OAIC small-business guidance).
    const exceptionList = [
        'Trading in personal information',
        'Providing services under a Commonwealth contract',
        'Being related to a business the Act covers',
        'Being a reporting entity under the AML/CTF Act. From 1 July 2026 this can include lawyers, accountants, real estate businesses and jewellers.',
        'Being a credit reporting body. A small business that is a credit provider must still follow the credit reporting rules.',
        'Being accredited under the Consumer Data Right',
        'Running a residential tenancy database',
        'Being a registered or recognised employee association',
        'Conducting protected action ballots',
        'Being prescribed by the Privacy Regulation 2013',
        'Choosing to opt in to the Act'
    ];
    const tfnNote = 'The Privacy (Tax File Number) Rule 2015 applies to any business that holds individuals’ tax file numbers, even one covered by the small business exemption. A data breach involving tax file numbers can be notifiable.';
    function coverageStep(turnover, exception) {
        if (turnover === 'over') return 'The business generally falls under the federal Act. Start with APP 1 below and check that your privacy policy describes what you do.';
        if (exception === 'health') return 'The health-service exception applies regardless of turnover. Start with APP 5 below and review the notice people receive when you collect health information.';
        if (turnover === 'small' && exception === 'none') return 'The small-business exemption may apply. Keep your reasons and review any duties specific to an activity, state, territory or contract.';
        if (turnover || exception) return 'Check the OAIC small-business checklist before deciding. Some exceptions cover a whole business and others cover only particular activities.';
        return 'Choose a turnover range to see where to start.';
    }
    const breachNote = 'If you suspect an eligible breach, contain it and assess promptly. Take all reasonable steps to finish the assessment within 30 calendar days of becoming aware of grounds for suspicion. If you have reasonable grounds to believe there was unauthorised access or disclosure (or loss likely to lead to it) likely to cause serious harm, and remedial action has not prevented that risk, notify the OAIC and people at risk as soon as practicable, unless an exception applies. Do not wait 30 days to notify.';
    const decisionDisclosure = {
        id: 'au.privacy.app1.automated-decisions', version: '2026-12-10.1', effectiveOn: '2026-12-10',
        source: 'https://www.legislation.gov.au/C2024A00128/asmade/text',
        fields: [
            ['covered', 'Is the organisation an APP entity for this activity?'],
            ['arranged', 'Did the organisation arrange for the program to make or directly and substantially assist this decision?'],
            ['personal', 'Does the program use personal information about the individual to do that?'],
            ['effect', 'Could the decision reasonably be expected to significantly affect that person’s rights or interests?']
        ]
    };
    function decisionOutcome(facts, day) {
        if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
            !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) return 'unknown';
        if (day < decisionDisclosure.effectiveOn) return 'future';
        const values = decisionDisclosure.fields.map(([key]) => facts?.[key]);
        if (values.includes('no')) return 'outside';
        return values.every(v => v === 'yes') ? 'inScope' : 'unknown';
    }
    Object.assign(resources, { decisionDisclosure, decisionOutcome });
    const automatedNote = 'From 10 December 2026, extra APP 1 privacy policy disclosures apply where you arrange for a program to use personal information to make, or directly and substantially help make, decisions reasonably expected to significantly affect a person’s rights or interests. Identify the kinds of decisions and personal information involved.';
    // Pin the legal edition separately from the fictional facts of the drill.
    const ndbAssessment = {
        id: 'au.privacy.ndb.assessment', version: '1', publication: 'published', sourceType: 'law',
        title: 'Assess a suspected eligible data breach',
        citation: { label: 'Privacy Act 1988, s 26WH', url: 'https://www.legislation.gov.au/C2004A03712/latest/text' },
        effectiveOn: '2018-02-22', reviewOn: '2027-01-09',
        // Human-reviewed preconditions for this scenario; never infer these from turnover or sector.
        preconditions: ['Covered by the NDB scheme', 'Reasonable grounds to suspect an eligible breach', 'No reasonable grounds yet to believe it occurred'],
        requiredProof: ['When suspicion arose, the steps taken to assess the breach and the decision reached.']
    };
    const drill = {
        scenario: 'A fictional Australian business covered by the NDB scheme discovers on 9 December that a file containing customer contact details and invoice references may have gone to the wrong recipient. It restricts access and starts an assessment.',
        findings: {
            suspected: { label: 'Access is still being investigated', title: 'Continue the assessment',
                next: 'Investigate promptly. Take all reasonable steps to finish by 8 January, 30 calendar days after the day suspicion arose. Establish who could access the file and whether serious harm is likely.' },
            remedied: { label: 'Remedy prevented serious harm', title: 'Document the remedy',
                next: 'Record what stopped the risk and why a reasonable person would now consider serious harm unlikely for everyone affected. Reassess if new evidence changes that conclusion.' },
            eligible: { label: 'Serious harm remains likely', title: 'Prepare the statement and notify as soon as practicable',
                next: 'The team now has reasonable grounds to believe an eligible breach occurred and has checked that no exception applies. Prepare the statement for the Commissioner and notify the relevant individuals as soon as practicable.' }
        }
    };
    const draftNotice = [
        ['Organisation and contact', '[Insert the organisation name and an approved contact channel.]'],
        ['What happened', 'A file was disclosed to an unintended recipient. The business restricted access and investigated the disclosure.'],
        ['Kinds of information', 'Customer contact details and invoice references.'],
        ['Steps people can take', 'Check unexpected payment requests through a contact channel you already trust. Contact the organisation if you receive a suspicious request.']
    ];
    Object.assign(resources, { ndbAssessment, drill, draftNotice });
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
    const privacyAct = 'https://www.legislation.gov.au/C2004A03712/latest/text';
    const proofReviews = [
        { app: 1, clause: '1.3–1.5', trigger: null, title: 'Review the privacy policy',
            prompt: 'Does the current policy explain actual handling, access, corrections and complaints, and likely overseas disclosures?',
            proof: 'A dated policy review and a working link to the policy.', followUp: 'Compare the policy with one collection point and record which parts need updating.' },
        { app: 5, clause: '5.1–5.2', trigger: 'collectsPersonal', title: 'Review a collection notice',
            prompt: 'Were reasonable steps taken, if needed, to notify the person or make them aware of the applicable matters at or before collection, or as soon as practicable afterwards?',
            proof: 'A blank collection form or referral notice, its version, audience and when it was provided.',
            followUp: 'Trace one direct collection and one referral. Check the purpose, usual disclosures, consequences of non-provision and the policy contact.' },
        { app: 8, clause: '8.1–8.2', trigger: 'overseasDisclosure', title: 'Review an overseas disclosure',
            prompt: 'Is this a disclosure to an overseas recipient? Check effective control and any APP 8.2 exception before assessing reasonable steps.',
            proof: 'A reviewed recipient, destination, contractual safeguards and the basis for any exception.',
            followUp: 'Check reasonable steps before disclosure. A hosting location alone does not establish that disclosure occurred.' },
        { app: 11, clause: '11.1–11.3', trigger: 'holdsPersonal', title: 'Review protection and disposal',
            prompt: 'Do technical and organisational measures match how the information is held? If it is no longer needed for a permitted purpose, do destruction or de-identification duties apply?',
            proof: 'A dated access review and disposal decision showing any legal retention requirement.',
            followUp: 'Check whether the record is a Commonwealth record, or a law or court/tribunal order requires retention, before approving disposal.' },
        { app: 12, clause: '12.1–12.10', trigger: 'accessRequestForHeldInformation', title: 'Review an access request',
            prompt: 'Can the organisation provide access in the manner requested? Check identity and any applicable refusal grounds.',
            proof: 'A dated request-handling checklist showing the decision and response approach, without the person’s details.',
            followUp: 'Respond within a reasonable period. If refusing, consider alternative access and give the required written reasons and complaint options.' },
        { app: 13, clause: '13.1–13.5', trigger: 'correctionRequiredOrRequested', title: 'Review a correction',
            prompt: 'Having regard to its purpose, does the information need correcting, or has the individual requested a correction?',
            proof: 'A dated correction decision, downstream notification decision and response checklist.',
            followUp: 'If refusing a requested correction, explain the refusal and complaint options. If asked, take reasonable steps to associate the person’s statement with the record.' }
    ];
    for (const review of proofReviews) {
        const appliesWhen = [{ field: 'appEntity', value: 'yes' }];
        if (review.trigger) appliesWhen.push({ field: review.trigger, value: 'yes' });
        const edition = { id: 'au.privacy.app' + review.app, version: '2026-12-09.1',
            title: review.title, sourceType: 'law', citation: { label: 'Privacy Act 1988, Schedule 1, APP ' + review.clause, url: privacyAct },
            publication: 'published', effectiveOn: review.app === 11 ? '2024-12-11' : '2014-03-12', reviewOn: '2027-01-09',
            appliesWhen, exceptions: review.app === 8 ? [{ field: 'app8Exception', value: 'yes' }] : [], requiredProof: [review.proof] };
        questions[review.app - 1].review = { edition, prompt: review.prompt, followUp: review.followUp };
    }
    questions.push({ id: 'ndb', title: 'Notifiable Data Breaches', prompt: 'Could staff contain a breach, assess likely serious harm and notify the right people without waiting for a deadline?', action: 'Run a lost-device scenario. Name who contains it, assesses serious harm, documents remedial action and notifies the OAIC and people at risk.' });
    questions.push({ id: 'tfn', title: 'Tax file numbers', prompt: 'If you hold tax file numbers, for example for payroll, do you collect, use and share them only as tax and super laws allow, and keep them secure?', action: 'Find where tax file numbers are kept, such as payroll records. Limit access to staff who need them and securely destroy those no longer needed.' });
    const scope = { covered: 'The federal Act applies', potentially_exempt: 'We may be exempt', unsure: 'We need to check' };
    const reformWatch = Object.freeze({
        id: 'au.privacy.personal-data-protection-bill', version: '2026-12-09', publication: 'draft',
        title: 'Watch item: proposed privacy reforms',
        summary: 'The Attorney-General’s Department published the Privacy Amendment (Personal Data Protection) Bill 2026 as an exposure draft. Consultation closed on 18 September 2026. Last checked 9 December 2026.',
        source: 'https://consultations.ag.gov.au/rights-and-protections/privacy-reform/'
    });
    Object.assign(resources, { reformWatch });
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
    const paymentCheck = {
        id: 'au.cyber-security.payment-report', version: '2026-12-09',
        sources: [
            ['Cyber Security Act 2024, sections 26–27', 'https://www.legislation.gov.au/C2024A00098/asmade/2024-11-29/text/2/epub/OEBPS/document_1/document_1.html'],
            ['Ransomware Payment Reporting Rules 2025, rule 6', 'https://www.legislation.gov.au/F2025L00278/latest/text'],
            ['Mandatory ransomware payment report via Cyber.gov.au', 'https://www.cyber.gov.au/srp/ransomware-payment']
        ],
        entity: { business: 'Private entity carrying on business in Australia, with no critical infrastructure responsibility',
            critical: 'Responsible entity for a Part 2B critical infrastructure asset', other: 'Other or unsure' },
        turnover: { above: 'Above the applicable threshold', below: 'At or below it', unknown: 'Unsure' },
        event: { demand: 'A demand only', own: 'The entity made the payment',
            behalf: 'The entity learned another party paid on its behalf', unknown: 'Unsure whether anyone paid' }
    };
    function paymentNextStep(entity, turnover, event) {
        if (!event) return 'Choose a payment event to check the reporting clock.';
        if (event === 'demand') return 'A demand alone does not start the payment-reporting clock. Review other incident reporting duties separately.';
        if (event === 'unknown') return 'Establish whether a payment or benefit was provided, by whom, and when the entity became aware.';
        if (entity === 'business' && turnover === 'below') return 'The ordinary business turnover test is not met. Review any other incident reporting duties.';
        if (entity !== 'critical' && !(entity === 'business' && turnover === 'above')) {
            return 'Confirm the entity’s status at the time of payment. Commonwealth and State bodies and responsible entities for critical infrastructure cannot use the ordinary turnover test. Check whether Part 2B applies to the asset.';
        }
        const trigger = event === 'own' ? 'when the entity made the payment' : 'when the entity became aware of the payment made on its behalf';
        return 'An authorised person must report within 72 hours of ' + trigger + '. Use the mandatory ransomware payment report via Cyber.gov.au and provide the details known or reasonably ascertainable.';
    }
    Object.assign(resources, { paymentCheck, paymentNextStep });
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
    return { ...resources, sources, scopeNote, turnoverChoices, exceptionChoices, exceptionList, tfnNote, coverageStep, breachNote, automatedNote, scope, choices, questions, isValidAnswers, nextActions };
}));
