(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesApiKeysPanel = factory();
}(globalThis, function () {
    'use strict';
    // Settings > API access (#1409). Organisation admins on the paid plan list, create and
    // revoke read-only keys for GET /api/v1/summary. A new key is shown once and never kept here.
    // port.read(), port.create(label, days) and port.revoke(keyId) resolve to
    // { status: 'saved', value } or { status: 'refused', message }; read() refusals hide the panel.
    const DATE = new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeZone: 'Pacific/Auckland' });
    const day = value => { try { return DATE.format(new Date(value)); } catch { return ''; } };

    function mount(section, port, { origin = '' } = {}) {
        const doc = section.ownerDocument;
        const node = (tag, text, cls) => {
            const el = doc.createElement(tag);
            if (text) el.textContent = text;
            if (cls) el.className = cls;
            return el;
        };
        function button(text, run, cls = 'dashboard-button') {
            const b = node('button', text, cls); b.type = 'button'; b.addEventListener('click', run); return b;
        }
        const status = node('p', 'Loading your API keys…', 'dashboard-muted');
        status.setAttribute('role', 'status');
        const created = node('div', '', 'dashboard-share-created'); created.hidden = true;
        const form = node('div'), list = node('ul', '', 'dashboard-share-links');
        section.append(node('p', 'Read your latest check summary from your own reporting tools. Keys are read-only and belong to this organisation. ' +
            'Send the key in an X-NoFries-Key header to ' + origin + '/api/v1/summary.', 'dashboard-muted'), form, created, list, status);
        // shownKeyId: the key whose token is on screen, so revoking another key leaves it visible.
        let live = true, pending = false, expiry = [30, 90, 365], shownKeyId = null;
        const alive = () => live && section.isConnected !== false;

        function showKeys(keys) {
            list.replaceChildren();
            for (const key of keys) {
                const state = key.status === 'live' ? 'Expires ' + day(key.expiresAt) : key.status === 'revoked' ? 'Revoked ' + day(key.revokedAt) : 'Expired ' + day(key.expiresAt);
                const used = key.lastUsedAt ? 'Last used ' + day(key.lastUsedAt) + '.' : 'Not used yet.';
                const item = node('li');
                item.append(node('span', key.label + '. Created ' + day(key.createdAt) + '. ' + state + '. ' + used));
                if (key.status === 'live') item.append(revokeControl(key));
                list.append(item);
            }
        }
        function revokeControl(key) {
            const actions = node('span');
            const start = button('Revoke', () => { if (!pending) actions.replaceChildren(confirm, cancel); }, 'dashboard-text-button');
            start.setAttribute('aria-label', 'Revoke the key ' + key.label);
            const cancel = button('Cancel', () => actions.replaceChildren(start), 'dashboard-text-button');
            const confirm = button('Confirm revoke', async () => {
                if (pending) return;
                pending = true; status.textContent = 'Revoking…';
                const result = await port.revoke(key.keyId).catch(() => null);
                pending = false;
                if (!alive()) return;
                if (!result || result.status !== 'saved') { actions.replaceChildren(start); status.textContent = result?.message || "The key wasn't revoked. Try again."; return; }
                if (key.keyId === shownKeyId) { created.hidden = true; created.replaceChildren(); shownKeyId = null; }
                showKeys(result.value.keys); status.textContent = 'Key revoked. It no longer works.';
            }, 'dashboard-text-button');
            confirm.setAttribute('aria-label', 'Confirm revoke of the key ' + key.label);
            actions.append(start);
            return actions;
        }
        function showForm() {
            const label = node('input'); label.type = 'text'; label.maxLength = 60; label.value = '';
            const labelWrap = node('label', 'Name', 'dashboard-field'); labelWrap.append(label);
            const days = node('select');
            for (const value of expiry) { const option = node('option', value === 365 ? '1 year' : value + ' days'); option.value = String(value); days.append(option); }
            days.value = String(expiry.includes(90) ? 90 : expiry[0]);
            const daysWrap = node('label', 'Expires after', 'dashboard-field'); daysWrap.append(days);
            form.replaceChildren(labelWrap, daysWrap, button('Create key', async () => {
                const name = label.value.trim();
                if (!name) { status.textContent = 'Give the key a name, such as the tool that will use it.'; return; }
                if (pending) return;
                pending = true; status.textContent = 'Creating…';
                const result = await port.create(name, Number(days.value)).catch(() => null);
                pending = false;
                if (!alive()) return;
                if (!result || result.status !== 'saved') { status.textContent = result?.message || "The key wasn't created. Try again."; return; }
                label.value = '';
                const token = node('code', result.value.token);
                created.replaceChildren(node('p', 'Copy this key now. It will not be shown again.'), token);
                created.hidden = false; shownKeyId = result.value.created;
                showKeys(result.value.keys); status.textContent = 'Key created.';
            }));
        }
        port.read().then(result => {
            if (!alive()) return;
            if (!result || result.status !== 'saved') { section.remove(); return; }
            if (Array.isArray(result.value.expiryDays) && result.value.expiryDays.length) expiry = result.value.expiryDays;
            showForm(); showKeys(result.value.keys);
            status.textContent = result.value.keys.length ? '' : 'No keys yet.';
        }).catch(() => { if (alive()) section.remove(); });
        return { destroy() { live = false; } };
    }
    return Object.freeze({ mount });
}));
