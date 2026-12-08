'use strict';
// Loopback product review using the shared evaluator with synthetic service profiles.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { evaluateObligation } = require('../api/shared/obligations/applicability');
const { supplierRule, prompts, makeDraft } = require('../api/shared/healthPack/supplierRequest');
const scenarios = require('../examples/health-supplier/scenarios.json');
const labels = { mfa: 'Multi-factor authentication', access: 'Access reviews', logging: 'Logging',
    backups: 'Backups', restore: 'Restore tests', offshore: 'Offshore support', breach: 'Breach contact' };
function render(params) {
    const scenario = scenarios.find((_, i) => String(i) === params.get('scenario')) || scenarios[0];
    const decision = evaluateObligation(supplierRule, scenario.profile, '2026-12-09');
    const selected = Object.keys(prompts).filter(key => params.getAll('topic').includes(key));
    let result = '';
    if (params.has('review')) {
        if (decision.status !== 'applies') {
            result = decision.status === 'unknown' ? 'Confirm supplier-management scope before preparing a request.'
                : 'This sample request is outside the selected scope.';
        } else if (!selected.length) result = 'Choose at least one proof topic.';
        else {
            const draft = makeDraft(decision, selected);
            result = '<p>' + draft.instructions + '</p><ol>' + draft.questions.map(q => '<li>' + q + '</li>').join('') + '</ol>';
        }
    }
    // Only fixed fixture strings and catalogue prompts reach markup.
    return `<!doctype html><html lang="en-NZ"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Review a health supplier request</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/home.css">
    <main class="shell ad-landing"><h1>Prepare a health supplier proof request</h1>
    <p>Try a fictional service. Choose only the evidence you need and review the wording locally.</p>
    <form method="get" action="/"><label>Service scope <select name="scenario">${scenarios.map((s, i) =>
        '<option value="' + i + '"' + (s === scenario ? ' selected' : '') + '>' + s.label + '</option>').join('')}</select></label>
    <fieldset><legend>Proof topics</legend>${Object.entries(labels).map(([key, label]) =>
        '<p><label><input type="checkbox" name="topic" value="' + key + '"' + (selected.includes(key) ? ' checked' : '') + '> ' + label + '</label></p>').join('')}</fieldset>
    <button name="review" value="1">Review request</button></form>
    ${result ? '<section><h2>Request review</h2>' + result + '</section>' : ''}
    <p>These sample questions support a supplier review. <a href="${supplierRule.citation.url}">${supplierRule.citation.label} (PDF)</a></p>
    </main></html>`;
}
const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'GET' || !['/', '/style.css', '/home.css'].includes(url.pathname)) {
        res.writeHead(404); res.end(); return;
    }
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if (url.pathname === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(render(url.searchParams));
    } else {
        res.setHeader('Content-Type', 'text/css');
        res.end(fs.readFileSync(path.join(__dirname, '..', url.pathname.slice(1))));
    }
});
server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port));
