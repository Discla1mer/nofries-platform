(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesAssessmentTypeOverview = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    // Editorial descriptions only. The live picker supplies access and actions.
    const types = Object.freeze([
        { name: 'NCSC cyber security check',
            purpose: 'Start here if you want to know what to fix first.',
            outcome: 'See your biggest gaps in everyday safeguards, such as sign-in and backups.' },
        { name: 'NIST CSF 2.0',
            purpose: 'Use this when you need a wider view of how you manage cyber risk.',
            outcome: 'Compare six functions, from governing risk to recovering after an incident, and see which need attention.' },
        { name: 'ISO 27001 readiness self-assessment',
            purpose: 'Use this when a customer asks how you manage information security.',
            outcome: 'See readiness by topic and which safeguards apply to your organisation.' }
    ].map(Object.freeze));

    function render(host) {
        const doc = host.ownerDocument;
        function text(tag, value) {
            const node = doc.createElement(tag);
            node.textContent = value;
            return node;
        }
        const title = text('h2', 'Which assessment fits?');
        const list = doc.createElement('ul');
        list.className = 'ncsc-assessment-list';
        list.setAttribute('role', 'list'); // Retain list semantics with marker-free styling.
        for (const type of types) {
            const item = doc.createElement('li');
            item.className = 'dashboard-panel';
            item.append(text('h3', type.name), text('p', type.purpose), text('p', type.outcome));
            list.append(item);
        }
        host.replaceChildren(title, list);
    }
    return { types, render };
}));
