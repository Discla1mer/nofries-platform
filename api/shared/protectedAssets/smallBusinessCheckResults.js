(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesSmallBusinessCheckResults = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    // Only these two published No Fries profiles use this view. No runtime lookup or registration.
    const pins = new Map([
        ['ai_use', ['f3a5ae75ef87d070603dd28dbf406803d6d0d7a1a2ccb9457c9fac61f6b8a45a', '8218e413c822654c86eb42521bffe069b7468401b5f89b018b54a01ec09055d4']],
        ['it_optimisation', ['3690d7be0e6d80eca7473856e91ac4634d9346c9625b9b0e524da0cf8a0a2d14', '858535fde7c3accf22e265d80e9b3559b29b3a2c4879d409991659954597edc0']]
    ]);
    const labels = new Map([['yes', 'Yes'], ['partial', 'Partly'], ['no', 'No'], ['unknown', 'Unknown']]);

    function render(root, profile, result) {
        root.replaceChildren();
        const id = profile?.framework?.id;
        const pin = pins.get(id);
        const ref = result?.profileRef;
        if (!pin || profile.profile?.id !== id + '_small_business' || profile.profile.version !== '1.0.0' ||
            profile.framework.version !== '1.0.0' || profile.catalogueSha256 !== pin[0] || profile.sourceCatalogueSha256 !== pin[1] ||
            ref?.frameworkId !== id || ref.frameworkVersion !== profile.framework.version ||
            ref.profileId !== profile.profile.id || ref.profileVersion !== profile.profile.version ||
            ref.catalogueSha256 !== pin[0] || ref.sourceCatalogueSha256 !== pin[1] || !Array.isArray(result.responses)) {
            throw new Error('small_business_result_invalid');
        }
        const questions = new Map(profile.questions.map(q => [q.id, q]));
        const answers = new Map();
        const totals = new Map([...labels.keys()].map(key => [key, 0]));
        for (const row of result.responses) {
            if (!row || !questions.has(row.itemId) || answers.has(row.itemId) || !labels.has(row.optionId)) {
                throw new Error('small_business_result_invalid');
            }
            answers.set(row.itemId, labels.get(row.optionId));
            totals.set(row.optionId, totals.get(row.optionId) + 1);
        }

        function add(parent, tag, text) {
            const node = root.ownerDocument.createElement(tag);
            if (text !== undefined) node.textContent = text;
            parent.append(node);
            return node;
        }
        const panel = root.ownerDocument.createElement('section');
        panel.className = 'paid-results';
        add(panel, 'h2', profile.profile.title);
        add(panel, 'p', profile.statements.claim);
        const mix = Array.from(totals, ([key, count]) => labels.get(key) + ': ' + count);
        if (answers.size < questions.size) mix.push('Not answered: ' + (questions.size - answers.size));
        add(panel, 'p', mix.join(' · '));
        const domainsByControl = new Map(profile.controls.map(c => [c.id, c.domainId]));
        for (const domain of profile.domains) {
            const details = add(panel, 'details');
            add(details, 'summary', domain.title);
            const list = add(details, 'dl');
            for (const q of questions.values()) {
                if (domainsByControl.get(q.controlId) !== domain.id) continue;
                add(list, 'dt', q.prompt);
                add(list, 'dd', answers.get(q.id) ?? 'Not answered');
            }
        }
        add(panel, 'p', profile.statements.attribution);
        root.replaceChildren(panel);
    }
    return { render };
}));
