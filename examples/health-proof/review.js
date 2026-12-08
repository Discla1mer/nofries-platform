'use strict';
const model = globalThis.NoFriesHealthProofPack;
const fixtures = {
    hosting: {scope: { tenantId: 'fixture-tenant', organisationId: 'fixture-org', serviceId: 'fixture-hosting' },
        statuses: { mfa: 'reviewed', access: 'gap', logging: 'unknown', backup: 'reviewed',
            restore: 'gap', offshore: 'unknown', breach: 'reviewed' }},
    support: {scope: { tenantId: 'fixture-tenant', organisationId: 'fixture-org', serviceId: 'fixture-support' },
        statuses: { mfa: 'reviewed', access: 'reviewed', logging: 'gap', backup: 'unknown',
            restore: 'unknown', offshore: 'gap', breach: 'reviewed' }}
};
let evidence;
const get = id => document.getElementById(id);
let pack = null;
let now = Date.UTC(2026, 11, 9);
function render(message) {
    const projection = model.reviewPack(evidence?.scope, pack, now);
    get('items').replaceChildren();
    for (const item of projection?.items || []) {
        const row = document.createElement('li');
        row.textContent = item.topic + ' — ' + item.status;
        get('items').append(row);
    }
    get('notice').textContent = projection ? 'Available until ' + projection.expiresAt.slice(0, 10) + ' at 00:00 UTC.' : message;
    get('revoke').disabled = get('advance').disabled = !projection;
}
function clearPreview() {
    pack = null;
    render('Choose Preview selected topics to review this selection.');
}
for (const [key, title] of Object.entries(model.topics)) {
    const line = document.createElement('p'), label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox'; input.value = key;
    input.addEventListener('change', clearPreview);
    label.append(input, ' ' + title); line.append(label); get('topics').append(line);
}
get('service').onchange = () => {
    evidence = fixtures[get('service').value];
    pack = null;
    for (const input of get('topics').querySelectorAll('input')) input.checked = false;
    get('topics').disabled = get('prepare').disabled = !evidence;
    render(evidence ? 'Select topics for this service.' : 'Choose a service to start.');
};
get('duration').onchange = clearPreview;
get('prepare').onclick = () => {
    const selected = [...get('topics').querySelectorAll(':checked')].map(el => el.value);
    pack = selected.length ? model.createPack(evidence.scope, evidence, selected, Number(get('duration').value), now) : null;
    render('Select at least one topic to preview.');
};
get('revoke').onclick = () => {
    pack = model.revokePack(evidence.scope, pack, now);
    render('Revoked. The pack is unavailable.');
};
get('advance').onclick = () => {
    now = pack.expiresAt;
    render('Expired. The pack is unavailable.');
};
