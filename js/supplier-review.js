(function () {
    'use strict';
    const categories = [
        ['Identity', 25], ['Data', 25], ['Sharing', 20], ['Visibility', 15], ['Recovery', 15]
    ];
    const points = new Map([['Pass', 1], ['Partial', 0.5], ['Fail', 0]]);
    const layerTitles = ['Vendor evidence', 'Organisation settings', 'Scoped outside-in observations'];
    const vendor = [
        ['Pass', 'Plan guide lists enforced sign-in.'], ['Pass', 'Terms describe deletion on request.'],
        ['Pass', 'Guide describes workspace-only links.'], ['Partial', 'Plan includes a limited activity history.'],
        ['Pass', 'Service guide describes tested recovery.']
    ];
    // Immutable fictional snapshots. Stale means a previously reviewed item is past its review date.
    const reviews = [
        { instance: 'Workshop', plan: 'Team', use: 'Drafting internal assembly instructions for the workshop.',
            layers: [vendor, [
                ['Partial', 'Administrator sign-in is enforced, member sign-in is optional.'],
                ['Pass', 'The retention setting matches the workshop policy.'],
                ['Fail', 'Anyone with the link can open a draft.'], ['Pass', 'Activity history is enabled.'],
                ['Stale', 'The last restore record was due for review on 1 November.']
            ], [
                ['Unknown', 'No observation supplied.'], ['Unknown', 'No observation supplied.'],
                ['Fail', 'A reviewer read an existing capture of a public draft-link label.'],
                ['Stale', 'The supplied observation was due for review on 1 October.'],
                ['Unknown', 'No observation supplied.']
            ]] },
        { instance: 'Training', plan: 'Starter', use: 'Drafting training exercises from fictional equipment examples.',
            layers: [[
                ['Partial', 'Plan guide lists optional sign-in.'], ['Pass', 'Terms describe deletion on request.'],
                ['Partial', 'Guide lists manual link expiry.'], ['Unknown', 'No current plan guide supplied.'],
                ['Unknown', 'No current restore statement supplied.']
            ], [
                ['Pass', 'Sign-in is required for every member.'], ['Pass', 'Only fictional examples are allowed.'],
                ['Pass', 'Sharing is limited to workspace members.'], ['Unknown', 'No settings record supplied.'],
                ['Unknown', 'No restore record supplied.']
            ], [
                ['Unknown', 'No observation supplied.'], ['Unknown', 'No observation supplied.'],
                ['Pass', 'The reviewer read a supplied capture showing a member-only link label.'],
                ['Unknown', 'No observation supplied.'], ['Unknown', 'No observation supplied.']
            ]] }
    ];

    function scoreLayer(evidence) {
        let coverage = 0;
        let earned = 0;
        categories.forEach(([, weight], index) => {
            const result = evidence[index]?.[0];
            if (points.has(result)) {
                coverage += weight;
                earned += weight * points.get(result);
            }
        });
        return { coverage, score: coverage >= 70 ? Math.round(earned * 100 / coverage) : null };
    }

    function mount(document) {
        const get = id => document.getElementById(id);
        const element = (tag, label) => {
            const node = document.createElement(tag);
            node.textContent = label;
            return node;
        };
        const instance = get('instance');
        const decision = get('decision');
        const choices = new Map();
        for (const review of reviews) {
            const option = element('option', review.plan + ' · ' + review.instance);
            option.value = review.instance;
            instance.append(option);
        }
        function render() {
            const review = reviews[instance.selectedIndex];
            get('use').textContent = 'Intended use: ' + review.use;
            get('layers').replaceChildren(...review.layers.map((evidence, index) => {
                const card = document.createElement('article');
                const { coverage, score } = scoreLayer(evidence);
                const summary = element('p', score === null ? 'Score withheld' : 'Score ' + score + '%');
                summary.className = 'review-score';
                card.append(element('h3', layerTitles[index]), summary, element('p', coverage + '% coverage'));
                const details = document.createElement('details');
                details.append(element('summary', 'Inspect ' + ['vendor evidence', 'settings evidence', 'reviewed observations'][index]));
                const list = document.createElement('dl');
                categories.forEach(([name, weight], i) => {
                    const [status, note] = evidence[i];
                    list.append(element('dt', name + ' (' + weight + '%) · ' + status), element('dd', note));
                });
                details.append(list);
                card.append(details);
                return card;
            }));
            decision.value = choices.get(review.instance) || '';
            get('decision-status').textContent = '';
        }
        decision.addEventListener('change', () => {
            choices.set(instance.value, decision.value);
            get('decision-status').textContent = decision.value
                ? instance.value + ' decision: ' + decision.value + '.' : 'Decision cleared.';
        });
        instance.addEventListener('change', render);
        render();
        get('review').hidden = false;
    }
    if (typeof module === 'object' && module.exports) module.exports = { reviews, scoreLayer };
    else mount(document);
}());
