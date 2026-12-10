(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesCheckHeadlines = factory();
}(globalThis, function () {
    'use strict';
    // Inputs come from the caller's authorised, saved result. No reads or score calculation.
    const count = value => Number.isSafeInteger(value) && value >= 0;
    function enoughAnswersToEstimate(model) {
        return !!model && model.total > 0 && model.completed / model.total >= 0.5;
    }
    function ncsc(model) {
        if (!model || !count(model.total) || !count(model.completed) || !count(model.unknown)) return null;
        if (!enoughAnswersToEstimate(model)) return { headline: 'Not enough answers to estimate yet, confirm your Unknowns first', note: '' };
        const percentage = value => typeof value === 'string' && /^\d+(?:\.\d+)?%$/.test(value)
            ? Number(value.slice(0, -1)) : NaN;
        const low = percentage(model.lowerDisplay), high = percentage(model.upperDisplay);
        if (!(low >= 0 && low <= high && high <= 100)) return null;
        return { headline: Math.round(low) + '% in place', note: model.unknown
            ? 'Up to ' + Math.round(high) + '% if your ' + model.unknown + ' Unknown ' + (model.unknown === 1 ? 'answer is' : 'answers are') + ' Yes'
            : '' };
    }
    function practices(key, questions, answers) {
        if (!['essential_eight_ml1', 'nz_privacy', 'au_privacy', 'ai_governance'].includes(key) ||
            !Array.isArray(questions) || !questions.length || !answers || typeof answers !== 'object') return null;
        const values = questions.map(q => answers[q.id]);
        const totals = { yes: 0, partly: 0, no: 0, unknown: 0, missing: 0 };
        for (const answer of values) {
            if (answer === undefined) totals.missing++;
            else if (answer === 'partial' || answer === 'partly') totals.partly++;
            else if (answer === 'unknown' || answer === 'not_sure') totals.unknown++;
            else if (answer === 'yes' || answer === 'no') totals[answer]++;
            else return null;
        }
        if (totals.missing === values.length) return null;
        const notes = [];
        if (key === 'essential_eight_ml1') notes.push('Not a maturity rating');
        if (totals.partly) notes.push(totals.partly + ' partly in place');
        if (totals.unknown) notes.push(totals.unknown + ' unknown');
        if (totals.missing) notes.push(totals.missing + ' unanswered');
        const known = totals.yes + totals.partly + totals.no;
        return { headline: known ? totals.yes + ' of ' + values.length +
            (key === 'ai_governance' ? ' in place' : ' practices in place') : 'Still to confirm', note: notes.join(' · ') };
    }
    function itReview(findings) {
        return Array.isArray(findings) ? { headline: findings.length + (findings.length === 1 ? ' thing' : ' things') + ' to review', note: '' } : null;
    }
    function card(doc, result) {
        const section = doc.createElement('section');
        section.className = 'ncsc-scorecard check-headline';
        section.tabIndex = -1;
        const heading = doc.createElement('h3');
        heading.className = 'ncsc-result-value';
        heading.textContent = result.headline;
        section.append(heading);
        if (result.note) {
            const note = doc.createElement('p');
            note.textContent = result.note;
            section.append(note);
        }
        return section;
    }
    return Object.freeze({ ncsc, practices, itReview, card, enoughAnswersToEstimate });
}));
