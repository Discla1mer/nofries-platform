'use strict';

// Roadmap filter: show one line of work across Now, Next, Later and Done.
// Without script every card stays visible and the filter buttons stay hidden.
(function () {
    function start() {
        const themes = document.querySelector('.roadmap-themes');
        const lanes = Array.from(document.querySelectorAll('.roadmap-lane'));
        if (!themes || !lanes.length) return;
        let focus = null;
        themes.hidden = false;
        themes.addEventListener('click', event => {
            const button = event.target.closest('button[data-theme]');
            if (!button) return;
            focus = focus === button.dataset.theme ? null : button.dataset.theme;
            for (const each of themes.querySelectorAll('button')) each.setAttribute('aria-pressed', String(each.dataset.theme === focus));
            for (const lane of lanes) {
                const cards = Array.from(lane.querySelectorAll('article[data-theme]'));
                for (const card of cards) card.hidden = Boolean(focus) && card.dataset.theme !== focus;
                lane.classList.toggle('is-empty', cards.every(card => card.hidden));
                // Done keeps its period heading only while it has cards to show.
                for (const period of lane.querySelectorAll('.roadmap-period')) period.hidden = cards.every(card => card.hidden);
            }
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
