'use strict';
const controls = [
    ['dataKinds', 'Keeps operational data', 'operational'],
    ['activities', 'Manages suppliers', 'supplier-management'],
    ['auPresence', 'Has an Australian presence', 'yes']
];
const states = { applies: 'Matches scope', excluded: 'Outside scope', unknown: 'More information needed',
    future: 'Future edition', draft: 'Draft edition' };
const labels = { dataKinds: 'Keeps operational data', activities: 'Manages suppliers',
    auPresence: 'Has no Australian presence', support: 'Support is in Australia', hosting: 'Hosting is in Australia' };
const scopeProfile = {};
const el = (tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
};
function render() {
    const results = document.getElementById('results');
    results.replaceChildren();
    let matches = 0;
    for (const rule of previewCatalogue) {
        const decision = NoFriesApplicability.evaluateObligation(rule, scopeProfile, '2026-12-09');
        if (decision.status === 'applies') matches += 1;
        const article = document.createElement('article');
        article.append(el('h3', rule.title), el('strong', states[decision.status]));
        const details = el('details', '');
        details.append(el('summary', 'Decision and proof'));
        if (decision.status === 'draft') details.append(el('p', 'Proposed wording. Review again after publication.'));
        if (decision.status === 'future') details.append(el('p', 'This edition takes effect after the preview date.'));
        for (const reason of decision.reasons) {
            const kind = reason.kind === 'exception' ? 'Exception' : 'Scope condition';
            const answer = { yes: 'matches', no: 'does not match', unknown: 'unknown' }[reason.match];
            details.append(el('p', kind + ' — ' + labels[reason.field] + ' — ' + answer + '.'));
        }
        details.append(el('p', 'Suggested proof for this example: ' + rule.requiredProof.join(' ')));
        const source = el('p', rule.sourceType + ' · ');
        const citation = el(rule.citation.url ? 'a' : 'span', rule.citation.label);
        if (rule.citation.url) { citation.href = rule.citation.url; citation.rel = 'noreferrer'; }
        source.append(citation);
        details.append(source, el('p', 'Catalogue edition ' + rule.version + ' · Effective ' +
            rule.effectiveOn + ' · Review ' + rule.reviewOn));
        article.append(details);
        results.append(article);
    }
    document.getElementById('summary').textContent = matches + ' of ' + previewCatalogue.length + ' examples match.';
}
for (const [field, question, value] of controls) {
    const label = el('label', question);
    const select = el('select', '');
    select.autocomplete = 'off';
    for (const [id, name] of [['', 'Unknown'], ['yes', 'Yes'], ['no', 'No']]) select.add(new Option(name, id));
    select.addEventListener('change', () => {
        if (!select.value) delete scopeProfile[field];
        else if (field === 'auPresence') scopeProfile[field] = select.value;
        else scopeProfile[field] = select.value === 'yes' ? [value] : [];
        render();
    });
    label.append(select);
    document.getElementById('choices').append(label);
}
render();
