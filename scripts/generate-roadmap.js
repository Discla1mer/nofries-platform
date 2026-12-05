'use strict';

const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const marker = /<!-- ROADMAP:START -->[\s\S]*?<!-- ROADMAP:END -->/;
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// Stable anchors: inbound links and tests rely on the Done and In progress ids.
const LANE_IDS = { 'Done': 'roadmap-live', 'In progress': 'roadmap-development', 'Next': 'roadmap-next', 'Later': 'roadmap-later' };

function readRoadmap() {
    return JSON.parse(fs.readFileSync(path.join(root, 'docs/roadmap.md'), 'utf8').match(/```json\n([\s\S]*?)\n```/)[1]);
}

// The source records the date of its last customer-facing change, so regeneration is deterministic.
function formatDate(iso) {
    const [year, month, day] = iso.split('-').map(Number);
    if (!year || !MONTHS[month - 1] || !day) throw new Error(`Invalid lastUpdated date: ${iso}`);
    return `${day} ${MONTHS[month - 1]} ${year}`;
}

// Four lines of work. Each card names its line, so the board reads without a key.
const THEMES = { check: 'Check', fix: 'Fix', prove: 'Prove', run: 'Run' };
const THEME_HINTS = { check: 'see where you stand', fix: 'close the gaps', prove: 'show others', run: 'run your account' };
// Planned work reads first, as a board of three columns; Done follows as one grid.
const BOARD = ['In progress', 'Next', 'Later'];

function renderRoadmap(data = readRoadmap()) {
    const lanes = Object.keys(data.lanes);
    const order = [...BOARD.filter(lane => lanes.includes(lane)), ...lanes.filter(lane => !BOARD.includes(lane))];
    // Keep the stage keys stable for existing CSS and inbound links.
    const label = lane => escape(data.laneLabels?.[lane] || lane);
    const lines = ['<!-- ROADMAP:START -->', '<header class="public-roadmap-intro">',
        '<div><p class="eyebrow">The No Fries dashboard</p>',
        `<h1>${escape(data.title)}</h1><p class="home-lead">${escape(data.lead)}</p>`,
        `<p>Last updated <time datetime="${escape(data.lastUpdated)}">${formatDate(data.lastUpdated)}</time>.</p>`,
        `<p class="roadmap-service">${escape(data.serviceNote)} <a href="/pricing.html#pricing-managed-it">See Managed IT pricing</a>.</p></div>`,
        '<nav class="roadmap-counts" aria-label="Roadmap sections"><ul>'];
    for (const lane of order) {
        const count = data.items.filter(item => item.lane === lane).length;
        lines.push(`<li data-lane="${escape(lane)}"><a class="roadmap-jump" href="#${LANE_IDS[lane]}"><strong>${count}</strong> ${label(lane)}</a></li>`);
    }
    lines.push('</ul></nav>', '</header>',
        '<div class="roadmap-themes" role="group" aria-label="Show one line of work" hidden>');
    for (const [key, name] of Object.entries(THEMES)) lines.push(`<button type="button" data-theme="${key}" aria-pressed="false">${name}</button>`);
    lines.push('</div>',
        `<p class="roadmap-key">${Object.entries(THEMES).map(([key, name]) => `<span data-theme="${key}">${name}</span> ${THEME_HINTS[key]}`).join(' · ')}</p>`,
        '<div class="roadmap-board">');
    for (const lane of order) {
        if (lane === 'Done') lines.push('</div>');
        const id = LANE_IDS[lane];
        const items = data.items.filter(item => item.lane === lane);
        lines.push(`<section class="roadmap-lane" data-lane="${escape(lane)}" aria-labelledby="${id}">`,
            `<h2 id="${id}" tabindex="-1">${label(lane)} <span class="roadmap-count">${items.length}</span></h2>`,
            `<p class="roadmap-lane-note">${escape(data.lanes[lane])}</p>`);
        // Only Done work carries a period; planned lanes are deliberately undated.
        let period;
        if (lane === 'Done') lines.push('<div class="roadmap-done">');
        for (const item of items) {
            if (lane === 'Done' && item.period !== period) {
                period = item.period;
                lines.push(`<p class="roadmap-period">${escape(period)}</p>`);
            }
            if (!THEMES[item.theme] || !item.short) throw new Error(`Roadmap item ${item.id} needs a theme and short label`);
            const badge = lane === 'Done' ? '' : `<p class="roadmap-status">Planned</p>`;
            // The paid item keeps its historical #roadmap-planned anchor now that it is Done, so earlier links still land on it.
            lines.push(`<article data-roadmap-item="${escape(item.id)}"${item.id === 'paid-assessments' ? ' id="roadmap-planned" tabindex="-1"' : ''} data-theme="${escape(item.theme)}" data-short="${escape(item.short)}">`,
                `<h3>${escape(item.title)}</h3><p class="roadmap-tag">${THEMES[item.theme]}</p>${badge}<p>${escape(item.text)}</p>`);
            if (item.link) lines.push(`<p><a href="${escape(item.link.href)}">${escape(item.link.label)}</a></p>`);
            // PR and release provenance belongs in review evidence, not the customer page.
            lines.push('</article>');
        }
        if (lane === 'Done') lines.push('</div>');
        lines.push('</section>');
    }
    if (!order.includes('Done')) lines.push('</div>');
    lines.push('<details class="roadmap-fine"><summary>Fine print</summary>',
        `<p>${escape(data.notice)} What you can use depends on the access your organisation has agreed.</p>`,
        '</details>', '<!-- ROADMAP:END -->');
    return lines.join('\n');
}

if (require.main === module) {
    const file = path.join(root, 'roadmap.html');
    const html = fs.readFileSync(file, 'utf8');
    if (!marker.test(html)) throw new Error('Missing roadmap generation markers');
    fs.writeFileSync(file, html.replace(marker, renderRoadmap()));
}

module.exports = { readRoadmap, renderRoadmap, formatDate, marker, LANE_IDS, THEMES, BOARD };
