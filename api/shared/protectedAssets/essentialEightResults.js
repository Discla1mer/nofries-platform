(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesEssentialEightResults = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const profileId = 'nf-essential-eight-ml1';
    const version = '2026-12-11.1';
    const pin = '7d23ddb04b601b15e032e060c4a9cf70e319ab72a527ee94c17fe880b2816288';
    const labels = new Map([['yes', 'Yes'], ['partial', 'Partly'], ['no', 'No'], ['unknown', 'Not sure']]);

    // The caller supplies the published profile and its bound responses; this component performs no reads.
    function render(root, profile, result) {
        root.replaceChildren();
        const ref = result?.profileRef;
        if (profile?.profile?.id !== profileId || profile.profile.version !== version || profile.catalogueSha256 !== pin ||
            ref?.profileId !== profileId || ref.profileVersion !== version || ref.catalogueSha256 !== pin ||
            ref.frameworkId !== profile.framework.id || ref.frameworkVersion !== profile.framework.version ||
            ref.sourceCatalogueSha256 !== profile.sourceCatalogueSha256 || !Array.isArray(result.responses)) throw new Error('essential_eight_result_invalid');
        const questions = new Map(profile.questions.map(q => [q.id, q]));
        const responses = new Map();
        const totals = new Map([...labels.values()].map(label => [label, 0]));
        for (const row of result.responses) {
            if (!row || !questions.has(row.itemId) || responses.has(row.itemId) || !labels.has(row.optionId)) {
                throw new Error('essential_eight_result_invalid');
            }
            const label = labels.get(row.optionId);
            responses.set(row.itemId, label);
            totals.set(label, totals.get(label) + 1);
        }
        const doc = root.ownerDocument;
        function add(parent, tag, text) {
            const node = doc.createElement(tag);
            if (text !== undefined) node.textContent = text;
            parent.append(node);
            return node;
        }
        const panel = doc.createElement('section');
        panel.className = 'paid-results';
        add(panel, 'h2', profile.profile.title);
        add(panel, 'p', profile.statements.claim);
        // The first limitation is the Essentials caveat; the second says Partly earns no credit.
        const notes = add(panel, 'ul');
        for (const limitation of profile.statements.limitations) add(notes, 'li', limitation);
        const mix = Array.from(totals, ([label, count]) => label + ': ' + count);
        const missing = questions.size - responses.size;
        if (missing) mix.push('Not answered: ' + missing);
        add(panel, 'p', mix.join(' · '));
        for (const domain of profile.domains) {
            const group = add(panel, 'details');
            const controls = new Set(profile.controls.filter(c => c.domainId === domain.id).map(c => c.id));
            const items = profile.questions.filter(q => controls.has(q.controlId));
            // Only Yes counts toward Maturity Level One; Partly earns no credit.
            const yes = items.filter(q => responses.get(q.id) === labels.get('yes')).length;
            add(group, 'summary', domain.title + ' · ' + yes + ' of ' + items.length + ' Yes');
            const list = add(group, 'dl');
            for (const question of items) {
                add(list, 'dt', question.prompt);
                add(list, 'dd', responses.get(question.id) ?? 'Not answered');
            }
        }
        const credit = add(panel, 'aside');
        add(credit, 'h3', 'Source and licence');
        add(credit, 'p', profile.statements.attribution);
        const source = add(credit, 'a', 'ASD Essential Eight maturity model');
        source.setAttribute('href', 'https://www.cyber.gov.au/publication/essential-eight-maturity-model');
        add(credit, 'span', ' · ');
        const licence = add(credit, 'a', 'CC BY 4.0');
        licence.setAttribute('href', 'https://creativecommons.org/licenses/by/4.0/');
        root.replaceChildren(panel);
    }
    return { render };
}));
