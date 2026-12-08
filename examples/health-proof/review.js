'use strict';
const model = globalThis.NoFriesHealthProofPack;
const scope = { tenantId: 'fixture-tenant', organisationId: 'fixture-org', serviceId: 'fixture-service' };
const evidence = { scope, statuses: { mfa: 'reviewed', access: 'gap', logging: 'unknown',
    backup: 'reviewed', restore: 'gap', offshore: 'unknown', breach: 'reviewed' } };
const get = id => document.getElementById(id);
let pack = null;
let now = Date.UTC(2026, 11, 9);
function render(message) {
    const projection = model.reviewPack(scope, pack, now);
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
get('duration').onchange = clearPreview;
get('prepare').onclick = () => {
    const selected = [...get('topics').querySelectorAll(':checked')].map(el => el.value);
    pack = selected.length ? model.createPack(scope, evidence, selected, Number(get('duration').value), now) : null;
    render('Select at least one topic to preview.');
};
get('revoke').onclick = () => {
    pack = model.revokePack(scope, pack, now);
    render('Revoked. The pack is unavailable.');
};
get('advance').onclick = () => {
    now = pack.expiresAt;
    render('Expired. The pack is unavailable.');
};
