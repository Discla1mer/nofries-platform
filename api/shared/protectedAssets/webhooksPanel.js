(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesWebhooksPanel = factory();
}(globalThis, function () {
    'use strict';
    // Settings > Webhooks (#1419). Organisation admins on the paid plan register up to three
    // HTTPS endpoints, send a test, rotate the signing secret or switch an endpoint off.
    // A signing secret is shown once and never kept here.
    // port.read(), port.create(label, url, events), port.test(id), port.rotate(id) and port.disable(id)
    // resolve to { status: 'saved', value } or { status: 'refused', message }; read() refusals hide the panel.
    const DATE = new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Auckland' });
    const when = value => { try { return DATE.format(new Date(value)); } catch { return ''; } };
    const EVENT_NAMES = Object.freeze({
        'assessment.updated': 'Check answers saved',
        'evidence.updated': 'Evidence added or changed',
        'actions.updated': 'Improvement actions changed',
        'registers.updated': 'Registers changed',
        'obligations.reviewed': 'Monthly obligation review recorded',
        'health.updated': 'Health proof pack or supplier request changed',
        'webhook.test': 'Test event'
    });
    const STATUS = Object.freeze({
        waiting: 'Waiting for the first successful delivery',
        live: 'Live',
        off: 'Switched off',
        stopped: 'Stopped after repeated failed deliveries'
    });
    const DELIVERY = Object.freeze({ pending: 'waiting to send', sending: 'sending', delivered: 'delivered', failed: 'failed', cancelled: 'cancelled' });
    const nameOf = type => EVENT_NAMES[type] || type;

    function mount(section, port) {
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
        const status = node('p', 'Loading your webhooks…', 'dashboard-muted');
        status.setAttribute('role', 'status');
        const secretBox = node('div', '', 'dashboard-share-created'); secretBox.hidden = true;
        const form = node('div'), list = node('ul', '', 'dashboard-share-links');
        const recentHeading = node('h3', 'Recent deliveries'), recent = node('ul', '', 'dashboard-share-links');
        recentHeading.hidden = true; recent.hidden = true;
        section.append(node('p', 'Tell your own systems when something changes here. We send a signed POST with the event type and a link back, never your answers or files. ' +
            'Endpoints must use HTTPS on a public address. Check each request with the signing secret, following the Standard Webhooks headers.', 'dashboard-muted'),
        form, secretBox, list, recentHeading, recent, status);
        let live = true, pending = false, eventTypes = [], maxLive = 3, endpoints = [];
        const alive = () => live && section.isConnected !== false;

        // The endpoint whose secret is on screen: switching off another endpoint leaves it.
        let secretOwner = null;
        function showSecret(text, intro, endpointId) {
            secretOwner = endpointId;
            secretBox.replaceChildren(node('p', intro + ' Copy it now. It will not be shown again.'), node('code', text));
            secretBox.hidden = false;
        }
        function hideSecret() { secretOwner = null; secretBox.hidden = true; secretBox.replaceChildren(); }

        async function run(label, call, done) {
            if (pending) return null;
            pending = true; status.textContent = label;
            const result = await call().catch(() => null);
            pending = false;
            if (!alive()) return null;
            if (!result || result.status !== 'saved') { status.textContent = result?.message || "That didn't work. Try again."; return null; }
            show(result.value);
            status.textContent = done;
            return result.value;
        }

        function endpointItem(endpoint) {
            const item = node('li');
            const facts = [endpoint.label + ' (' + endpoint.url + ').', (STATUS[endpoint.status] || endpoint.status) + '.'];
            facts.push('Sends: ' + endpoint.events.map(nameOf).join(', ') + '.');
            if (endpoint.lastAttemptAt) facts.push('Last attempt ' + when(endpoint.lastAttemptAt) + (endpoint.lastStatus ? ', answer ' + endpoint.lastStatus : ', no answer') + '.');
            if (endpoint.failures > 0 && endpoint.status !== 'off') facts.push(endpoint.failures + (endpoint.failures === 1 ? ' failed delivery' : ' failed deliveries') + ' in a row.');
            item.append(node('span', facts.join(' ')));
            if (endpoint.status === 'waiting' || endpoint.status === 'live') item.append(controls(endpoint));
            return item;
        }
        function controls(endpoint) {
            const actions = node('span');
            const test = button('Send test', () => run('Queuing a test event…', () => port.test(endpoint.endpointId),
                'Test event queued. It is usually sent within a minute.'), 'dashboard-text-button');
            test.setAttribute('aria-label', 'Send a test event to ' + endpoint.label);
            const rotate = button('Rotate secret', async () => {
                const value = await run('Rotating the secret…', () => port.rotate(endpoint.endpointId), 'Secret rotated. The old secret stops working now.');
                if (value && typeof value.secret === 'string') showSecret(value.secret, 'New signing secret for ' + endpoint.label + '.', endpoint.endpointId);
            }, 'dashboard-text-button');
            rotate.setAttribute('aria-label', 'Rotate the signing secret for ' + endpoint.label);
            const off = button('Switch off', () => { if (!pending) actions.replaceChildren(confirm, cancel); }, 'dashboard-text-button');
            off.setAttribute('aria-label', 'Switch off ' + endpoint.label);
            const cancel = button('Cancel', () => actions.replaceChildren(test, rotate, off), 'dashboard-text-button');
            const confirm = button('Confirm switch off', async () => {
                const value = await run('Switching off…', () => port.disable(endpoint.endpointId), 'Switched off. Waiting events for it are cancelled.');
                if (value) { if (secretOwner === endpoint.endpointId) hideSecret(); } else if (alive()) actions.replaceChildren(test, rotate, off);
            }, 'dashboard-text-button');
            confirm.setAttribute('aria-label', 'Confirm switch off of ' + endpoint.label);
            actions.append(test, rotate, off);
            return actions;
        }
        function showForm() {
            const open = endpoints.filter(endpoint => endpoint.status === 'waiting' || endpoint.status === 'live').length;
            if (open >= maxLive) {
                form.replaceChildren(node('p', 'You have ' + maxLive + ' endpoints switched on, the most allowed. Switch one off to add another.', 'dashboard-muted'));
                return;
            }
            const label = node('input'); label.type = 'text'; label.maxLength = 60; label.value = '';
            const labelWrap = node('label', 'Name', 'dashboard-field'); labelWrap.append(label);
            const url = node('input'); url.type = 'url'; url.maxLength = 500; url.placeholder = 'https://'; url.value = '';
            const urlWrap = node('label', 'HTTPS address', 'dashboard-field'); urlWrap.append(url);
            const choices = node('fieldset', '', 'dashboard-field');
            choices.append(node('legend', 'Send these events'));
            const boxes = eventTypes.map(type => {
                const box = node('input'); box.type = 'checkbox'; box.value = type; box.checked = true;
                const wrap = node('label'); wrap.append(box, node('span', ' ' + nameOf(type)));
                choices.append(wrap);
                return box;
            });
            form.replaceChildren(labelWrap, urlWrap, choices, button('Add endpoint', async () => {
                const name = label.value.trim(), address = url.value.trim();
                const events = boxes.filter(box => box.checked).map(box => box.value);
                if (!name) { status.textContent = 'Give the endpoint a name, such as the system that will receive it.'; return; }
                if (!/^https:\/\//i.test(address)) { status.textContent = 'Enter an address that starts with https://.'; return; }
                if (!events.length) { status.textContent = 'Choose at least one event.'; return; }
                const value = await run('Adding…', () => port.create(name, address, events),
                    'Endpoint added. We sent a test event; it goes live after the first successful delivery.');
                if (value && typeof value.secret === 'string') showSecret(value.secret, 'Signing secret for ' + name + '.', value.created);
            }));
        }
        function show(value) {
            eventTypes = Array.isArray(value.eventTypes) ? value.eventTypes : eventTypes;
            if (Number.isSafeInteger(value.maxLive) && value.maxLive > 0) maxLive = value.maxLive;
            endpoints = value.endpoints;
            list.replaceChildren(...endpoints.map(endpointItem));
            const labels = new Map(endpoints.map(endpoint => [endpoint.endpointId, endpoint.label]));
            recent.replaceChildren(...value.events.map(event => node('li', nameOf(event.type) + ' to ' + (labels.get(event.endpointId) || 'a removed endpoint') + ', ' +
                when(event.occurredAt) + ': ' + (DELIVERY[event.status] || event.status) +
                (event.attempts > 1 ? ' after ' + event.attempts + ' tries' : '') + '.')));
            recentHeading.hidden = recent.hidden = value.events.length === 0;
            showForm();
        }
        port.read().then(result => {
            if (!alive()) return;
            if (!result || result.status !== 'saved') { section.remove(); return; }
            show(result.value);
            status.textContent = result.value.endpoints.length ? '' : 'No endpoints yet.';
        }).catch(() => { if (alive()) section.remove(); });
        return { destroy() { live = false; } };
    }
    return Object.freeze({ mount });
}));
