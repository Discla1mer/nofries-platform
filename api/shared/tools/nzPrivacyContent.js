(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesNzPrivacyContent = factory();
}(globalThis, function () {
    'use strict';
    const choices = Object.freeze({ yes: 'Yes', partly: 'Partly', no: 'No', unknown: 'Not sure' });
    const principles = 'https://www.privacy.org.nz/privacy-principles/';
    const act = 'https://www.legislation.govt.nz/act/public/2020/31/en/latest/';
    function principle(number, title, prompt, action) {
        return { id: 'ipp' + number.toLowerCase(), title: 'IPP ' + number + ' · ' + title, prompt, action,
            source: principles + number.toLowerCase() + '/' };
    }
    const questions = [
        principle('1', 'Purpose', 'Can you explain the lawful purpose and need for each detail you collect?',
            'Review one form. Remove fields you do not need and allow anonymous responses where identity is unnecessary.'),
        principle('2', 'Source', 'Do you collect from the person directly unless an IPP 2 exception applies?',
            'List your third-party sources and check the IPP 2 basis for each one.'),
        principle('3', 'Direct collection', 'Do people get the required notice when you collect their details directly?',
            'Review the notice on a form against IPP 3, including who receives the details and what happens if someone declines.'),
        principle('3A', 'Indirect collection', 'When details come from elsewhere, do you take reasonable steps to tell the person unless an exception applies?',
            'Trace one third-party feed. Check who gives notice, what it says and when it reaches the person.'),
        principle('4', 'Fair collection', 'Are collection methods lawful, fair and reasonably respectful of privacy, especially for children and young people?',
            'Walk through a collection step from a young person’s perspective. Remove intrusive or misleading requests.'),
        principle('5', 'Security', 'Do you use reasonable safeguards against loss, misuse and unauthorised access or disclosure?',
            'Review who can open a customer record and remove access that is no longer needed.'),
        principle('6', 'Access', 'Can people find out whether you hold their information and request access to it?',
            'Walk a sample access request through identity checks, search, review and response.'),
        principle('7', 'Correction', 'Can people ask for a correction and request that a statement be attached if you decline?',
            'Test how staff attach a requested statement so it is read alongside the disputed information.'),
        principle('8', 'Accuracy', 'Before use or disclosure, do you take reasonable steps to check the information is fit for that purpose?',
            'Check a sample record for accuracy, completeness, relevance, currency and anything misleading.'),
        principle('9', 'Retention', 'Do you stop keeping personal information once its lawful purposes no longer require it?',
            'Choose a record type, check retention obligations and test its disposal process.'),
        principle('10', 'Use', 'Do you check the original purpose or a permitted exception before using information for something new?',
            'Compare a proposed reuse with the original purpose and document the applicable basis internally.'),
        principle('11', 'Disclosure', 'Do staff check that IPP 11 permits a disclosure before sharing information?',
            'Take one routine disclosure and check its purpose, recipient and legal basis.'),
        principle('12', 'Overseas disclosure', 'When IPP 12 applies, do you check the basis for disclosing information overseas?',
            'Review an overseas recipient’s safeguards. If relying on individual authorisation, explain any potential lack of comparable protection first.'),
        principle('13', 'Unique identifiers', 'Do you assign identifiers only when necessary for efficient operations and guard against misuse?',
            'Check identity before assigning an ID. Review reuse of another agency’s ID and mask identifiers on receipts.'),
        { id: 'breach', title: 'Breach notification', prompt: 'Can staff recognise a notifiable breach and promptly notify the right people?',
            action: 'Rehearse a fictional breach. Assess potential harm, name who contacts the Commissioner and affected people, and test the contact route.',
            source: 'https://www.privacy.org.nz/' },
        { id: 'officer', title: 'Privacy officer', prompt: 'Has your organisation appointed at least one privacy officer?',
            action: 'Name the officer and tell staff how to reach them about requests, privacy duties and Commissioner investigations.',
            source: 'https://www.privacy.org.nz/resources-and-learning/knowledge-base/view/179/' }
    ];
    const notes = {
        ipp3a: [
            'IPP 3A took effect on 1 May 2026. Section 25A excludes information collected earlier. Give notice as soon as reasonably practicable after collection, unless given sooner.',
            'Cover the collection, purpose, intended recipients, names and addresses of the collecting and holding agencies, any law authorising or requiring collection, and access and correction rights.',
            'Check clauses (3)–(7) before relying on an exception. Examples include prior awareness of every required detail, publicly available information, or notification being impracticable on reasonable grounds in the particular case. Record the specific grounds internally.'
        ],
        breach: [
            'Sections 112–115 require notification when it is reasonable to believe a breach has caused serious harm to someone affected or is likely to do so. Assess sensitivity, likely harm, who has the information, protections, mitigation and other relevant factors.',
            'Notify the Commissioner and affected people as soon as practicable after becoming aware of a notifiable breach. Where direct notice is impracticable, check the public notice requirement. Section 116 sets out exceptions and permitted delays for notifying individuals.',
            'The Commissioner expects notice to its office within 72 hours of awareness of a notifiable breach. That is guidance. The statutory duty can require earlier action.'
        ]
    };
    const systemExamples = [
        { system: 'IT service desk', metadata: {
            'Information kinds': 'Work contact details and device identifiers',
            'Purpose': 'Route support requests and return equipment',
            'Recipients': 'Service desk and equipment team',
            'Hosting country': 'New Zealand',
            'Support country': 'Australia',
            'Retention trigger': 'Ticket closure starts the disposal review'
        } },
        { system: 'AI meeting summary tool', metadata: {
            'Information kinds': 'Meeting transcripts and draft summaries',
            'Purpose': 'Prepare internal meeting notes for review',
            'Recipients': 'Meeting organiser and contracted processing service',
            'Hosting country': 'Australia',
            'Support country': 'Unknown. Ask where support staff can open transcripts.',
            'Retention trigger': 'Approval of the minutes triggers deletion of the transcript'
        } }
    ];
    const ids = new Set(questions.map(q => q.id));
    function plain(value) {
        return value != null && typeof value === 'object' &&
            [Object.prototype, null].includes(Object.getPrototypeOf(value));
    }
    function isValidPayload(payload) {
        return plain(payload) && Object.keys(payload).length === 1 && Object.hasOwn(payload, 'answers') &&
            plain(payload.answers) && Object.entries(payload.answers).every(([id, answer]) =>
                ids.has(id) && typeof answer === 'string' && Object.hasOwn(choices, answer));
    }
    function prioritise(answers) {
        const first = ['breach', 'officer', 'ipp5'];
        return [...first.map(id => questions.find(q => q.id === id)), ...questions.filter(q => !first.includes(q.id))]
            .filter(q => Object.hasOwn(answers, q.id) && ['no', 'unknown', 'partly'].includes(answers[q.id])).slice(0, 3);
    }
    return { questions, choices, notes, systemExamples, act, isValidPayload, prioritise };
}));
