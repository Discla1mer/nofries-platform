(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./dashboardRegistry'));
    else root.NoFriesDashboard = factory(root.NoFriesDashboardRegistry);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (registry) {
    'use strict';

    // Escape closes an open disclosure menu and returns focus to its summary.
    function closeOnEscape(details) {
        details.addEventListener('keydown', function (event) {
            if (event.key !== 'Escape' || !details.open) return;
            details.open = false;
            const summary = details.querySelector('summary'); if (summary) summary.focus();
            if (typeof event.stopPropagation === 'function') event.stopPropagation();
        });
    }
    // #409: "Ask No Fries to contact me". The host's send(topic) owns the
    // request, its operation id and retries, and resolves to 'requested',
    // 'already_requested' or anything else for a failure. This control only
    // shows the consent wording and asks for confirmation before sending.
    const CONTACT_CONSENT = 'No Fries staff will see your organisation name, your sign-in email and a summary of your results, and will contact you by email.';
    const CONTACT_OUTCOMES = { requested: 'Request sent. We’ll be in touch by email.',
        already_requested: 'Someone in your organisation has already asked about this today. We’ll be in touch.' };
    let contactSequence = 0;
    // The everyday services offered at the top of Services (managed IT page,
    // "Just the help you need"). Keys must be dashboard service keys.
    const QUICK_REQUESTS = Object.freeze([
        Object.freeze({ key: 'endpoint_security', short: 'MDR', title: 'Managed detection and response (MDR)',
            copy: 'Endpoint security on your computers, with alerts reviewed and acted on by No Fries.' }),
        Object.freeze({ key: 'managed_endpoint', short: 'patching', title: 'Patching and updates',
            copy: 'Windows, macOS and common apps kept up to date, with a monthly record of what was patched.' }),
        Object.freeze({ key: 'work_file_backup', short: 'backups', title: 'Backups',
            copy: 'Backups of work files and Microsoft 365, with restores when you need them.' }),
        Object.freeze({ key: 'tier1_support', short: 'remote help', title: 'Remote break-fix',
            copy: 'Something stopped working? A No Fries technician connects remotely and fixes it.' })
    ]);
    function contactControl(doc, topic, send, subject, gapLabel) {
        const make = function (tag, className, text) {
            const node = doc.createElement(tag); node.className = className;
            if (text) node.textContent = text;
            if (tag === 'button') node.type = 'button';
            return node;
        };
        const id = 'dashboard-contact-' + (++contactSequence);
        const control = make('div', 'dashboard-contact');
        const ask = make('button', 'dashboard-button dashboard-button-secondary', gapLabel || 'Ask No Fries to contact me');
        if (subject) ask.setAttribute('aria-label', ask.textContent + ' about ' + subject);
        const confirm = make('div', 'dashboard-contact-confirm'); confirm.id = id; confirm.hidden = true;
        ask.setAttribute('aria-controls', id); ask.setAttribute('aria-expanded', 'false');
        const consent = make('p', '', CONTACT_CONSENT); consent.id = id + '-consent';
        const sendButton = make('button', 'dashboard-button', 'Send request');
        sendButton.setAttribute('aria-describedby', consent.id);
        const cancel = make('button', 'dashboard-button dashboard-button-secondary', 'Cancel');
        const actions = make('div', 'dashboard-contact-actions'); actions.append(sendButton, cancel);
        if (gapLabel && subject) confirm.append(make('strong', '', subject));
        confirm.append(consent, actions);
        const status = make('p', 'dashboard-contact-status'); status.id = id + '-status';
        status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.tabIndex = -1;
        let pending = false;
        function closeConfirm() { confirm.hidden = true; ask.setAttribute('aria-expanded', 'false'); }
        ask.addEventListener('click', function () {
            if (pending) return;
            status.textContent = ''; ask.hidden = true; confirm.hidden = false;
            ask.setAttribute('aria-expanded', 'true'); sendButton.focus();
        });
        cancel.addEventListener('click', function () {
            if (pending) return;
            closeConfirm(); ask.hidden = false; ask.focus();
        });
        sendButton.addEventListener('click', function () {
            if (pending) return;
            pending = true; sendButton.disabled = true; cancel.disabled = true;
            status.textContent = 'Sending your request…';
            Promise.resolve().then(function () { return send(topic); }).then(null, function () { return 'failed'; }).then(function (outcome) {
                pending = false; sendButton.disabled = false; cancel.disabled = false; closeConfirm();
                const message = Object.prototype.hasOwnProperty.call(CONTACT_OUTCOMES, outcome) ? CONTACT_OUTCOMES[outcome] : null;
                // A sent request keeps the button hidden; a failure offers it again.
                if (message) { status.textContent = message; status.focus(); }
                else { status.textContent = 'Your request could not be sent. Please try again later.'; ask.hidden = false; ask.focus(); }
            });
        });
        control.append(ask, confirm, status);
        return control;
    }
    // All inputs stay in this mount. No storage, automatic submission or legal
    // re-acceptance. A scoped host read must succeed before content is created.
    function detailsGate(doc, port, content, purpose) {
        const root = doc.createElement('div'); root.className = 'dashboard-details-gate';
        const status = doc.createElement('p'); status.setAttribute('role', 'status');
        root.append(status);
        const make = (tag, text) => { const node = doc.createElement(tag); if (text) node.textContent = text; return node; };
        const button = text => { const node = make('button', text); node.type = 'button'; node.className = 'dashboard-button'; return node; };
        let busy = false;
        const live = () => !port.isCurrent || port.isCurrent();
        // #655: content receives who saved the details ({ name, role }) when the read says.
        function ready(value) {
            if (!live()) return;
            const details = value && value.details && typeof value.details.name === 'string' && typeof value.details.role === 'string' ? value.details : undefined;
            root.replaceChildren(); root.append(content(details));
        }
        function form() {
            root.replaceChildren();
            root.append(make('h4', 'Your details'));
            const form = make('form'), controls = {};
            for (const [name, label, max, autocomplete] of [['name', 'Your name', 160, 'name'],
                ['role', 'Your role', 120, 'organization-title'], ['address', 'Business address', 500, 'street-address']]) {
                const field = make('label', label), input = make('input'); input.name = name; input.required = true;
                input.maxLength = max; input.autocomplete = autocomplete; input.className = 'ncsc-input';
                field.append(input); form.append(field); controls[name] = input;
            }
            const save = button('Save details and continue'); save.type = 'submit';
            const cancel = button('Cancel'); cancel.addEventListener('click', () => { if (!busy) check(); });
            form.append(save, cancel, status); root.append(form); controls.name.focus();
            form.addEventListener('submit', async event => {
                event.preventDefault(); if (busy || !live() || !form.reportValidity()) return;
                busy = true; save.disabled = true; cancel.disabled = true; status.textContent = 'Saving your details…';
                try {
                    const result = await port.save(Object.fromEntries(Object.entries(controls).map(([name, input]) => [name, input.value])));
                    if (result.status !== 'ready') throw new Error();
                    const confirmed = await port.read();
                    if (confirmed.status !== 'ready') throw new Error();
                    ready(confirmed);
                } catch (_) {
                    if (live()) status.textContent = 'Your details could not be confirmed. Retry with the same details, or cancel and check what was saved.';
                } finally { busy = false; save.disabled = false; cancel.disabled = false; }
            });
        }
        async function check() {
            root.replaceChildren(status); status.textContent = 'Checking your details…';
            try {
                const value = await port.read(); if (!live()) return;
                if (value.status === 'ready') return ready(value);
                if (value.status === 'result_required') { status.textContent = 'Complete your first assessment before continuing.'; return; }
                if (value.status !== 'details_required') throw new Error();
                status.textContent = purpose === 'questionnaire'
                    ? 'Add your name, role and business address before copying or printing questionnaire answers.'
                    : purpose === 'reports' ? 'Add your name, role and business address before sharing an assessment summary or exporting insurer answers.'
                    : 'Add your name, role and business address before sharing a board or insurer summary or requesting a service.';
                const open = button('Add your details');
                if (purpose === 'reports') open.setAttribute('aria-label', 'Add your details to share reports');
                open.addEventListener('click', async () => {
                    if (busy) return; busy = true;
                    try { const current = await port.read(); if (live()) current.status === 'ready' ? ready(current) : current.status === 'details_required' ? form() : check(); }
                    catch (_) { check(); } finally { busy = false; }
                }); root.append(open);
            } catch (_) {
                if (!live()) return;
                status.textContent = 'Your details could not be checked.';
                const retry = button('Retry'); retry.addEventListener('click', check); root.append(retry);
            }
        }
        check(); return root;
    }
    // Each mounted report owns its form. A repaint may move an open form, but
    // every protected block still needs a fresh read against the host selection.
    function reportDetails(doc, port) {
        let owner, form, slots = [];
        function clearIfStale() {
            if (owner && !owner.isCurrent()) { owner = null; form = null; slots = []; }
        }
        function begin(current) {
            const keepForm = owner && owner.isCurrent() && form.querySelector('form');
            slots = [];
            if (!keepForm) {
                const active = () => owner === thisOwner && current() && port.isCurrent();
                const thisOwner = { isCurrent: active, save: values => {
                    if (!active()) throw new Error('stale_view');
                    return port.save(values);
                }, read: async () => {
                    // All slots register synchronously during the paint.
                    await Promise.resolve();
                    let checked, results;
                    do {
                        if (!active()) throw new Error('stale_view');
                        checked = slots;
                        results = await Promise.all(checked.map(() => port.read()));
                    } while (active() && slots !== checked);
                    if (!active() || !results.length) throw new Error('stale_view');
                    return results.find(value => value.status !== 'ready') || results[0];
                } };
                owner = thisOwner;
                form = detailsGate(doc, owner, function (details) {
                    for (const slot of slots) slot.root.replaceChildren(slot.content(details));
                    return doc.createElement('span');
                }, 'reports');
            }
        }
        function gate(content) {
            const root = doc.createElement('div');
            slots.push({ root, content });
            if (slots.length === 1) root.append(form);
            return root;
        }
        return { begin, gate, clearIfStale, get prompt() { return form; } };
    }
    const mounted = new WeakMap();
    const START_NEW_ASSESSMENT = Object.freeze({ startNew: true });
    let mountSequence = 0;
    const moduleStates = ['ready', 'planned', 'disabled'];
    const serviceStates = { not_included: 'Available to scope', disabled: 'Included · unavailable', setup_required: 'Waiting for setup' };
    // Customer-facing plan names. The projection keeps its stored codes.
    const planNames = { Score: 'Free plan', Govern: 'Governance plan' };
    const metricLabels = { implementation: 'Implementation attainment', evidence: 'Evidence confidence', risk: 'Risk priority', trend: 'Trend' };

    // The shell performs no authorisation, storage or scoring. An explicitly
    // composed ready Cyber child owns its client operations and leave lifecycle.
    // Mount only the current server-authorised display projection, never a grant.
    function mount(root, input, options) {
        options = options || {};
        if (!root || !root.ownerDocument) throw new Error('dashboard_root_required');
        if (mounted.has(root)) mounted.get(root).destroy();
        root.replaceChildren();
        const doc = root.ownerDocument;
        const win = options.window || doc.defaultView;
        let model;
        try { model = validate(input); } catch (error) { return showState(root, 'denied'); }
        const permitted = model.modules.map(function (item) { return item.key; });
        const settingsRoute = { key: 'settings', route: 'settings', label: 'Settings' };
        function resolveRoute(route) {
            if (options.settingsAccount && (route === 'settings' || route === '#settings')) return settingsRoute;
            return registry.resolveRoute(route, permitted);
        }
        const available = registry.pages.filter(function (item) { return permitted.includes(item.key); });
        const businessKeys = ['overview', 'improvement_plan', 'evidence', 'board_reports', 'supplier_review', 'own_requirements', 'nz_privacy_register'];
        const checkKeys = ['cyber_security', 'essential_eight_ml1', 'nz_privacy', 'au_privacy', 'ai_governance', 'it_optimisation'];
        const showFrameworkComparison = Array.isArray(options.paidFrameworks) && options.paidFrameworks.length === 0;
        // #1453: a free workspace that staff granted the paid checks is no longer on the free plan.
        const planName = () => model.subscription === 'Score' && Array.isArray(options.paidFrameworks) && options.paidFrameworks.length
            ? 'Paid checks plan' : planNames[model.subscription];
        const pictureAvailable = typeof options.mountPicture === 'function' && model.modules.some(function (item) {
            return item.key === 'cyber_security' && item.state === 'ready';
        });
        // The host passes send only when the session negotiated contact requests.
        // An advisor-only projection has no contact.request permission.
        const contactSend = typeof options.contactRequest === 'function' && model.audience !== 'Scoped advisor' ? options.contactRequest : null;
        const gated = content => options.representativeDetails
            ? detailsGate(doc, options.representativeDetails, content) : content();
        // The host offers portfolio navigation only for a witnessed consultant workspace.
        const clientName = typeof options.onOpenOrganisations === 'function' ? model.context.displayName : null;
        // #922: the organisation name shown now. Settings can correct it without a reload.
        let organisationName = model.context.displayName;
        const organisationNameNodes = [];
        const nameNode = () => { const node = element('strong', '', organisationName); organisationNameNodes.push(node); return node; };
        const first = available.find(function (item) { return item.key === 'overview'; }) || available[0];
        let current = first;
        let disposed = false;
        let main;
        let status;
        let groups;
        let pagesSheet;
        let rail;
        let child = null;
        let navigation = null;
        const generation = Object.freeze({ mount: ++mountSequence });
        const previousTitle = doc ? doc.title : '';
        const previousHistory = win && win.history && win.history.state && win.history.state.nofriesDashboard;
        const historySession = previousHistory && previousHistory.organisationId === model.context.organisationId &&
            typeof previousHistory.session === 'string' && /^nofries-dashboard-[0-9]+$/.test(previousHistory.session)
            ? previousHistory.session : 'nofries-dashboard-' + generation.mount;
        const historyEntries = new Map();
        let managedHistory = (typeof options.mountCyber === 'function' || typeof options.mountPicture === 'function' ||
            typeof options.mountImprovement === 'function') && win && win.history &&
            typeof win.history.replaceState === 'function' && typeof win.history.go === 'function';
        let entrySequence = 0;
        let committedEntry = null;
        let observedEntry = null;
        let travelling = null;
        let eventQueued = false;
        let queuedEvent = null;
        let unmanagedBoundaryHash = null;
        let planBaselineToken = 0;
        let overviewHosts = [];
        let informationAt = model.generatedAt;
        let informationStamp = null;
        // A history pointer is a read hint, never authority or saved answers.
        const restored = win && win.history && win.history.state && win.history.state.nofriesCyber;
        let cyberLocation = restored && restored.organisationId === model.context.organisationId &&
            validCyberLocation(restored.location) ? restored.location : null;
        function validCyberLocation(value) {
            return value && typeof value.assessmentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(value.assessmentId) &&
                Number.isInteger(value.questionIndex) && value.questionIndex >= 0 && value.questionIndex < 14;
        }

        function element(tag, className, text) {
            const node = doc.createElement(tag);
            if (className) node.className = className;
            if (text != null) node.textContent = String(text);
            return node;
        }
        // The No Fries sign (same drawing as favicon.svg), built as inline SVG so it shows under every
        // dashboard and demo CSP, including img-src 'none' (6 Dec 2026, replaces the "NF" square).
        const BRAND_SIGN = [
            ['circle', { cx: 32, cy: 32, r: 31, fill: '#f1e3bd' }],
            ['path', { d: 'M21.5 26L22.5 15H25.5L25.5 26ZM25.5 26L27.5 11H30.5L29.5 26ZM30 26L32 9H35L34 26ZM34 26L37 11.5H40L38 26ZM38 26L41.5 15H44.5L41.5 27Z', fill: '#f2c23a', stroke: '#13565b', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }],
            ['path', { d: 'M18.5 24.5C27 28.5 37 28.5 45.5 24.5L42.5 50C42 53 22 53 21.5 50Z', fill: '#e3413d', stroke: '#13565b', 'stroke-width': 1.8, 'stroke-linejoin': 'round' }],
            ['circle', { cx: 32, cy: 32, r: 26.5, fill: 'none', stroke: '#dc5257', 'stroke-width': 6.5 }],
            ['path', { d: 'M13.3 13.3L50.7 50.7', stroke: '#dc5257', 'stroke-width': 6.5 }]
        ];
        function brandSign() {
            const holder = element('span', 'dashboard-brand-mark');
            if (typeof doc.createElementNS !== 'function') { holder.textContent = 'NF'; return holder; }
            const ns = 'http://www.w3.org/2000/svg', svg = doc.createElementNS(ns, 'svg');
            svg.setAttribute('viewBox', '0 0 64 64'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
            BRAND_SIGN.forEach(function (shape) {
                const node = doc.createElementNS(ns, shape[0]);
                Object.keys(shape[1]).forEach(function (key) { node.setAttribute(key, String(shape[1][key])); });
                svg.append(node);
            });
            holder.append(svg);
            return holder;
        }
        function button(label, action, className) {
            const node = element('button', className || 'dashboard-button', label);
            node.type = 'button'; node.addEventListener('click', action); return node;
        }
        function badge(label) { return element('span', 'dashboard-badge', label); }
        function stateFor(key) { return model.modules.find(function (item) { return item.key === key; }).state; }
        function routeLink(item, className, availability, open) {
            const link = element('a', className || 'dashboard-module-link');
            link.href = '#' + item.route;
            link.dataset.module = item.key;
            const icon = element('span', 'dashboard-icon', item.icon); icon.setAttribute('aria-hidden', 'true');
            const label = element('span', 'dashboard-route-label', item.label);
            if (availability) label.append(element('span', 'dashboard-menu-state dashboard-muted', availability));
            link.append(icon, label);
            if (item.key === current.key) link.setAttribute('aria-current', 'page');
            link.addEventListener('click', function (event) { event.preventDefault(); if (open) open(); else navigate(item.route, true); });
            return link;
        }
        const menuSymbols = {
            overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
            cyber_security: 'M12 2l8 3v6c0 5-4 8-8 11-4-3-8-6-8-11V5z M8 12l3 3 5-6',
            ai_governance: 'M6 6h12v12H6z M9 2v4m6-4v4m-6 12v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4 M10 10h4v4h-4z',
            it_optimisation: 'M2 4h20v13H2z M12 17v4m-5 0h10 M6 12l3-3 3 2 5-5',
            improvement_plan: 'M3 6l1.5 1.5L7 4m3 2h11 M3 13l1.5 1.5L7 11m3 2h11 M3 20l1.5 1.5L7 18m3 2h11',
            evidence: 'M2 7V4h7l3 3h10v13H2z M2 9h20',
            board_reports: 'M4 2h11l5 5v15H4z M14 2v6h6 M8 17v-3m4 3v-6m4 6v-4',
            services: 'M2 7h20v14H2z M8 7V3h8v4 M2 11l10 3 10-3',
            essential_eight_ml1: 'M8 2h8l6 6v8l-6 6H8l-6-6V8z M7 12l3.5 3.5L17 8',
            nz_privacy: 'M5 2h10l4 4v16H5z M9 13h6v6H9z M10 13v-2a2 2 0 0 1 4 0v2',
            au_privacy: 'M5 2h10l4 4v16H5z M9 13h6v6H9z M10 13v-2a2 2 0 0 1 4 0v2'
        };
        // Design review 9 Dec (#1460): each hub card says what the check covers and how long it takes.
        // Question counts are the checks' own; times are rough at about a minute a question.
        const CHECK_GUIDES = {
            cyber_security: ['The NCSC’s baseline practices for New Zealand organisations.', '16 questions · about 15 min'],
            essential_eight_ml1: ['Australia’s Essential Eight at Maturity Level 1 (ML1).', '36 questions · about 25 min'],
            nz_privacy: ['How you meet the information privacy principles in the Privacy Act 2020.', '17 questions · about 10 min'],
            au_privacy: ['The Australian Privacy Principles and data breach readiness.', '15 questions · about 10 min'],
            ai_governance: ['How your team uses AI tools and the rules around them.', '13 questions · about 10 min'],
            it_optimisation: ['Your devices and software licences, and what is due for renewal.', 'About 15 min']
        };
        // Art set (#1488): hub cards carry drawn pictures from the generated art set (ink over a mustard wash).
        const HUB_ART = {
            cyber_security: 'shield', essential_eight_ml1: 'padlock', nz_privacy: 'doc-search',
            au_privacy: 'certificate', ai_governance: 'pen-sparkle', it_optimisation: 'monitor-spanner'
        };
        function checkSymbol(key) {
            if (!HUB_ART[key]) return null;
            const image = doc.createElement('img');
            image.setAttribute('src', '/images/dashboard/icons/' + HUB_ART[key] + '.svg');
            image.setAttribute('alt', ''); image.setAttribute('width', '48'); image.setAttribute('height', '48');
            image.setAttribute('class', 'check-hub-icon');
            return image;
        }
        // Small progress ring; decorative, the status line carries the figure.
        function progressRing(percent) {
            if (typeof doc.createElementNS !== 'function') return null;
            const ns = 'http://www.w3.org/2000/svg', svg = doc.createElementNS(ns, 'svg');
            svg.setAttribute('viewBox', '0 0 40 40'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
            svg.setAttribute('class', 'check-hub-ring');
            const value = Math.max(0, Math.min(100, Math.round(percent || 0)));
            // Art set (#1488): the filled part is drawn in wax crayon; the flat mustard stays under it if the picture fails.
            const defs = doc.createElementNS(ns, 'defs'), pattern = doc.createElementNS(ns, 'pattern'), base = doc.createElementNS(ns, 'rect'), crayon = doc.createElementNS(ns, 'image');
            for (const [k, v] of Object.entries({ id: 'nf-ring-crayon', patternUnits: 'userSpaceOnUse', width: 40, height: 40 })) pattern.setAttribute(k, String(v));
            for (const [k, v] of Object.entries({ width: 40, height: 40, fill: '#d29f36' })) base.setAttribute(k, String(v));
            for (const [k, v] of Object.entries({ href: '/images/dashboard/art/crayon-fill.webp', width: 40, height: 40, preserveAspectRatio: 'xMidYMid slice' })) crayon.setAttribute(k, String(v));
            pattern.append(base, crayon); defs.append(pattern); svg.append(defs);
            for (const [stroke, dash, width] of [['#cbb994', null, 7.5], ['#f1e7d0', null, 6], ['url(#nf-ring-crayon)', value, 6]]) {
                if (dash === 0) continue;
                const ring = doc.createElementNS(ns, 'circle');
                for (const [k, v] of Object.entries({ cx: 20, cy: 20, r: 15, fill: 'none', stroke, 'stroke-width': width, pathLength: 100, transform: 'rotate(-90 20 20)' })) ring.setAttribute(k, String(v));
                if (dash !== null) ring.setAttribute('stroke-dasharray', dash + ' 100');
                svg.append(ring);
            }
            if (value) {
                const text = doc.createElementNS(ns, 'text');
                for (const [k, v] of Object.entries({ x: 20, y: 24, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: '#261f17' })) text.setAttribute(k, String(v));
                text.textContent = value + '%'; svg.append(text);
            }
            return svg;
        }
        function headlinePercent(headline) {
            const share = /^(\d+(?:\.\d+)?)% in place/.exec(headline || ''), count = /^(\d+) of (\d+)\b/.exec(headline || '');
            if (share) return Number(share[1]);
            if (count && Number(count[2]) > 0) return Number(count[1]) / Number(count[2]) * 100;
            return null;
        }
        function menuLink(item, mobile, availability, open) {
            const link = routeLink(item, mobile ? 'dashboard-module-link dashboard-task' : null, availability, open);
            if (mobile || !menuSymbols[item.key] || typeof doc.createElementNS !== 'function') return link;
            const ns = 'http://www.w3.org/2000/svg';
            const svg = doc.createElementNS(ns, 'svg'), path = doc.createElementNS(ns, 'path');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('focusable', 'false');
            path.setAttribute('d', menuSymbols[item.key]);
            svg.append(path);
            link.querySelector('.dashboard-icon').replaceChildren(svg);
            return link;
        }
        function appendMenu(nav, mobile, idSuffix = mobile ? '-tabs' : '-rail') {
            function appendGroup(keys, heading, className) {
                const pages = keys.map(key => available.find(item => item.key === key)).filter(Boolean);
                if (!pages.length) return;
                const group = element('div', className);
                const label = element('p', 'dashboard-eyebrow', heading);
                label.id = className + idSuffix;
                group.setAttribute('role', 'group');
                group.setAttribute('aria-labelledby', label.id);
                group.append(label);
                pages.forEach(item => group.append(menuLink(item, mobile, menuState(item))));
                nav.append(group);
            }
            // Put both entry points in view on a phone, using the native tab order.
            if (mobile) {
                for (const key of ['overview', 'cyber_security']) {
                    const item = available.find(page => page.key === key);
                    if (item) nav.append(menuLink(item, true, menuState(item)));
                }
            }
            appendGroup(mobile ? businessKeys.slice(1) : businessKeys, 'Your business', 'dashboard-menu-primary');
            appendGroup(mobile ? checkKeys.slice(1) : checkKeys, 'Checks', 'dashboard-menu-other');
            appendPaidChecks(nav, mobile, idSuffix);
            const services = available.find(item => item.key === 'services');
            if (services) nav.append(menuLink(services, mobile, menuState(services)));
        }
        // #1566: checks that came with a paid plan sit in the menu beside the free ones.
        const PAID_MENU_LABELS = { 'nf-nist-csf-2-0-core': 'NIST CSF 2.0', 'nf-iso-27001-2022-readiness': 'ISO 27001 readiness',
            'nf-health-level-2-readiness': 'Health Level 2' };
        function includedPaidChecks() {
            if (!Array.isArray(options.paidFrameworks) || typeof options.paidHost !== 'function' ||
                !available.some(item => item.key === 'cyber_security')) return [];
            return registry.paidFrameworks.filter(ref => options.paidFrameworks.some(row => registry.sameFramework(ref, row)));
        }
        function openPaidCheck(ref) {
            // Already in the checks area: leave the open check through its own guard, then open this one.
            if (current.key === 'cyber_security' && child && !navigation) {
                return child.requestLeave(function () {
                    if (active() && current.key === 'cyber_security') { render({ ref }); updateNavigation(); }
                });
            }
            return navigate('cyber-security', true, undefined, { ref });
        }
        function appendPaidChecks(nav, mobile, idSuffix) {
            const refs = includedPaidChecks();
            if (!refs.length) return;
            let group = Array.from(nav.children).find(node => node.classList && node.classList.contains('dashboard-menu-other'));
            if (!group) {
                group = element('div', 'dashboard-menu-other');
                const label = element('p', 'dashboard-eyebrow', 'Checks');
                label.id = 'dashboard-menu-other' + idSuffix;
                group.setAttribute('role', 'group');
                group.setAttribute('aria-labelledby', label.id);
                group.append(label);
                nav.append(group);
            }
            for (const ref of refs) {
                const item = { key: 'cyber_security', route: 'cyber-security', label: PAID_MENU_LABELS[ref.profileId] || ref.label, icon: '' };
                const link = menuLink(item, mobile, 'Paid plan', () => openPaidCheck(ref));
                // Not marked as the current page: it opens inside the cyber check area.
                delete link.dataset.module;
                link.removeAttribute('aria-current');
                link.classList.add('dashboard-paid-menu-link');
                group.append(link);
            }
        }
        function mobilePagesBar() {
            const bar = element('div', 'dashboard-pages-bar');
            const open = button('All pages', openSheet, 'dashboard-all-pages');
            open.setAttribute('aria-haspopup', 'dialog');
            pagesSheet = element('dialog', 'dashboard-pages-sheet');
            pagesSheet.setAttribute('aria-labelledby', 'dashboard-pages-title');
            const heading = element('h2', '', 'All pages');
            heading.id = 'dashboard-pages-title';
            const close = button('Close', () => pagesSheet.close(), 'dashboard-text-button');
            const header = element('div', 'dashboard-pages-sheet-heading');
            header.append(heading, close);
            const links = element('nav');
            links.setAttribute('aria-label', 'All pages');
            pagesSheet.append(header, links);
            // Close before the ordinary route handler runs, including its unsaved-change prompt.
            links.addEventListener('click', event => {
                if (event.target.closest('a')) pagesSheet.close();
            }, true);
            const phone = win?.matchMedia?.('(max-width: 48rem)');
            const closeOnDesktop = () => { if (!phone.matches && pagesSheet.open) pagesSheet.close(); };
            pagesSheet.addEventListener('close', () => {
                if (pagesSheet.open) return;
                phone?.removeEventListener('change', closeOnDesktop);
                pagesSheet.remove();
            });
            function openSheet() {
                links.replaceChildren();
                appendMenu(links, false, '-sheet');
                bar.append(pagesSheet);
                pagesSheet.showModal();
                phone?.addEventListener('change', closeOnDesktop);
            }
            bar.append(groups, open);
            return bar;
        }
        function menuState(item) {
            const unmounted = item.key === 'improvement_plan' && typeof options.mountImprovement !== 'function' ||
                item.key === 'evidence' && typeof options.mountEvidence !== 'function' ||
                item.key === 'board_reports' && typeof options.mountBoardReports !== 'function' ||
                item.key === 'supplier_review' && typeof options.mountSupplierReview !== 'function' ||
                item.key === 'own_requirements' && typeof options.mountOwnRequirements !== 'function' ||
                item.key === 'nz_privacy_register' && typeof options.mountPrivacyRegisters !== 'function' ||
                item.key === 'ai_governance' && typeof options.mountAiGovernance !== 'function' ||
                item.key === 'it_optimisation' && typeof options.mountItOptimisation !== 'function' ||
                registry.readinessChecks.includes(item) && typeof options.readinessMounts?.[item.key] !== 'function';
            const state = stateFor(item.key);
            if (state === 'disabled') return 'Unavailable';
            if (state === 'ready' && !unmounted) return null;
            if (item.key === 'improvement_plan' && options.demoGuide === true) return 'With an account';
            return 'Coming next';
        }
        function panel(title, copy) {
            const section = element('section', 'dashboard-panel');
            section.append(element('h2', '', title));
            if (copy) section.append(element('p', 'dashboard-muted', copy));
            return section;
        }
        function initialise() {
            root.classList.add('nofries-dashboard');
            // The host page already provides the first skip link. Adding another
            // with the same name creates a duplicate tab stop.
            let skip = null;
            if (!options.omitSkipLink) {
                skip = element('a', 'dashboard-skip', 'Skip to dashboard content'); skip.href = '#dashboard-content';
                skip.addEventListener('click', function (event) { event.preventDefault(); main.focus(); });
            }
            const layout = element('div', 'dashboard-layout');
            rail = element('aside', 'dashboard-rail');
            const brand = element('div', 'dashboard-brand');
            brand.append(brandSign(), element('strong', '', 'No Fries'));
            const context = element('div', 'dashboard-context');
            context.append(element('span', 'dashboard-eyebrow', 'Organisation'), nameNode());
            if (model.currentUser.jobTitle !== null) context.append(element('span', 'dashboard-muted', model.currentUser.jobTitle));
            const nav = element('nav'); nav.setAttribute('aria-label', 'Workspace');
            appendMenu(nav, false);
            const subscription = element('div', 'dashboard-subscription');
            // #1092: point people to No Fries for Managed IT.
            // Usability pass (Joel, 10 Dec 2026): one short link, not a sentence.
            // #1582: with in-dashboard requests it opens the Managed IT offer on Services, so the request
            // carries the signed-in organisation and details; otherwise the public Managed IT form.
            const servicesPage = contactSend && available.find(item => item.key === 'services');
            const managed = element('a', '', 'Want it done for you?');
            managed.href = servicesPage ? '#' + servicesPage.route : '/contact.html?service=managed_it';
            if (servicesPage) managed.addEventListener('click', function (event) {
                event.preventDefault();
                navigate(servicesPage.route, true).then(function (moved) {
                    const offer = moved && active() && current.key === 'services' && main.querySelector('.dashboard-offer-panel');
                    if (!offer) return;
                    offer.tabIndex = -1; offer.focus();
                    if (typeof offer.scrollIntoView === 'function') offer.scrollIntoView({ block: 'start' });
                });
            });
            const managedNote = element('p', '');
            // Help page (10 Dec 2026): how every dashboard page works, with pictures.
            const help = element('a', '', 'Help'); help.href = '/help.html';
            const helpNote = element('p', '');
            helpNote.append(help);
            managedNote.append(managed);
            subscription.append(element('span', 'dashboard-eyebrow', 'Your plan'), element('strong', '', planName()), managedNote, helpNote);
            nav.id = 'dashboard-workspace-nav';
            const toggle = button('', function () {
                const compact = toggle.getAttribute('aria-expanded') === 'true';
                layout.dataset.compactMenu = String(compact);
                toggle.setAttribute('aria-expanded', String(!compact));
                toggle.setAttribute('aria-label', compact ? 'Expand workspace menu' : 'Collapse workspace menu');
            }, 'dashboard-rail-toggle');
            toggle.setAttribute('aria-expanded', 'true');
            toggle.setAttribute('aria-controls', nav.id);
            toggle.setAttribute('aria-label', 'Collapse workspace menu');
            const arrow = element('span', 'dashboard-rail-arrow', '‹');
            arrow.setAttribute('aria-hidden', 'true');
            toggle.append(arrow, element('span', 'dashboard-toggle-label', 'Collapse menu'));
            rail.append(brand, context, toggle, nav, subscription);
            const workspace = element('div', 'dashboard-workspace');
            const top = element('header', 'dashboard-topbar');
            top.append(nameNode());
            if (model.currentUser.jobTitle !== null) top.append(element('span', 'dashboard-muted', model.currentUser.jobTitle));
            status = element('p', 'dashboard-route-status'); status.setAttribute('role', 'status'); status.hidden = true;
            main = element('main', 'dashboard-main'); main.id = 'dashboard-content'; main.tabIndex = -1;
            groups = element('nav', 'dashboard-mobile-nav'); groups.setAttribute('aria-label', 'Dashboard tasks');
            appendMenu(groups, true);
            workspace.append(top, status, mobilePagesBar(), main); layout.append(rail, workspace);
            if (skip) root.append(skip);
            root.append(layout);
            navigate(options.initialRoute == null ? (win && win.location.hash || '') : options.initialRoute, false);
        }
        function updateNavigation() {
            if (pagesSheet?.open) pagesSheet.close();
            [rail, groups].forEach(function (nav) {
                nav.querySelectorAll('[data-module]').forEach(function (link) {
                    if (link.dataset.module === current.key) link.setAttribute('aria-current', 'page');
                    else link.removeAttribute('aria-current');
                });
            });
            revealCurrentTab();
        }
        // Phones show the pages as one sideways row; keep the open page's tab in view.
        // The first navigation runs before the loader un-hides the dashboard, so a hidden row
        // measures zero; retry for a short while until it has a width.
        function revealCurrentTab(attempt = 0) {
            const tab = groups && groups.querySelector('[aria-current="page"]');
            if (!tab || typeof groups.getBoundingClientRect !== 'function') return;
            if (groups.clientWidth === 0) {
                if (attempt < 30 && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { if (active()) revealCurrentTab(attempt + 1); });
                return;
            }
            if (!(groups.scrollWidth > groups.clientWidth)) return;
            const row = groups.getBoundingClientRect(), box = tab.getBoundingClientRect();
            if (box.left < row.left || box.right > row.right - 32) groups.scrollLeft += box.left - row.left - 16;
        }
        function active() { return !disposed; }
        function stateWith(entry) {
            const prior = win.history.state;
            const next = prior && typeof prior === 'object' && !Array.isArray(prior) ? Object.assign({}, prior) : {};
            next.nofriesDashboard = { session: historySession, entry: entry.id, organisationId: model.context.organisationId,
                route: entry.route, position: entry.position };
            next.nofriesCyber = entry.location ? { organisationId: model.context.organisationId, location: entry.location } : null;
            return next;
        }
        function makeEntry(route, position, hash) {
            const entry = { id: String(++entrySequence), route: route, position: position, hash: hash };
            historyEntries.set(entry.id, entry); return entry;
        }
        function readEntry() {
            const token = win.history.state && win.history.state.nofriesDashboard;
            if (!token || token.session !== historySession || token.organisationId !== model.context.organisationId ||
                typeof token.entry !== 'string' || !/^[1-9][0-9]{0,8}$/.test(token.entry)) return null;
            let entry = historyEntries.get(token.entry);
            if (!entry && Number.isInteger(token.position) && token.position >= 0 && token.position <= 1000000 &&
                resolveRoute(token.route) && win.location.hash === '#' + token.route) {
                const pointer = win.history.state.nofriesCyber;
                entry = { id: token.entry, route: token.route, position: token.position, hash: win.location.hash,
                    location: token.route === 'cyber-security' && pointer && pointer.organisationId === model.context.organisationId &&
                        validCyberLocation(pointer.location) ? pointer.location : null };
                historyEntries.set(entry.id, entry); entrySequence = Math.max(entrySequence, Number(entry.id));
            }
            return entry && entry.hash === win.location.hash ? entry : null;
        }
        function tagInitial() {
            if (!managedHistory) return;
            committedEntry = readEntry() || makeEntry(current.route, 0, win.location.hash);
            if (current.key === 'cyber_security') committedEntry.location = cyberLocation;
            observedEntry = committedEntry;
            win.history.replaceState(stateWith(committedEntry), '', win.location.hash || '#' + current.route);
            committedEntry.hash = win.location.hash;
        }
        function pushEntry(route) {
            const hash = '#' + route;
            if (!managedHistory) { if (win && win.history) win.history.pushState(null, '', hash); return; }
            const position = (observedEntry || committedEntry).position + 1;
            const entry = makeEntry(route, position, hash);
            win.history.pushState(stateWith(entry), '', hash);
            observedEntry = entry; committedEntry = entry;
        }
        function travelTo(entry) {
            if (!active() || !managedHistory || !entry || !observedEntry) return Promise.resolve(false);
            if (observedEntry.id === entry.id) return Promise.resolve(true);
            if (observedEntry.position === entry.position) return Promise.resolve(false);
            if (travelling) return travelling.promise.then(function (arrived) { return arrived && active() ? travelTo(entry) : false; });
            let resolve;
            const promise = new Promise(function (done) { resolve = done; });
            travelling = { entry: entry, resolve: resolve, promise: promise, issuedFrom: observedEntry.id };
            win.history.go(entry.position - observedEntry.position);
            return promise;
        }
        function commitNavigation(route, changeLocation, focus, initialAssessmentId, sourceAssessment, historyTarget) {
            if (!active()) return;
            const requested = resolveRoute(route);
            const target = requested || first;
            if (child && current.key === target.key && !historyTarget) {
                if (focus) main.querySelector('h1').focus();
                return;
            }
            const repeatedRoute = current.key === target.key && win && win.location.hash === '#' + target.route;
            current = target;
            if (doc && current && current.label) doc.title = clientName
                ? clientName + ' · ' + current.label + ' · No Fries' : current.label + ' · No Fries Dashboard';
            status.hidden = !!requested || !route;
            // #685: Evidence exists but is not switched on for this account, so say that
            // instead of the generic not-found line. Other routes keep the generic line.
            status.textContent = requested || !route ? ''
                : route === 'evidence' || route === '#evidence' ? 'Evidence storage isn\'t available on this account yet, so we\'ve taken you to ' + target.label + '.'
                : 'We couldn\'t find that page, so we\'ve taken you to ' + target.label + '.';
            if (changeLocation && !repeatedRoute) pushEntry(current.route);
            if (historyTarget) cyberLocation = historyTarget.location || null;
            else if (committedEntry || current.key !== 'cyber_security') cyberLocation = null;
            render(initialAssessmentId, sourceAssessment); updateNavigation();
            if (focus) main.querySelector('h1').focus();
        }
        function navigate(route, changeLocation, historyTarget, initialAssessmentId, sourceAssessment) {
            if (!active()) return Promise.resolve(false);
            const requested = resolveRoute(route) || first;
            if (navigation) return navigation.promise;
            if (!child && !historyTarget || child && current.key === requested.key && !historyTarget) {
                commitNavigation(route, changeLocation, changeLocation, initialAssessmentId, sourceAssessment); return Promise.resolve(true);
            }
            let resolve;
            const promise = new Promise(function (done) { resolve = done; });
            const transition = { route: route, target: historyTarget, assessmentId: initialAssessmentId, sourceAssessment: sourceAssessment,
                accepted: false, work: null, promise: promise, resolve: resolve };
            navigation = transition;
            async function accept() {
                if (!active() || navigation !== transition) return false;
                transition.accepted = true;
                if (transition.target) {
                    if (!await travelTo(transition.target) || !active() || navigation !== transition) return false;
                    committedEntry = transition.target;
                }
                commitNavigation(transition.route, !transition.target && changeLocation, true, transition.assessmentId, transition.sourceAssessment, transition.target);
                return true;
            }
            async function decide() {
                // Return the browser cursor to the committed owned entry before
                // opening a leave dialog. Cancellation never overwrites history.
                if (historyTarget && !await travelTo(committedEntry)) return false;
                if (!active() || navigation !== transition) return false;
                if (child) {
                    await child.requestLeave(function () { transition.work = accept(); });
                    if (!transition.accepted) return false;
                    return transition.work ? await transition.work : false;
                }
                return accept();
            }
            decide().then(function (accepted) {
                if (navigation === transition) navigation = null;
                resolve(!!accepted && active());
            }, function () {
                if (navigation === transition) navigation = null;
                resolve(false);
            });
            return promise;
        }
        function render(initialAssessmentId, sourceAssessment) {
            clearOverviewHosts();
            planBaselineToken += 1;
            if (child) { child.destroy(); child = null; }
            main.replaceChildren();
            const head = element('header', 'dashboard-page-heading');
            if (current.key === 'overview') head.classList.add('dashboard-overview-heading');
            const title = element('h1', '', current.label); title.tabIndex = -1;
            const parent = checkKeys.includes(current.key) ? 'Checks' : current.label;
            head.append(element('p', 'dashboard-eyebrow', (clientName || 'Your organisation') + ' / ' + parent), title);
            if (current === settingsRoute) {
                head.classList.add('dashboard-settings-heading');
                const illustration = element('img', 'dashboard-settings-illustration');
                illustration.src = '/images/illustrations/settings.webp';
                illustration.alt = '';
                head.append(illustration);
                main.append(head);
                renderSettings();
                return;
            }
            if (stateFor(current.key) === 'disabled') head.append(badge('Unavailable'));
            main.append(head);
            if (stateFor(current.key) === 'disabled') {
                main.append(panel('This module is temporarily unavailable', 'Your subscription includes this module, but it has not been enabled. Other included modules remain available.'));
            } else if (current.key === 'overview') {
                if (options.readOverviewCheck) renderChecksOverview();
                else {
                    renderOverview();
                    if (showFrameworkComparison) appendFrameworkComparison(main);
                }
            } else if (current.key === 'services') renderServices();
            else if (current.key === 'cyber_security' && stateFor(current.key) === 'ready' && typeof options.mountCyber === 'function') renderCyber(initialAssessmentId);
            else if (current.key === 'improvement_plan' && stateFor(current.key) === 'ready' && typeof options.mountImprovement === 'function') renderImprovement(sourceAssessment);
            else if (current.key === 'evidence' && stateFor(current.key) === 'ready' && typeof options.mountEvidence === 'function') {
                renderTool(options.mountEvidence, 'Evidence');
                if (options.showEvidenceConnections === true) renderEvidenceConnections();
            }
            else if (current.key === 'board_reports' && stateFor(current.key) === 'ready' && typeof options.mountBoardReports === 'function') renderTool(options.mountBoardReports, 'Board Reports');
            // #1082, #1083: the free AI use check and IT review, supplied by the host.
            else if (current.key === 'supplier_review' && stateFor(current.key) === 'ready' && typeof options.mountSupplierReview === 'function') renderTool(options.mountSupplierReview, 'App and supplier reviews');
            else if (current.key === 'own_requirements' && stateFor(current.key) === 'ready' && typeof options.mountOwnRequirements === 'function') renderTool(options.mountOwnRequirements, 'Your requirements');
            else if (current.key === 'nz_privacy_register' && stateFor(current.key) === 'ready' && typeof options.mountPrivacyRegisters === 'function') renderTool(options.mountPrivacyRegisters, 'Privacy registers');
            else if (current.key === 'ai_governance' && stateFor(current.key) === 'ready' && typeof options.mountAiGovernance === 'function') renderTool(options.mountAiGovernance, 'The AI use check');
            else if (current.key === 'it_optimisation' && stateFor(current.key) === 'ready' && typeof options.mountItOptimisation === 'function') renderTool(options.mountItOptimisation, 'The IT review');
            else if (registry.readinessChecks.includes(current) && stateFor(current.key) === 'ready' &&
                typeof options.readinessMounts?.[current.key] === 'function') renderTool(options.readinessMounts[current.key], current.label);
            else renderModule(planBaselineToken);
            const footer = element('footer', 'dashboard-provenance');
            const stamp = element('time');
            informationStamp = stamp; showInformationTime();
            stamp.hidden = true;
            // #1551 item 6: no caveat line on every page. The stamp stays for hosts and tests.
            footer.append(stamp);
            footer.hidden = true;
            main.append(footer);
        }
        // People read local time; keep the exact instant in the datetime attribute.
        function showInformationTime() {
            if (!informationStamp) return;
            let shown;
            try { shown = new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Auckland' }).format(new Date(informationAt)) + ' NZ time'; }
            catch (_) { shown = informationAt.replace('T', ' ').replace('.000Z', ' UTC'); }
            informationStamp.textContent = shown;
            informationStamp.dateTime = informationAt;
        }
        // The host reports each successful read of saved information. This
        // only moves the displayed time forward; it grants nothing.
        function informationRead(value) {
            if (disposed || !canonicalInstant(value) || Date.parse(value) <= Date.parse(informationAt)) return;
            informationAt = value; showInformationTime();
        }
        function renderEvidenceConnections() {
            const section = panel('Evidence connections', 'Provider readings for this dashboard appear here when a source is connected.');
            const add = (name, scope, reason, example) => {
                const article = element('article', 'dashboard-help-item');
                article.append(element('h3', '', name), element('strong', '', 'Not connected'), element('p', '', reason));
                const facts = element('dl', 'improvement-action-key');
                for (const [key, value] of [['Read-only scope', scope], ['Last read', 'Never'], ['Current result', 'Unknown']]) {
                    facts.append(element('dt', '', key), element('dd', '', value));
                }
                const details = element('details');
                details.append(element('summary', '', 'View fictional example'), element('p', '', example));
                article.append(facts, details);
                section.append(article);
            };
            add('Microsoft Graph', 'MFA-capable account count', 'The dashboard reporting app has not been registered.',
                'Fictional example only. 18 of 20 accounts have a method that can satisfy MFA.');
            if (model.services.some(service => service.key === 'managed_endpoint' && service.state === 'setup_required')) {
                add('Datto RMM', 'Device patch, antivirus and operating system support status',
                    'No device reporting site is connected to this dashboard.',
                    'Fictional example only. Of 12 devices, 9 are fully patched, 2 have updates pending and 1 has unknown patch status.');
            }
            main.append(section);
        }
        function renderSettings() {
            const account = panel('Your account');
            const { name: rawName, label } = options.settingsAccount;
            // Microsoft fills an unset display name with "unknown"; show the email
            // alone rather than that word (same rule as the header, #441 RANGI-16).
            const name = typeof rawName === 'string' && rawName.trim() && rawName.trim().toLocaleLowerCase() !== 'unknown' ? rawName : '';
            if (name) account.append(element('p', '', name));
            if (label && label !== name) account.append(element('p', '', label));
            if (!name && !label) account.append(element('p', '', 'You are signed in.'));
            if (model.currentUser.jobTitle) account.append(element('p', '', model.currentUser.jobTitle));
            // #1397: No Fries staff add colleagues; say so where people look for invites.
            // #1540: not for consultants or No Fries staff, who are No Fries.
            const noFriesPerson = clientName !== null || /@nofries\.nz$/i.test(typeof label === 'string' ? label.trim() : '');
            if (!noFriesPerson) {
                const colleagues = element('p', 'dashboard-muted', 'No Fries adds colleagues for you. They sign in with their own email. ');
                const ask = element('a', '', 'Ask No Fries to add a colleague'); ask.href = '/contact.html';
                colleagues.append(ask); account.append(colleagues);
            }
            // #922: show the name and role on the board summary. They are changed in
            // Organisation profile below.
            let savedDetails = Promise.resolve(null), boardLine = null;
            if (options.representativeDetails && typeof options.representativeDetails.read === 'function') {
                const saved = element('div', 'dashboard-saved-details'); saved.id = 'settings-saved-details'; saved.hidden = true;
                account.append(saved);
                savedDetails = Promise.resolve().then(function () { return options.representativeDetails.read(); }).then(function (value) {
                    if (disposed || !main.contains(account) || !value || value.status !== 'ready' || !value.details) return null;
                    boardLine = element('p', '', 'On your board summary: ' + value.details.name + ', ' + value.details.role + '.');
                    saved.append(boardLine);
                    saved.hidden = false;
                    return value.details;
                }, function () { return null; });
            }
            const notifications = panel('Notifications');
            const preferences = element('a', '', 'Manage lifecycle email preferences');
            preferences.href = '/account/email';
            notifications.append(preferences);
            const privacy = panel('Data and privacy');
            if (contactSend) renderPrivacyRequests(privacy, contactSend);
            const requests = element('a', '', contactSend ? 'How we handle privacy requests' : 'Request a data export or deletion');
            requests.href = '/privacy.html#requests';
            privacy.append(requests);
            // #734 (D): say how long a sign-in lasts. The server ends a session 4 hours
            // after sign-in (SESSION_ABSOLUTE_TTL_MS) and has no idle timeout.
            const security = panel('Security');
            // Dashboard declutter (Joel, 10 Dec 2026): one line instead of two.
            security.append(element('p', '', 'You stay signed in for up to 4 hours. Sign out from the Account menu on a shared computer.'));
            if (options.accountSecurity && typeof options.accountSecurity.read === 'function') renderAccountSecurity(security, options.accountSecurity);
            const profilePort = options.organisationProfile && typeof options.organisationProfile.read === 'function';
            // #922: with the profile, the name is an editable field instead.
            const organisation = panel('Organisation profile', profilePort ? '' : organisationName);
            main.append(account, security, notifications, privacy, organisation);
            if (profilePort) {
                renderOrganisationProfile(organisation, options.organisationProfile, savedDetails, function (name, role) {
                    if (boardLine && name && role) boardLine.textContent = 'On your board summary: ' + name + ', ' + role + '.';
                });
            }
            if (options.shareLinks && typeof options.shareLinks.read === 'function') {
                const sharing = panel('Share a read-only summary', 'For an insurer, client or board member. They see your score, the five NCSC functions and the controls fully in place, not your answers or notes.');
                sharing.id = 'share-links'; main.append(sharing);
                renderShareLinks(sharing, options.shareLinks);
                renderTrustPage(options.shareLinks);
            }
            // #1409: read-only API keys. The panel removes itself unless the server allows this admin.
            if (options.apiKeys && typeof options.apiKeys.mount === 'function') {
                const access = panel('API access');
                access.id = 'api-keys'; main.append(access);
                options.apiKeys.mount(access);
            }
            // #1419: signed webhooks. The panel removes itself unless the server allows this admin.
            if (options.webhooks && typeof options.webhooks.mount === 'function') {
                const hooks = panel('Webhooks');
                hooks.id = 'webhooks'; main.append(hooks);
                options.webhooks.mount(hooks);
            }
            if (options.consultants && typeof options.consultants.read === 'function') {
                const consultants = panel('Your No Fries consultant');
                consultants.id = 'consultants'; main.append(consultants);
                renderConsultants(consultants, options.consultants);
            }
            if (options.activity && typeof options.activity.read === 'function') {
                const activity = panel('Your recent activity');
                activity.id = 'activity'; main.append(activity);
                renderActivity(activity, options.activity);
            }
        }
        // #734 B: the signed-in person's own changes here, newest first. Reads
        // are not listed; sign-ins are shown under Security.
        function renderActivity(section, port) {
            const labels = { 'ncsc.create': 'Started an assessment', 'ncsc.save': 'Saved assessment answers', 'ncsc.submit': 'Submitted an assessment',
                'assessment.write': 'Changed assessment answers', 'improvement.write': 'Changed the improvement plan',
                'organisation.manage': 'Changed organisation settings', 'representative.record': 'Saved your contact details',
                'contact.request': 'Sent a request to No Fries' };
            const outcome = { denied: ' (not allowed)', failed: ' (did not complete)', succeeded: '' };
            const status = element('p', 'dashboard-muted', 'Loading your recent activity…');
            status.setAttribute('role', 'status'); status.id = 'activity-status';
            const list = element('ul', ''); list.id = 'activity-list';
            section.append(status, list);
            const when = value => { try { return new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Auckland' }).format(new Date(value)); } catch (_) { return ''; } };
            port.read().then(function (value) {
                list.replaceChildren();
                // Usability review 12 Dec: a run of the same change on the same NZ day (autosaves) is one line with a count.
                // Display only; every entry is still recorded.
                const day = value => { try { return new Intl.DateTimeFormat('en-NZ', { dateStyle: 'short', timeZone: 'Pacific/Auckland' }).format(new Date(value)); } catch (_) { return ''; } };
                const time = value => { try { return new Intl.DateTimeFormat('en-NZ', { timeStyle: 'short', timeZone: 'Pacific/Auckland' }).format(new Date(value)); } catch (_) { return ''; } };
                const groups = [];
                value.entries.forEach(function (item) {
                    const last = groups[groups.length - 1];
                    if (last && last.action === item.action && last.result === item.result && day(last.at) === day(item.at)) { last.count++; last.first = item.at; }
                    else groups.push({ action: item.action, result: item.result, at: item.at, first: item.at, count: 1 });
                });
                groups.forEach(function (item) {
                    list.append(element('li', '', when(item.at) + ': ' + labels[item.action] + outcome[item.result] +
                        (item.count > 1 ? ' (' + item.count + ' times since ' + time(item.first) + ')' : '')));
                });
                status.textContent = value.entries.length ? 'Your changes in the last ' + value.windowDays + ' days, newest first.'
                    : 'You have made no changes in the last ' + value.windowDays + ' days.';
            }, function () { status.textContent = 'Your recent activity could not be loaded just now.'; });
        }
        // #765 B: the consultant No Fries assigned to this company. An admin can
        // remove them; access ends on their next request. Removal asks once more.
        function renderConsultants(section, port) {
            const status = element('p', 'dashboard-muted', 'Loading…');
            status.setAttribute('role', 'status'); status.id = 'consultants-status';
            const list = element('ul', 'dashboard-share-links'); list.id = 'consultants-list';
            section.append(list, status);
            const nzDate = value => { try { return new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeZone: 'Pacific/Auckland' }).format(new Date(value)); } catch (_) { return ''; } };
            function show(consultants) {
                list.replaceChildren();
                status.textContent = consultants.length ? '' : 'No consultant is assigned.';
                consultants.forEach(function (item) {
                    const row = element('li', '');
                    row.append(element('span', '', item.displayName + (item.status === 'pending' ? ' (not signed in yet)' : '') + '. Assigned ' + nzDate(item.assignedAt) + '.'));
                    let confirming = false;
                    const remove = button('Remove', function () {
                        if (!confirming) { confirming = true; remove.textContent = 'Confirm removal'; remove.setAttribute('aria-label', 'Confirm removal of ' + item.displayName); status.textContent = item.displayName + ' will lose access to this organisation.'; return; }
                        remove.disabled = true; status.textContent = 'Removing…';
                        port.remove(item.assignmentId).then(function (result) {
                            if (disposed) return;
                            if (result.status === 'removed') { show(result.consultants); status.textContent = item.displayName + ' no longer has access.'; status.tabIndex = -1; if (typeof status.focus === 'function') status.focus(); }
                            else if (result.status === 'denied') { remove.disabled = false; status.textContent = 'Only an organisation admin can remove a consultant.'; }
                            else { status.textContent = 'That consultant was already removed.'; port.read().then(function (value) { if (!disposed) show(value); }, function () {}); }
                        }, function () { if (!disposed) { remove.disabled = false; status.textContent = 'The consultant wasn\'t removed. Try again.'; } });
                    }, 'dashboard-text-button');
                    remove.setAttribute('aria-label', 'Remove ' + item.displayName);
                    row.append(remove);
                    list.append(row);
                });
            }
            port.read().then(function (value) { if (!disposed && main.contains(section)) show(value); },
                function () { if (!disposed) status.textContent = 'Your consultant couldn\'t be loaded. Refresh to try again.'; });
        }
        // #778: links to a frozen summary of the latest submitted assessment.
        // Admins create and revoke; the link is shown once. Anyone with the link
        // can open it until it expires or is revoked.
        // Private, in-memory composition only. The share-link form and existing links
        // always describe their own NCSC snapshot, never the choices made here.
        function renderTrustPage(port) {
            const checks = [];
            for (const item of available) {
                if (stateFor(item.key) !== 'ready') continue;
                if (item.key === 'cyber_security' && options.mountCyber?.readCheckStatus) {
                    checks.push({ label: 'NCSC cyber security check', read: live => options.mountCyber.readCheckStatus(live), cyber: true });
                } else if (registry.readinessChecks.includes(item) && options.readinessMounts?.[item.key] && options.readToolCheckStatus) {
                    checks.push({ label: item.label, read: live => options.readToolCheckStatus(item.key, live) });
                }
            }
            if (!checks.length || typeof port.isCurrent !== 'function') return;
            const section = panel('Trust page draft', 'Choose completed checks to preview a customer summary. This private draft disappears when you leave Settings. Existing links stay unchanged.');
            section.id = 'trust-page-draft';
            const choices = element('fieldset', 'trust-checks');
            choices.append(element('legend', '', 'Checks to include'));
            const status = element('p', 'dashboard-muted');
            status.setAttribute('role', 'status');
            const output = element('div');
            const preview = button('Preview trust page', review);
            const clear = button('Clear draft', reset, 'dashboard-text-button');
            const actions = element('div', 'trust-actions');
            actions.append(preview, clear);
            let revision = 0;
            const selected = () => checks.filter(check => check.input.checked);
            function invalidate() {
                revision++;
                output.replaceChildren();
                status.textContent = '';
                preview.disabled = clear.disabled = !selected().length;
            }
            function reset() {
                for (const check of checks) check.input.checked = false;
                invalidate();
                checks[0].input.focus();
            }
            for (const check of checks) {
                const label = element('label');
                const input = element('input');
                input.type = 'checkbox';
                input.autocomplete = 'off';
                input.addEventListener('change', invalidate);
                check.input = input;
                label.append(input, element('span', '', check.label));
                choices.append(label);
            }
            invalidate();
            section.append(choices, actions, status, output);
            main.append(section);

            async function review() {
                if (preview.disabled || disposed || !main.contains(section)) return;
                invalidate();
                const attempt = revision;
                const here = () => !disposed && main.contains(section) && revision === attempt;
                const live = () => here() && port.isCurrent();
                const picked = selected();
                if (!picked.length) return;
                preview.disabled = true;
                status.textContent = 'Checking your saved results…';
                try {
                    if (!live()) throw new Error();
                    const { defaultExpiryDays, expiryDays } = await port.read();
                    if (!live() || !Number.isSafeInteger(defaultExpiryDays) || defaultExpiryDays <= 0 ||
                        !Array.isArray(expiryDays) || !expiryDays.includes(defaultExpiryDays)) throw new Error();
                    const results = await Promise.all(picked.map(check => check.read(live)));
                    if (!live()) throw new Error();
                    const page = element('article', 'trust-preview');
                    const title = element('h3', 'trust-name', organisationName);
                    title.tabIndex = -1;
                    page.append(title, element('p', '', 'These self-checks show what the organisation reports. They do not confirm certification.'));
                    const date = new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeZone: 'Pacific/Auckland' });
                    const missing = [];
                    picked.forEach((check, index) => {
                        const row = results[index];
                        const headline = row?.result?.headline;
                        const counts = typeof headline === 'string' && /^(0|[1-9]\d{0,2}) of ([1-9]\d{0,2}) practices in place$/.exec(headline);
                        const valid = check.cyber ? typeof headline === 'string' && /^(?:100|[1-9]?\d)% in place$/.test(headline)
                            : counts && Number(counts[1]) <= Number(counts[2]);
                        if (row?.state !== 'done' || !canonicalInstant(row.date) ||
                            !valid) {
                            missing.push(check.label);
                            return;
                        }
                        const line = element('div');
                        line.append(element('strong', '', check.label), element('span', '', headline),
                            element('span', 'dashboard-muted', 'Saved ' + date.format(new Date(row.date))));
                        page.append(line);
                    });
                    if (missing.length) {
                        status.textContent = 'No completed score for ' + missing.join(', ') + '. Finish the check or untick it and try again.';
                        return;
                    }
                    output.append(element('p', '', 'Private preview · No page published or link created'), page,
                        element('p', 'dashboard-muted', 'Answers, notes, policies and files stay private. Separate NCSC share links default to ' +
                            defaultExpiryDays + ' days. An organisation admin can revoke them at any time.'));
                    status.textContent = '';
                    title.focus();
                } catch (_) {
                    if (here()) status.textContent = 'Could not confirm access to all selected results. Try again or refresh the page.';
                } finally {
                    if (here()) preview.disabled = false;
                }
            }
        }
        function renderShareLinks(section, port) {
            const status = element('p', 'dashboard-muted', 'Loading your share links…');
            status.setAttribute('role', 'status'); status.id = 'share-links-status'; status.tabIndex = -1;
            const note = element('p', 'dashboard-muted', 'Readers can work out which controls are not listed. Self-assessment, not certification.');
            const list = element('ul', 'dashboard-share-links'); list.id = 'share-links-list';
            const created = element('div', 'dashboard-share-created'); created.hidden = true;
            const formSlot = element('div', ''), reviewSlot = element('div', '');
            section.append(note, formSlot, reviewSlot, created, list, status);
            const nzDate = value => { try { return new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeZone: 'Pacific/Auckland' }).format(new Date(value)); } catch (_) { return ''; } };
            let createdId = null, pending = false;
            function setPending(value) {
                pending = value;
                for (const control of [...formSlot.querySelectorAll('button'), ...list.querySelectorAll('button'),
                    ...reviewSlot.querySelectorAll('button'), ...reviewSlot.querySelectorAll('select')]) control.disabled = value;
            }
            function clearCreated(shareId) {
                if (createdId !== shareId) return;
                created.replaceChildren(); created.hidden = true; createdId = null;
            }
            function revokeControl(link) {
                const actions = element('span', '');
                const label = (link.review ? 'the review link created ' : 'the link created ') + nzDate(link.createdAt);
                const start = button('Revoke', function () {
                    if (pending) return;
                    actions.replaceChildren(confirm, cancel); cancel.focus();
                }, 'dashboard-text-button');
                start.setAttribute('aria-label', 'Revoke ' + label);
                function restore() {
                    confirm.disabled = false; cancel.disabled = false;
                    actions.replaceChildren(start); start.focus();
                }
                const cancel = button('Cancel', restore, 'dashboard-text-button');
                const confirm = button('Confirm revoke', async function () {
                    if (pending || disposed || !main.contains(actions)) return;
                    setPending(true); status.textContent = 'Revoking…';
                    try {
                        const result = await port.revoke(link.shareId);
                        if (disposed || !main.contains(actions)) return;
                        if (result.status === 'denied') {
                            restore(); status.textContent = 'Only an organisation admin can revoke links.'; return;
                        }
                        if (result.status === 'revoked') {
                            clearCreated(link.shareId); showLinks(result.links);
                            status.textContent = 'Link revoked. It no longer opens.';
                        } else if (result.status === 'gone') {
                            clearCreated(link.shareId); actions.replaceChildren(); status.textContent = 'That link was already revoked.';
                            const value = await port.read().catch(() => null);
                            if (value && !disposed && main.contains(section)) showLinks(value.links);
                        } else throw new Error('unconfirmed_revoke');
                        if (!disposed && main.contains(section)) status.focus();
                    } catch (_) {
                        if (!disposed && main.contains(actions)) { restore(); status.textContent = "The link wasn't revoked. Try again."; }
                    } finally { setPending(false); }
                }, 'dashboard-text-button');
                confirm.setAttribute('aria-label', 'Confirm revoke of ' + label);
                actions.append(start); return actions;
            }
            function showLinks(links) {
                list.replaceChildren();
                links.forEach(function (link) {
                    const item = element('li', '');
                    const opens = link.viewCount === 0 ? 'Not opened yet.' : link.viewCount === 1 ? 'Opened once.' : 'Opened ' + link.viewCount + ' times.';
                    const last = link.viewCount > 0 && typeof link.lastViewedAt === 'string' && nzDate(link.lastViewedAt);
                    const state = link.status === 'live' ? 'Expires ' + nzDate(link.expiresAt) : link.status === 'revoked' ? 'Revoked ' + nzDate(link.revokedAt) : 'Expired ' + nzDate(link.expiresAt);
                    item.append(element('span', '', (link.review ? 'Review requests. ' : '') + 'Created ' + nzDate(link.createdAt) + '. ' + state + '. ' + opens +
                        (last ? ' Last opened ' + last + '.' : '') + ' '));
                    if (link.status === 'live') item.append(revokeControl(link));
                    list.append(item);
                });
            }
            function showCreated(url, shareId, review = false) {
                createdId = shareId; created.replaceChildren();
                const label = element('label', '', review ? 'Your review link (shown once, copy it now)' : 'Your summary link (shown once, copy it now)'); label.htmlFor = 'share-link-url';
                const input = element('input'); input.id = label.htmlFor; input.type = 'text'; input.readOnly = true; input.value = url;
                const copy = button('Copy link', function () {
                    const clipboard = window.navigator && window.navigator.clipboard;
                    (clipboard ? clipboard.writeText(url) : Promise.reject(new Error('no clipboard'))).then(function () { status.textContent = 'Link copied.'; },
                        function () { if (typeof input.select === 'function') input.select(); status.textContent = 'Select the link and copy it.'; });
                });
                created.append(label, input, copy); created.hidden = false;
                if (typeof input.focus === 'function') input.focus();
                if (typeof input.select === 'function') input.select();
            }
            function reviewList(value) {
                const area = element('details', 'dashboard-review-requests');
                closeOnEscape(area);
                area.append(element('summary', '', 'Share a request list with a reviewer'),
                    element('p', '', 'Choose a status for each evidence request you want to share. Anyone with this separate link sees your organisation name, latest NCSC check date and selected requests with their statuses. Scores, answers and files stay private.'));
                function choice(id, label, options, initial) {
                    const field = element('p', 'dashboard-field');
                    const caption = element('label', '', label); caption.htmlFor = id;
                    const select = element('select'); select.id = id; select.autocomplete = 'off';
                    for (const [key, title] of options) {
                        const option = element('option', '', title); option.value = key; select.append(option);
                    }
                    select.value = initial;
                    field.append(caption, select); area.append(field);
                    return select;
                }
                const options = [['', 'Keep private'], ...Object.entries(registry.reviewRequests.statuses)];
                const entries = Object.entries(registry.reviewRequests.topics).map(([topic, label]) =>
                    [topic, choice('review-request-' + topic, label, options, '')]);
                const expiry = choice('review-link-expiry', 'Review link expires after',
                    value.expiryDays.map(days => [String(days), days === 365 ? '1 year' : days + ' days']), String(value.defaultExpiryDays));
                const feedback = element('p', 'dashboard-muted'); feedback.setAttribute('role', 'status'); feedback.tabIndex = -1;
                area.addEventListener('change', function () { if (!pending) feedback.textContent = ''; });
                const create = button('Create a review link', async function () {
                    if (pending || disposed || !main.contains(area)) return;
                    const requests = entries.filter(([, select]) => select.value).map(([topic, select]) => ({ topic, status: select.value }));
                    if (!requests.length) {
                        feedback.textContent = 'Choose a status for at least one request.'; entries[0][1].focus(); return;
                    }
                    setPending(true); feedback.textContent = 'Creating a review link…';
                    try {
                        const result = await port.createReview(Number(expiry.value), requests);
                        if (disposed || !main.contains(area)) return;
                        if (result.status === 'created') {
                            for (const [, select] of entries) select.value = '';
                            area.open = false; feedback.textContent = '';
                            showLinks(result.links); showCreated(result.url, result.shareId, true);
                            status.textContent = 'Review link created. Copy it and send it to your reviewer.';
                            return;
                        }
                        if (result.status === 'denied') feedback.textContent = 'Only an organisation admin can create review links.';
                        else if (result.status === 'limit') feedback.textContent = 'Revoke a live link before creating another.';
                        else if (result.status === 'no_results') feedback.textContent = 'Submit an NCSC check first.';
                        else throw new Error('unconfirmed_review_link');
                    } catch (_) { feedback.textContent = 'Could not confirm the review link. Refresh to check your links.'; }
                    finally { setPending(false); }
                    if (!disposed && main.contains(area)) feedback.focus();
                });
                area.append(element('p', '', 'You send the link yourself. To update the list, revoke the link and create another.'),
                    create, feedback);
                return area;
            }
            port.read().then(function (value) {
                if (disposed || !main.contains(section)) return;
                showLinks(value.links);
                if (!value.resultsAvailable) { status.textContent = 'Submit an assessment first. The summary is built from your latest submitted result.'; return; }
                if (typeof port.createReview === 'function') reviewSlot.append(reviewList(value));
                const form = element('form', 'dashboard-share-form'); form.noValidate = true;
                const wrap = element('p', 'dashboard-field');
                const caption = element('label', '', 'Link expires after'); caption.htmlFor = 'share-link-expiry';
                const expiry = element('select'); expiry.id = caption.htmlFor;
                value.expiryDays.forEach(function (days) {
                    const option = element('option', '', days === 365 ? '1 year' : days + ' days'); option.value = String(days);
                    if (days === value.defaultExpiryDays) option.selected = true; expiry.append(option);
                });
                expiry.value = String(value.defaultExpiryDays);
                wrap.append(caption, expiry);
                const preview = element('button', 'dashboard-button', 'Preview summary'); preview.type = 'submit';
                const review = element('div'); review.hidden = true;
                form.append(wrap, preview);
                const date = value => new Intl.DateTimeFormat('en-NZ', { dateStyle: 'long', timeZone: 'Pacific/Auckland' }).format(new Date(value));
                const expires = days => date(Date.now() + days * 86400000);
                const active = () => !disposed && main.contains(form);
                function reset() {
                    review.replaceChildren(); review.hidden = true; form.hidden = false;
                }
                function recipientPage(summary, end) {
                    const range = value => value.lower + ' to ' + value.upper;
                    const paper = element('article', 'board-paper');
                    const header = element('header');
                    const asAt = element('time', '', 'Answers as at ' + date(summary.submittedAt));
                    asAt.dateTime = summary.submittedAt;
                    header.append(element('p', '', 'Security summary shared by'), element('h3', '', summary.organisationName), asAt);
                    const functions = element('dl');
                    for (const item of summary.functions) {
                        functions.append(element('dt', '', item.title), element('dd', '', item.status === 'scored' ? range(item) : 'Not scored'));
                    }
                    const controls = summary.controlsInPlace.length ? element('ol') : element('p', '', 'None of the assessed controls was fully in place yet.');
                    for (const title of summary.controlsInPlace) controls.append(element('li', '', title));
                    const footer = element('footer');
                    const privacy = element('a', '', 'Privacy notice'); privacy.href = '/privacy.html#share-links';
                    footer.append(element('p', '', 'Self-assessment by the organisation using No Fries; not a certification. No Fries has not verified the answers.'),
                        element('p', '', 'This link expires ' + end + '. To keep a copy, use your browser’s Print and choose Save as PDF.'), privacy);
                    paper.append(header, element('p', '', summary.assessment + ', aligned to the ' + summary.framework + '.'),
                        element('h4', '', 'Overall readiness'), element('p', '', range(summary.overall) + '. The range is narrower when fewer answers are “not sure”.'),
                        element('h4', '', 'NCSC functions'), functions, element('h4', '', 'Controls fully in place'), controls,
                        element('p', '', summary.controlsAssessed + ' controls were assessed.'), footer);
                    return paper;
                }
                function showPreview(summary, days, end, changed) {
                    const title = element('h3', '', changed ? 'The summary or expiry has changed. Check it again.' : 'Recipient preview');
                    title.tabIndex = -1;
                    const audience = element('p', '', 'Anyone with the link can read and save this summary, even if someone forwards it. ' +
                        'It expires on ' + end + ' (NZ time) if you create it now. You can revoke it earlier.');
                    audience.id = 'share-link-audience';
                    const cancel = button('Cancel', function () {
                        if (pending) return;
                        reset(); status.textContent = ''; expiry.focus();
                    }, 'dashboard-button dashboard-button-secondary');
                    const confirm = button('Create a share link', () => check({ summary, days, end }));
                    confirm.setAttribute('aria-describedby', audience.id);
                    const actions = element('div', 'picture-toolbar'); actions.append(cancel, confirm);
                    review.replaceChildren(title, element('p', 'dashboard-muted', 'No link yet. If the summary or expiry date changes, you’ll need to check it again.'),
                        recipientPage(summary, end), element('h4', '', 'What stays private'),
                        element('p', '', 'Your individual answers, notes, evidence files and improvement plan stay private.'), audience, actions);
                    form.hidden = true; review.hidden = false; title.focus();
                }
                async function check(previous) {
                    if (pending || !active() || Boolean(previous) !== form.hidden) return;
                    const days = Number(expiry.value);
                    if (!value.expiryDays.includes(days)) return;
                    setPending(true); expiry.disabled = true; status.textContent = 'Checking your latest result…';
                    let creating = false;
                    try {
                        const name = organisationName;
                        const summary = await port.preview(name);
                        if (!active()) return;
                        if (name !== organisationName) throw new Error('organisation_name_changed');
                        const end = expires(days);
                        if (!previous || previous.days !== days || previous.end !== end || JSON.stringify(summary) !== JSON.stringify(previous.summary)) {
                            showPreview(summary, days, end, Boolean(previous));
                            status.textContent = '';
                            return;
                        }
                        creating = true; status.textContent = 'Creating a link…';
                        const result = await port.create(days, previous.summary, previous.end);
                        if (!active()) return;
                        reset();
                        if (result.status === 'created') { showLinks(result.links); showCreated(result.url, result.shareId); status.textContent = 'Link created. Anyone with it can view the summary until it expires or you revoke it.'; }
                        else if (result.status === 'denied') status.textContent = 'Only an organisation admin can create share links.';
                        else if (result.status === 'changed') status.textContent = 'The summary or expiry date changed. No link was created. Preview the summary again.';
                        else if (result.status === 'no_results') status.textContent = 'Submit an assessment first. The summary is built from your latest submitted result.';
                        else status.textContent = 'You have 20 live links. Revoke one before creating another.';
                        if (result.status !== 'created') status.focus();
                    } catch (_) {
                        if (!active()) return;
                        reset();
                        status.textContent = creating ? 'The link could not be confirmed. Refresh to check your links.' :
                            'The summary could not be previewed. No link was created. Refresh to try again.';
                        status.focus();
                    } finally {
                        expiry.disabled = false; setPending(false);
                    }
                }
                form.addEventListener('submit', function (event) {
                    event.preventDefault();
                    check(null);
                });
                formSlot.append(form, review);
                status.textContent = '';
            }, function () {
                if (!disposed) status.textContent = 'Your share links could not be loaded. Refresh to try again.';
            });
        }
        // #734 (C): ask for a copy of, or the deletion of, this person's information.
        // The request only tells No Fries; staff reply by email and act by hand.
        // Deletion takes a second click and deletes nothing itself.
        function renderPrivacyRequests(section, send) {
            const status = element('p', 'dashboard-muted', '');
            status.setAttribute('role', 'status'); status.id = 'privacy-request-status';
            const sent = { privacy_export: 'We have your request for a copy of your information.',
                privacy_deletion: 'We have your request to delete your information.' };
            function ask(topic, control) {
                control.disabled = true; status.textContent = 'Sending your request…';
                send(topic).then(function (result) {
                    control.disabled = false;
                    status.textContent = result === 'requested' ? sent[topic] + ' We will reply by email within 20 working days.'
                        : result === 'already_requested' ? 'A request like this was already sent for your organisation today. We will reply by email within 20 working days. If it wasn\'t you, email hello@nofries.nz.'
                            : 'Your request was not sent. Try again, or email hello@nofries.nz.';
                }, function () { control.disabled = false; status.textContent = 'Your request was not sent. Try again, or email hello@nofries.nz.'; });
            }
            const exportButton = button('Request a copy of my information', function () { ask('privacy_export', exportButton); }, 'dashboard-text-button');
            exportButton.id = 'privacy-request-export';
            let confirming = false;
            const deleteButton = button('Request deletion of my information', function () {
                if (!confirming) {
                    confirming = true; deleteButton.textContent = 'Confirm deletion request';
                    status.textContent = 'We will confirm with you by email before deleting anything.'; return;
                }
                confirming = false; deleteButton.textContent = 'Request deletion of my information';
                ask('privacy_deletion', deleteButton);
            }, 'dashboard-text-button');
            deleteButton.id = 'privacy-request-deletion';
            section.append(exportButton, deleteButton, status);
        }
        // #734 (A): the previous sign-in, and ending every other session. The
        // server keeps this browser signed in and ends the others at their next request.
        function renderAccountSecurity(section, port) {
            const status = element('p', 'dashboard-muted', 'Checking your recent sign-ins…');
            status.setAttribute('role', 'status'); status.id = 'account-security-status';
            const previous = element('p', ''); previous.id = 'account-previous-signin'; previous.hidden = true;
            // The sessions still signed in as this person, newest first (#734 A).
            const sessions = element('ul', 'dashboard-session-list'); sessions.id = 'account-sessions'; sessions.hidden = true;
            sessions.setAttribute('aria-label', 'Signed in now');
            section.append(previous, sessions, status);
            const nzTime = value => { try { return new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Auckland' }).format(new Date(value)) + ' NZ time'; } catch (_) { return null; } };
            function show(value) {
                if (value.signInHistoryAvailable === false) {
                    previous.textContent = 'Your recent sign-ins could not be loaded just now.'; previous.hidden = false; status.textContent = ''; return;
                }
                // Account-wide: the two latest sign-ins on any browser, not per session.
                const latest = value.lastSignInAt ? nzTime(value.lastSignInAt) : null, before = value.previousSignInAt ? nzTime(value.previousSignInAt) : null;
                // Sign-in times are kept only briefly (about a day) with the session records.
                previous.textContent = latest && before ? 'Recent sign-ins to your account: ' + latest + ', and before that ' + before + '. If one wasn\'t you, sign out of all other sessions and contact us.'
                    : latest ? 'Recent sign-in to your account: ' + latest + '.' : 'No recent sign-ins have been recorded for you.';
                previous.hidden = false;
                showSessions(value.sessions);
                status.textContent = value.signedOutOthersAt && nzTime(value.signedOutOthersAt) ? 'Other sessions were last signed out ' + nzTime(value.signedOutOthersAt) + '.' : '';
            }
            function showSessions(list) {
                sessions.replaceChildren();
                if (!Array.isArray(list) || !list.length) { sessions.hidden = true; return; }
                list.forEach(function (item) {
                    const since = nzTime(item.signedInAt);
                    const row = element('li', item.current ? 'dashboard-session-current' : '',
                        (item.device || 'This browser') + (since ? ' · signed in ' + since : '') + (item.current && item.device ? ' · this browser' : ''));
                    sessions.append(row);
                });
                sessions.hidden = false;
            }
            function load() {
                port.read().then(function (value) {
                    show(value);
                    if (value.signOutOthersAvailable !== true) return;
                    const start = button('Sign out of all other sessions', function () {
                        start.hidden = true;
                        const question = element('p', '', 'Sign out everywhere else? Other browsers and devices signed in as you will need to sign in again. This browser stays signed in.');
                        const yes = button('Yes, sign out other sessions', function () {
                            yes.disabled = true; keep.disabled = true; status.textContent = 'Signing out your other sessions…';
                            port.signOutOthers().then(function () {
                                question.remove(); yes.remove(); keep.remove(); start.hidden = false;
                                Array.from(sessions.children).forEach(function (row) { if (row.className !== 'dashboard-session-current') row.remove(); });
                                status.textContent = 'Other sessions are signed out. This browser stays signed in.';
                            }).catch(function () {
                                yes.disabled = false; keep.disabled = false;
                                status.textContent = 'Your other sessions could not be signed out. Try again, or sign in again if you were signed out.';
                            });
                        });
                        const keep = button('Cancel', function () { question.remove(); yes.remove(); keep.remove(); start.hidden = false; start.focus(); }, 'dashboard-text-button');
                        section.append(question, yes, keep); keep.focus();
                    });
                    start.id = 'account-sign-out-others'; section.append(start);
                }).catch(function () {
                    status.textContent = 'Your recent sign-ins could not be loaded just now.';
                    const retry = button('Try again', function () { retry.remove(); status.textContent = 'Checking your recent sign-ins…'; status.tabIndex = -1; status.focus(); load(); }, 'dashboard-text-button');
                    retry.id = 'account-security-retry'; section.append(retry);
                });
            }
            load();
        }
        // #608: the organisation's website, industry, region and size. The
        // server decides who may save (organisation admins); a stale form gets
        // the current details back instead of overwriting them. Nothing about
        // the website is fetched.
        function renderOrganisationProfile(section, port, savedDetails, onBoardNames) {
            const status = element('p', 'dashboard-muted', 'Loading your organisation details…');
            status.setAttribute('role', 'status'); status.id = 'organisation-profile-status';
            section.append(status);
            let revision = 0, signUpName = null, details = null;
            const fieldsByKey = {};
            function show(profile) {
                revision = profile.revision;
                // #922: names the customer corrected, else the sign-up name and saved details.
                fieldsByKey.displayName.value = profile.displayName || signUpName || '';
                fieldsByKey.boardName.value = profile.boardName || (details ? details.name : '');
                fieldsByKey.boardRole.value = profile.boardRole || (details ? details.role : '');
                fieldsByKey.website.value = profile.website ? profile.website.replace(/^https:\/\//, '').replace(/\/$/, '') : '';
                fieldsByKey.industry.value = profile.industry || '';
                fieldsByKey.region.value = profile.region || '';
                fieldsByKey.sizeBand.value = profile.sizeBand || '';
            }
            function select(key, label, list) {
                const wrap = element('p', 'dashboard-field');
                const caption = element('label', '', label); caption.htmlFor = 'organisation-profile-' + key;
                const input = element('select'); input.id = caption.htmlFor; input.name = key;
                const none = element('option', '', 'Not set'); none.value = ''; input.append(none);
                list.forEach(function (item) { const option = element('option', '', item.label); option.value = item.code; input.append(option); });
                fieldsByKey[key] = input; wrap.append(caption, input); return wrap;
            }
            function text(key, label, maxLength, autocomplete) {
                const wrap = element('p', 'dashboard-field');
                const caption = element('label', '', label); caption.htmlFor = 'organisation-profile-' + key;
                const input = element('input'); input.id = caption.htmlFor; input.name = key; input.type = 'text';
                input.maxLength = maxLength; input.setAttribute('autocomplete', autocomplete);
                fieldsByKey[key] = input; wrap.append(caption, input); return wrap;
            }
            // Unchanged sign-up values are sent as empty, so they are not stored twice.
            function namesToSave() {
                const value = key => fieldsByKey[key].value.trim();
                const displayName = value('displayName'), boardName = value('boardName'), boardRole = value('boardRole');
                const sameDetails = details && boardName === details.name && boardRole === details.role;
                return { displayName: signUpName !== null && displayName === signUpName ? '' : displayName,
                    boardName: sameDetails ? '' : boardName, boardRole: sameDetails ? '' : boardRole };
            }
            Promise.all([port.read(), savedDetails]).then(function (loaded) {
                if (disposed || !main.contains(section)) return;
                const profile = loaded[0];
                signUpName = typeof profile.signUpName === 'string' && profile.signUpName ? profile.signUpName
                    : profile.displayName === null ? organisationName : null;
                // Saved details already show a corrected name; only the originals count as the baseline.
                if (loaded[1] && profile.boardName === null) details = loaded[1];
                const form = element('form', 'dashboard-profile-form'); form.noValidate = true;
                form.append(text('displayName', 'Organisation name', 200, 'organization'),
                    text('boardName', 'Name on board summary', 160, 'name'), text('boardRole', 'Role on board summary', 120, 'organization-title'));
                const site = element('p', 'dashboard-field');
                const siteLabel = element('label', '', 'Website'); siteLabel.htmlFor = 'organisation-profile-website';
                const siteInput = element('input'); siteInput.id = siteLabel.htmlFor; siteInput.name = 'website';
                siteInput.type = 'text'; siteInput.setAttribute('inputmode', 'url'); siteInput.setAttribute('autocomplete', 'url');
                siteInput.setAttribute('placeholder', 'example.co.nz'); siteInput.setAttribute('aria-describedby', 'organisation-profile-website-hint');
                const hint = element('span', 'dashboard-muted', 'Your public website address. We don\'t visit it.'); hint.id = 'organisation-profile-website-hint';
                fieldsByKey.website = siteInput; site.append(siteLabel, siteInput, hint);
                form.append(site, select('industry', 'Industry', profile.choices.industries),
                    select('region', 'Region', profile.choices.regions), select('sizeBand', 'Size', profile.choices.sizeBands));
                const save = element('button', 'dashboard-button', 'Save organisation details'); save.type = 'submit';
                form.append(save);
                form.addEventListener('submit', function (event) {
                    event.preventDefault();
                    if (save.disabled) return;
                    const names = namesToSave();
                    if (!fieldsByKey.boardName.value.trim() !== !fieldsByKey.boardRole.value.trim()) {
                        status.textContent = 'Add both a name and a role, or leave both empty.'; return;
                    }
                    save.disabled = true; status.textContent = 'Saving…';
                    port.save({ expectedRevision: revision, website: fieldsByKey.website.value.trim(), industry: fieldsByKey.industry.value,
                        region: fieldsByKey.region.value, sizeBand: fieldsByKey.sizeBand.value, displayName: names.displayName,
                        boardName: names.boardName, boardRole: names.boardRole }).then(function (result) {
                        if (disposed) return;
                        if (result.status === 'saved') {
                            // Cleared: the sign-up name returns.
                            organisationName = result.profile.displayName || signUpName || organisationName;
                            organisationNameNodes.forEach(function (node) { node.textContent = organisationName; });
                            const trustName = main.querySelector('.trust-name');
                            if (trustName) trustName.textContent = organisationName;
                            show(result.profile);
                            onBoardNames(fieldsByKey.boardName.value, fieldsByKey.boardRole.value);
                            // Cleared a correction made before this page opened: show the saved details again.
                            if (result.profile.boardName === null && !details && options.representativeDetails &&
                                typeof options.representativeDetails.read === 'function') {
                                Promise.resolve().then(function () { return options.representativeDetails.read(); }).then(function (value) {
                                    if (disposed || !value || value.status !== 'ready' || !value.details || fieldsByKey.boardName.value) return;
                                    details = value.details;
                                    fieldsByKey.boardName.value = details.name; fieldsByKey.boardRole.value = details.role;
                                    onBoardNames(details.name, details.role);
                                }, function () {});
                            }
                            status.textContent = 'Organisation details saved.';
                        }
                        else if (result.status === 'conflict') { show(result.profile); status.textContent = 'Someone else changed these details. The latest are shown; check them and save again.'; }
                        else if (result.status === 'denied') status.textContent = 'Only an organisation admin can change these details.';
                        else status.textContent = 'Check the website (such as example.co.nz) and leave < and > out of names.';
                    }, function () {
                        if (!disposed) status.textContent = 'Your details weren\'t saved. Try again.';
                    }).finally(function () { save.disabled = false; });
                });
                status.remove(); section.append(form, status);
                show(profile); status.textContent = '';
            }, function () {
                if (!disposed) status.textContent = 'Your organisation details could not be loaded. Refresh to try again.';
            });
        }
        function renderChecksOverview() {
            const section = element('section', 'overview-checks');
            const grid = element('div', 'overview-check-grid'), missing = element('div');
            const priorities = element('section', 'dashboard-panel overview-priorities');
            const checks = new Map();
            const here = () => active() && main.contains(section);
            const link = (label, route, open) => {
                const a = element('a', '', label);
                a.href = '#' + route;
                a.addEventListener('click', event => {
                    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button > 0) return;
                    event.preventDefault();
                    if (here() && main.contains(a)) open();
                });
                return a;
            };
            const route = (label, destination) => link(label, destination, () => navigate(destination, true));
            const heading = element('header', 'overview-check-heading');
            heading.append(element('h2', '', 'Your checks'));
            if (available.some(item => item.key === 'board_reports' && stateFor(item.key) === 'ready')) heading.append(route('Board summary →', 'board-reports'));
            section.append(heading, grid, missing);
            renderDemoGuide();
            main.append(section, priorities);
            let hasActions = null, noPlan = !options.mountImprovement;
            priorities.hidden = true;
            function showPriorities(value, confirmedEmpty) {
                hasActions = value;
                noPlan = !options.mountImprovement || confirmedEmpty;
                updateMissing();
            }
            function updateMissing() {
                const absent = [...checks].filter(([, state]) => state === 'empty').map(([label]) => label);
                priorities.hidden = hasActions === null || !hasActions && ![...checks.values()].includes('saved');
                missing.replaceChildren();
                if (!absent.length) return;
                const empty = absent.length === checks.size;
                if (empty && noPlan && pictureAvailable && options.mountCyber?.canStartCheck && !clientName) {
                    priorities.hidden = true; // this card already leads with the start button
                    const card = element('section', 'picture-first-use');
                    const start = button('Start your cyber check', () => {
                        if (here() && main.contains(start)) navigate('cyber-security', true, undefined, START_NEW_ASSESSMENT);
                    }, 'dashboard-button picture-first-use-action');
                    const steps = element('ol');
                    for (const step of ['Set up your organisation (done)', 'Answer the questions', 'See your results', 'Fix the gaps']) steps.append(element('li', '', step));
                    card.append(element('h3', '', 'No checks started yet.'), start);
                    const reminder = win.NoFriesNcscQuestionnaire?.checkReminder?.(win);
                    if (reminder) card.append(element('p', '', reminder));
                    card.append(steps); missing.append(card);
                    return;
                }
                const line = element('p', '', empty ? 'No checks started yet. ' : '');
                if (!empty) line.append(element('strong', '', 'Not started yet: '), element('span', '', absent.join(', ') + '. '));
                if (pictureAvailable) line.append(route('Start one from All checks', 'cyber-security'));
                // Mockup match: beside the gauge card, the list is a side note inside it.
                const host = Array.from(grid.children).find(slot => slot.classList.contains('has-figure') && !slot.hidden);
                for (const slot of Array.from(grid.children)) Array.from(slot.children).filter(child => child.classList.contains('overview-check-aside')).forEach(child => child.remove());
                if (host && !empty) { const aside = element('aside', 'overview-check-aside'); aside.append(line); host.append(aside); }
                else missing.append(line);
            }
            function check(label, destination) {
                checks.set(label, 'loading');
                const slot = element('article', 'dashboard-panel overview-check');
                slot.hidden = true; grid.append(slot);
                return (result, open, controls) => {
                    if (!here()) return;
                    checks.set(label, result === null ? 'empty' : result ? 'saved' : 'loading');
                    slot.hidden = !result;
                    slot.replaceChildren();
                    slot.classList[result?.figure ? 'add' : 'remove']('has-figure');
                    if (result) {
                        // Mockup match (9 Dec): title on top, then the gauge (number inside), the notes and a
                        // small "View results →" button, and the "Not started yet" list as a side note.
                        const body = result.figure ? element('div', 'overview-check-body') : slot;
                        if (result.figure) {
                            result.figure.setAttribute('aria-hidden', 'true'); result.figure.removeAttribute('role');
                            slot.append(element('h3', '', label), result.figure, body);
                            body.append(element('strong', 'overview-headline visually-hidden', result.headline));
                        } else slot.append(element('h3', '', label), element('strong', 'overview-headline', result.headline));
                        // #1551: a plain verdict beside the score (NCSC check only).
                        if (result.band) body.append(element('span', 'score-band score-band-' + result.band.key, result.band.label));
                        if (result.note) body.append(element('p', '', result.note));
                        if (result.updatedAt) body.append(element('p', '', 'Saved ' + new Intl.DateTimeFormat('en-NZ',
                            { dateStyle: 'medium', timeZone: 'Pacific/Auckland' }).format(new Date(result.updatedAt))));
                        if (open) {
                            const action = link((result.link || 'View results') + (result.figure ? ' →' : ''), destination, open);
                            action.setAttribute('aria-label', (result.link || 'View results') + ' — ' + label);
                            body.append(action);
                        }
                        if (controls) { controls.remove(); body.append(controls); }
                    }
                    updateMissing();
                };
            }
            if (pictureAvailable) {
                const report = check('NCSC cyber security check', 'cyber-security');
                renderPicture({ report, priorities, link, showPriorities, editable: options.mountCyber?.canStartCheck && model.audience === 'IT manager' });
            }
            for (const item of available) {
                if (stateFor(item.key) !== 'ready') continue;
                const mounted = options.readinessMounts?.[item.key] ||
                    item.key === 'ai_governance' && options.mountAiGovernance ||
                    item.key === 'it_optimisation' && options.mountItOptimisation;
                if (!mounted) continue;
                const label = ({ ai_governance: 'AI use check', it_optimisation: 'IT review' })[item.key] || item.label;
                const report = check(label, item.route);
                options.readOverviewCheck(item).then(result => report(result, () => navigate(item.route, true)),
                    () => report({ headline: 'Saved result unavailable', link: 'Open check' }, () => navigate(item.route, true)));
            }
            for (const ref of registry.paidFrameworks.filter(ref => options.paidFrameworks?.some(row => registry.sameFramework(ref, row)))) {
                const report = check(ref.label, 'cyber-security'), host = options.paidHost(ref, here);
                overviewHosts.push(host);
                host.renderer('collection').then(factory => factory.summary(ref, host)).then(result => {
                    if (host.live()) report(result, () => navigate('cyber-security', true, undefined, { ref, assessmentId: result.assessmentId }));
                }).catch(() => { if (host.live()) report({ headline: 'Saved result unavailable', link: 'Open check' },
                    () => navigate('cyber-security', true, undefined, { ref })); });
            }
            if (!checks.size) missing.textContent = 'No checks are available in this view.';
            const help = panel('Want this done for you?');
            help.classList.add('overview-managed');
            const contact = element('a', 'dashboard-button', 'Talk to Managed IT →');
            contact.setAttribute('aria-label', 'Talk to Managed IT at No Fries');
            contact.href = '/contact.html?service=managed_it';
            help.append(element('p', '', 'Talk to No Fries about Managed IT.'), contact); main.append(help);
            if (model.summary.state === 'stale') main.append(panel('This snapshot needs a refresh',
                'These figures are historical. Reopen through the authenticated dashboard before relying on them.'));
        }
        function renderDemoGuide() {
            if (options.demoGuide !== true) return;
            const guide = panel('Start here', 'Take the assessment for this fictional business. The result already on screen is only an example.');
            const cyber = available.find(function (item) { return item.key === 'cyber_security' && stateFor(item.key) === 'ready'; });
            if (cyber) guide.append(button('Take the assessment', function () { navigate(cyber.route, true, undefined, START_NEW_ASSESSMENT); }));
            main.append(guide);
        }
        function renderOverview() {
            renderDemoGuide();
            const connectedPicture = pictureAvailable;
            if (connectedPicture) renderPicture();
            renderFrameworkOverview();
            if (model.summary.state === 'stale') {
                const notice = panel('This snapshot needs a refresh', 'These figures are historical. Reopen through the authenticated dashboard before relying on them.');
                notice.classList.add('dashboard-warning'); main.append(notice);
            }
            // The organisation picture replaces the metric cards; it shows only real attention items.
            if (connectedPicture && !model.summary.attention.length) return;
            const attention = panel('Needs attention', 'Named owners. Clear next steps.');
            attention.classList.add('dashboard-attention');
            if (!model.summary.attention.length) {
                attention.append(element('h3', '', 'Start your cyber check'), element('p', '', 'No assessment or improvement record has been shared with this view yet.'));
                const assessment = available.find(function (item) { return item.group === 'Assess' && stateFor(item.key) === 'ready'; });
                if (assessment) attention.append(button('View ' + assessment.label, function () { navigate(assessment.route, true); }));
                else attention.append(element('p', 'dashboard-muted', 'An organisation administrator can confirm your assessment scope.'));
            } else {
                const list = element('ol', 'dashboard-attention-list');
                model.summary.attention.forEach(function (item, index) {
                    const row = element('li', 'dashboard-attention-item');
                    const trigger = button(item.title, function () { openAttention(index); }, 'dashboard-record-link');
                    trigger.dataset.attention = String(index);
                    row.append(badge(item.priority + ' priority'), trigger,
                        element('p', 'dashboard-owner', item.owner + ' · ' + item.due), element('p', '', item.nextAction));
                    if (index > 2) row.classList.add('dashboard-extra-attention');
                    list.append(row);
                });
                attention.append(list);
                if (model.summary.attention.length > 3) attention.append(button('View all attention items', function (event) {
                    attention.classList.add('dashboard-show-all'); event.currentTarget.hidden = true;
                    const next = attention.querySelectorAll('[data-attention]')[3]; if (next) next.focus();
                }, 'dashboard-button dashboard-view-all'));
            }
            if (connectedPicture) { main.append(attention); return; }
            const posture = panel('The current picture', 'Separate measures, with their evidence.');
            const metrics = element('div', 'dashboard-metrics');
            Object.keys(metricLabels).forEach(function (kind) {
                const values = model.summary.metrics.filter(function (metric) { return metric.kind === kind; });
                if (!values.length) {
                    const card = element('article', 'dashboard-metric'); card.append(element('h3', '', metricLabels[kind]),
                        element('strong', 'dashboard-metric-value', 'Not assessed'), element('p', 'dashboard-muted', 'No figure is inferred from missing data.')); metrics.append(card);
                }
                values.forEach(function (metric) {
                    const card = element('article', 'dashboard-metric');
                    card.append(element('h3', '', metricLabels[kind]), element('strong', 'dashboard-metric-value', metric.value),
                        element('p', '', registry.pages.find(function (item) { return item.key === metric.module; }).label + ' · ' + metric.period),
                        element('p', 'dashboard-muted', metric.version + ' · ' + metric.revision),
                        element('p', 'dashboard-muted', metric.evidence), element('p', 'dashboard-muted', 'As at ' + metric.asAt.replace('T', ' ').replace('.000Z', ' UTC')));
                    metrics.append(card);
                });
            });
            posture.append(metrics);
            const grid = element('div', 'dashboard-overview-grid'); grid.append(attention, posture); main.append(grid);
        }
        function clearOverviewHosts() {
            for (const host of overviewHosts) host.destroy();
            overviewHosts = [];
        }
        function renderFrameworkOverview() {
            if (!options.paidFrameworks?.length || typeof options.paidHost !== 'function') return;
            for (const ref of registry.paidFrameworks.filter(ref => options.paidFrameworks.some(row => registry.sameFramework(ref, row)))) {
                const slot = element('div');
                main.append(slot);
                const host = options.paidHost(ref, () => active() && current.key === 'overview' && main.contains(slot));
                overviewHosts.push(host);
                host.renderer('collection').then(factory => {
                    if (host.live()) return factory.overview(slot, { ref, element, button, host,
                        open: assessmentId => navigate('cyber-security', true, undefined, { ref, assessmentId }) });
                }).catch(() => slot.replaceChildren());
            }
        }
        function renderPicture(summary, detailsId) {
            const childRoot = element('div', 'dashboard-picture-workspace'); main.append(childRoot);
            const cyber = available.find(function (item) { return item.key === 'cyber_security' && stateFor(item.key) === 'ready'; });
            const improvement = typeof options.mountImprovement === 'function' && available.find(function (item) {
                return item.key === 'improvement_plan' && stateFor(item.key) === 'ready';
            });
            let pictureChild = null;
            try {
                const result = options.mountPicture(childRoot, { generation: generation, summary, detailsId,
                    displayName: organisationName,
                    detailsGate: options.representativeDetails ? gated : undefined,
                    contactControl: contactSend ? function (reportGate, subject, gapLabel) { return (reportGate || gated)(() => contactControl(doc, 'results', contactSend, subject, gapLabel)); } : undefined,
                    openCyber: cyber ? function (assessmentId, intent) {
                        if (!active() || !pictureChild || child !== pictureChild) return Promise.resolve(false);
                        if (detailsId) return pictureChild.requestLeave(() => { render(assessmentId); main.querySelector('h1').focus(); });
                        // The first-use action opens the new-assessment step directly.
                        return navigate(cyber.route, true, undefined, assessmentId === undefined && intent && intent.startNew === true ? START_NEW_ASSESSMENT : assessmentId);
                    } : undefined,
                    openImprovement: improvement ? function (sourceAssessment) {
                        if (!active() || !pictureChild || child !== pictureChild) return Promise.resolve(false);
                        return navigate(improvement.route, true, undefined, undefined, sourceAssessment);
                    } : undefined });
                if (!result || typeof result.destroy !== 'function' || typeof result.requestLeave !== 'function') throw new Error('invalid_child');
                pictureChild = result; child = result;
            } catch (_) {
                childRoot.replaceChildren(); childRoot.append(panel('The organisation picture could not load', 'Reopen this view to retrieve your authorised saved assessment.'));
            }
        }
        function openAttention(index) {
            const item = model.summary.attention[index]; if (!item || disposed) return;
            clearOverviewHosts();
            if (child) { child.destroy(); child = null; }
            main.replaceChildren();
            const back = button('Back to Overview', function () {
                render(); const trigger = main.querySelector('[data-attention="' + index + '"]');
                if (trigger) { const panel = trigger.closest('.dashboard-attention'); if (panel) panel.classList.add('dashboard-show-all'); trigger.focus(); }
            }, 'dashboard-text-button');
            const title = element('h1', '', item.title); title.tabIndex = -1;
            const details = panel('Next action', item.nextAction);
            const facts = element('dl', 'dashboard-facts');
            [['Owner', item.owner], ['Due state', item.due], ['Priority', item.priority], ['Source', item.source]].forEach(function (pair) {
                facts.append(element('dt', '', pair[0]), element('dd', '', pair[1]));
            });
            const destination = available.find(function (entry) { return entry.key === item.module; });
            details.append(facts, routeLink(destination)); main.append(back, title, details); title.focus();
        }
        function renderCyber(initialAssessmentId) {
            const childRoot = element('div', 'dashboard-cyber-workspace'); main.append(childRoot);
            if (initialAssessmentId?.detailsId && pictureAvailable) {
                childRoot.remove(); renderPicture(null, initialAssessmentId.detailsId);
            } else if (initialAssessmentId?.ref && options.paidFrameworks?.some(row => registry.sameFramework(row, initialAssessmentId.ref))) {
                openFramework(childRoot, initialAssessmentId.ref, initialAssessmentId.assessmentId);
            } else if (initialAssessmentId === undefined && !validCyberLocation(cyberLocation) && (options.paidFrameworks ||
                typeof options.readToolCheckStatus === 'function' &&
                available.some(item => checkKeys.includes(item.key) && item.key !== 'cyber_security' && !menuState(item)))) {
                renderFrameworkPicker(childRoot);
            } else mountFreeCyber(childRoot, initialAssessmentId);
        }
        function backToFrameworkPicker() {
            function showPicker() {
                if (child) { child.destroy(); child = null; }
                cyberLocation = null;
                if (managedHistory && committedEntry) {
                    committedEntry.location = null;
                    win.history.replaceState(stateWith(committedEntry), '', committedEntry.hash);
                }
                navigate('cyber-security', true);
            }
            if (child) child.requestLeave(showPicker);
            else showPicker();
        }
        function appendFrameworkComparison(root) {
            const line = element('p', 'framework-compare-line', 'Want more depth? ');
            const link = element('a', '', 'Compare assessment options');
            link.href = '/dashboard#cyber-security';
            link.addEventListener('click', function (event) {
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button > 0) return;
                event.preventDefault();
                if (current.key === 'cyber_security') backToFrameworkPicker();
                else navigate('cyber-security', true);
            });
            line.append(link);
            root.append(line);
        }
        // Only offer routes backed by a card on this page. Examples never use saved answers.
        function jobChooser(actions, lockedHealth) {
            const jobs = [
                { key: 'nz_privacy', job: 'Brief an NZ privacy officer', title: 'NZ Privacy · Free',
                    sample: 'Privacy officer brief · Access and correction requests. Pass the request to the privacy officer and check the person’s identity before releasing information.',
                    next: 'Open NZ Privacy' },
                { key: 'essential_eight_ml1', job: 'Respond to an AU tender', title: 'Essential Eight ML1 · Free',
                    sample: 'ML1 gaps · Regular backups. Four of five answers are Yes. Restoring data, apps and settings together is still marked Not sure.',
                    next: 'Open Essential Eight ML1' },
                { key: 'nf-health-level-2-readiness', job: 'Review an NZ clinic', title: 'Health Level 2 readiness · Paid',
                    sample: 'Readiness report · Privileged account MFA is unverified. Check which admin accounts require multi-factor authentication and record a dated count.',
                    next: lockedHealth ? 'Show Health access options' : 'Open Health Level 2' }
            ].filter(item => actions.has(item.key));
            if (!jobs.length) return null;
            const chooser = element('div', 'check-job-chooser');
            const label = element('label', 'dashboard-field', 'Choose by job (optional)');
            const select = element('select');
            select.setAttribute('autocomplete', 'off');
            const reset = element('option', '', 'All checks');
            reset.value = '';
            select.append(reset);
            for (const item of jobs) {
                const option = element('option', '', item.job);
                option.value = item.key;
                select.append(option);
            }
            const result = element('div');
            result.setAttribute('aria-live', 'polite');
            result.setAttribute('aria-atomic', 'true');
            select.addEventListener('change', function () {
                const item = jobs.find(row => row.key === select.value);
                result.replaceChildren();
                if (!item) return;
                const sample = panel(item.title, 'Fictional example · ' + item.sample);
                sample.append(button(item.next, actions.get(item.key), 'dashboard-button dashboard-button-secondary'));
                result.append(sample);
            });
            label.append(select);
            chooser.append(label, result);
            return chooser;
        }
        function renderFrameworkPicker(root) {
            const jobActions = new Map();
            let lockedHealth = false;
            const heading = element('h2', '', 'Choose an assessment');
            const cards = element('div', 'dashboard-service-cards');
            root.replaceChildren(heading, cards);
            function checkCard(title, read, open, fallback, key, copy) {
                const card = panel(title, copy);
                const status = element('p', 'dashboard-muted', 'Checking saved progress…');
                const live = () => active() && main.contains(card);
                let state;
                const activate = () => { if (live()) open(state); };
                const action = button(fallback, activate);
                function label(text) {
                    action.textContent = text;
                    action.setAttribute('aria-label', text + ' — ' + title);
                }
                label(fallback);
                status.setAttribute('role', 'status');
                const guide = CHECK_GUIDES[key], symbol = key && checkSymbol(key);
                let ringSlot = null;
                if (guide) {
                    card.classList.add('check-hub-card');
                    if (symbol) card.prepend(symbol);
                    ringSlot = element('div', 'check-hub-progress');
                    const about = element('div', 'check-hub-about');
                    about.append(element('p', 'check-hub-purpose', guide[0]), element('p', 'check-hub-time', guide[1] + ' · Free'));
                    ringSlot.append(about);
                    card.append(status, ringSlot, action);
                } else card.append(status, action);
                const ring = percent => {
                    if (!ringSlot) return;
                    ringSlot.querySelectorAll('.check-hub-ring').forEach(node => node.remove());
                    const drawn = progressRing(percent); if (drawn) ringSlot.prepend(drawn);
                };
                const secondary = done => { if (guide) action.className = done ? 'dashboard-button' : 'dashboard-button dashboard-button-secondary'; };
                ring(0); secondary(false);
                cards.append(card);
                Promise.resolve().then(() => live() && read(live)).then(value => {
                    if (!live()) return;
                    if (!value) throw new Error();
                    state = value;
                    if (state.state === 'no-submission') {
                        status.textContent = 'No submitted result';
                    } else if (state.state === 'empty') {
                        status.textContent = 'Not started';
                        if (state.editable !== false) label('Start');
                    } else if (state.state === 'draft') {
                        status.textContent = 'In progress' + (Number.isInteger(state.answered) ?
                            ' · ' + state.answered + ' of ' + state.total : '');
                        if (Number.isInteger(state.answered) && state.total > 0) ring(state.answered / state.total * 100);
                        label('Continue');
                    } else if (state.state === 'done') {
                        const day = new Intl.DateTimeFormat('en-NZ', { day: 'numeric', month: 'short', timeZone: 'Pacific/Auckland' });
                        // Mockup match: a small red "Done" tag, then the result.
                        status.replaceChildren(element('span', 'check-hub-done', 'Done ' + day.format(new Date(state.date))));
                        card.querySelectorAll('.paid-plan-badge').forEach(node => node.remove());
                        if (state.result?.headline) status.append(element('span', '', ' ' + state.result.headline));
                        const percent = headlinePercent(state.result?.headline); if (percent !== null) ring(percent);
                        secondary(true); label('View results');
                    }
                }).catch(() => { if (live()) status.textContent = 'Saved progress unavailable'; });
                return activate;
            }
            checkCard('NCSC cyber security check', live => options.mountCyber.readCheckStatus(live), state => {
                const back = button('Back to assessment choices', backToFrameworkPicker, 'dashboard-text-button');
                const workspace = element('div');
                root.replaceChildren(back, workspace);
                mountFreeCyber(workspace, state?.id || (state?.state === 'empty' && state.editable ? START_NEW_ASSESSMENT : undefined));
                back.focus();
            }, 'Open NCSC check', 'cyber_security');
            for (const key of checkKeys) {
                if (key === 'cyber_security') continue;
                const item = available.find(page => page.key === key);
                if (!item) continue;
                const availability = menuState(item);
                if (availability) cards.append(panel(item.label, availability));
                else jobActions.set(key, checkCard(item.label, live => options.readToolCheckStatus(key, live),
                    () => navigate(item.route, true), 'Open check', key));
            }
            const examples = {
                'nf-nist-csf-2-0-core': { href: '/fictional-nist-example.html', label: 'View a fictional NIST CSF 2.0 example' },
                'nf-iso-27001-2022-readiness': { href: '/fictional-iso-example.html', label: 'View a fictional ISO 27001 example' }
            };
            const frameworks = options.paidFrameworks ? registry.paidFrameworks : [];
            const lockedRefs = frameworks.filter(ref => !options.paidFrameworks.some(row => registry.sameFramework(row, ref)));
            // Usability pass (Joel, 10 Dec 2026): locked checks share one panel with one pricing link and one Request access.
            let lockedPanel = null, lockedTiles = null;
            for (const ref of frameworks) {
                const included = !lockedRefs.includes(ref);
                if (included) {
                    // The check's current record: done with its date and result, in progress, or not started.
                    jobActions.set(ref.profileId, checkCard(ref.label, live => readFrameworkStatus(ref, live),
                        state => openFramework(root, ref, state?.id), 'Open ' + ref.label, undefined, ref.description));
                    // #1577: say the check came with the paid plan.
                    const added = cards.children[cards.children.length - 1];
                    // #1582: a finished check shows its result instead.
                    if (added) { const note = badge('Included with your paid plan'); note.classList.add('paid-plan-badge'); added.append(note); }
                } else {
                    if (!lockedPanel) {
                        lockedPanel = element('section', 'dashboard-panel dashboard-paid-checks');
                        lockedPanel.append(element('h2', '', 'Paid checks'));
                        lockedTiles = element('ul', 'dashboard-paid-check-tiles');
                        lockedPanel.append(lockedTiles);
                    }
                    const card = element('li', 'dashboard-paid-check-tile');
                    card.append(element('h3', '', ref.label), badge('Locked'), element('p', 'dashboard-muted', ref.description));
                    lockedTiles.append(card);
                    if (ref.profileId === 'nf-health-level-2-readiness') {
                        lockedHealth = true;
                        card.tabIndex = -1;
                        jobActions.set(ref.profileId, () => { if (active() && main.contains(card)) card.focus(); });
                    }
                    const preview = examples[ref.profileId];
                    if (preview) {
                        const example = element('a', 'dashboard-paid-check-example', preview.label);
                        example.href = preview.href;
                        const focusKey = ref.profileId === 'nf-nist-csf-2-0-core' ? 'nist' : 'iso';
                        example.id = 'framework-example-' + focusKey;
                        example.addEventListener('click', function (event) {
                            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button > 0 || !active()) return;
                            // Public UI identity only; each history entry keeps its own originating card.
                            win.history.replaceState(Object.assign({}, win.history.state, { nofriesExampleFocus: focusKey }), '');
                        });
                        card.append(example);
                    }
                }
            }
            const chooser = jobChooser(jobActions, lockedHealth);
            if (chooser) root.insertBefore(chooser, cards);
            if (lockedPanel) {
                const contact = element('a', 'dashboard-button dashboard-framework-contact', 'Request access');
                contact.href = '/contact.html?service=framework_readiness';
                if (options.openFrameworkEnquiry) contact.setAttribute('aria-haspopup', 'dialog');
                contact.addEventListener('click', function (event) {
                    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button > 0 ||
                        !active() || !main.contains(contact) || typeof options.openFrameworkEnquiry !== 'function') return;
                    if (options.openFrameworkEnquiry(contact, { bundle: lockedRefs.slice() }, 'monthly')) event.preventDefault();
                });
                const buy = element('div', 'dashboard-paid-checks-buy');
                const pricing = element('a', 'dashboard-access-price', 'See the monthly price per organisation');
                pricing.href = '/pricing.html#pricing-checks';
                buy.append(pricing, contact);
                lockedPanel.append(element('p', '', 'The same paid plan covers NIST CSF 2.0, ISO 27001, Health Level 2 and evidence file uploads.'), buy);
                cards.append(lockedPanel);
            }
        }
        // Reuses the Overview summary: the latest submitted record, else (when editable) the latest draft.
        function readFrameworkStatus(ref, live) {
            const host = options.paidHost(ref, live);
            overviewHosts.push(host);
            return host.renderer('collection').then(factory => live() && factory.summary(ref, host)).then(result => {
                if (result === null) return { state: host.editable ? 'empty' : 'no-submission', editable: host.editable };
                if (!result) return result;
                if (result.submitted) return { state: 'done', id: result.assessmentId, date: result.updatedAt, result: { headline: result.headline } };
                return { state: 'draft', id: result.assessmentId, answered: result.answered, total: result.total };
            });
        }
        function openFramework(root, ref, assessmentId) {
            const back = button('Back to assessment choices', backToFrameworkPicker, 'dashboard-text-button');
            const status = element('p', '', 'Opening assessment…'); status.setAttribute('role', 'status');
            root.replaceChildren(back, status); back.focus();
            let disposed = false, mounted = null;
            const host = options.paidHost(ref, () => !disposed);
            child = { destroy() {
                disposed = true; host.destroy();
                if (mounted) mounted.destroy();
                root.replaceChildren();
            }, requestLeave(commit) {
                if (mounted) return mounted.requestLeave(commit);
                commit(); return Promise.resolve(true);
            } };
            host.renderer('collection').then(factory => {
                if (host.live()) mounted = factory.mount(root, { ref, element, button, back, host, win, assessmentId });
            }).catch(() => {
                if (!disposed) status.textContent = 'This assessment is unavailable. Return to the assessment choices to try again.';
            });
        }
        function mountFreeCyber(childRoot, initialAssessmentId) {
            try {
                const board = available.find(item => item.key === 'board_reports');
                if (board && stateFor(board.key) === 'ready' && typeof options.mountBoardReports === 'function') {
                    childRoot.dataset.boardReportsRoute = board.route;
                }
                const presentation = { generation: generation, displayName: organisationName, detailsGate: options.representativeDetails ? gated : undefined };
                if (showFrameworkComparison) presentation.appendFrameworkComparison = appendFrameworkComparison;
                if (initialAssessmentId === undefined && validCyberLocation(cyberLocation)) {
                    presentation.initialAssessmentId = cyberLocation.assessmentId;
                    presentation.initialQuestionIndex = cyberLocation.questionIndex;
                }
                if (initialAssessmentId === START_NEW_ASSESSMENT) presentation.startNew = true;
                else if (initialAssessmentId !== undefined) presentation.initialAssessmentId = initialAssessmentId;
                const improvementReady = typeof options.mountImprovement === 'function' && available.find(function (item) {
                    return item.key === 'improvement_plan' && stateFor(item.key) === 'ready';
                });
                let mountedChild;
                if (pictureAvailable) presentation.openResultDetails = function (detailsId) {
                    if (active() && child === mountedChild) return mountedChild.requestLeave(() => {
                        render({ detailsId }); main.querySelector('h1').focus();
                    });
                };
                if (improvementReady) {
                    presentation.openImprovement = function (sourceAssessment) {
                        if (!active() || child !== mountedChild) return Promise.resolve(false);
                        return navigate(improvementReady.route, true, undefined, undefined, sourceAssessment);
                    };
                }
                presentation.onLocation = function (location) {
                    if (!active() || child !== mountedChild || !managedHistory || navigation || travelling || !committedEntry ||
                        location !== null && !validCyberLocation(location)) return;
                    const next = location ? { assessmentId: location.assessmentId, questionIndex: location.questionIndex } : null;
                    if (JSON.stringify(committedEntry.location || null) === JSON.stringify(next)) return;
                    pushEntry('cyber-security');
                    committedEntry.location = next;
                    win.history.replaceState(stateWith(committedEntry), '', committedEntry.hash);
                };
                const result = options.mountCyber(childRoot, presentation);
                if (!result || typeof result.destroy !== 'function' || typeof result.requestLeave !== 'function') throw new Error('invalid_child');
                mountedChild = result; child = result;
            } catch (error) {
                childRoot.replaceChildren();
                childRoot.append(element('p', '', 'The Cyber workspace could not load. Reopen it through your authenticated dashboard.'));
            }
        }
        function renderImprovement(sourceAssessment) {
            const childRoot = element('div', 'dashboard-improvement-workspace'); main.append(childRoot);
            try {
                const presentation = { generation: generation };
                if (sourceAssessment !== undefined) presentation.sourceAssessment = sourceAssessment;
                const result = options.mountImprovement(childRoot, presentation);
                if (!result || typeof result.destroy !== 'function' || typeof result.requestLeave !== 'function') throw new Error('invalid_child');
                child = result;
            } catch (_) {
                childRoot.replaceChildren();
                childRoot.append(element('p', '', 'The Improvement Plan could not load. Reopen it through your authenticated dashboard.'));
            }
        }
        // #1084: Evidence and Board Reports are read-only pages, so leaving them never needs a prompt.
        function renderTool(mountTool, name) {
            const childRoot = element('div', 'dashboard-tool-workspace'); main.append(childRoot);
            try {
                const result = mountTool(childRoot, {
                    generation: generation,
                    pageHeading: main.querySelector('h1'),
                    navigate: function (key) {
                        const target = available.find(function (item) { return item.key === key && stateFor(item.key) === 'ready'; });
                        if (target) navigate(target.route, true);
                    }
                });
                if (!result || typeof result.destroy !== 'function') throw new Error('invalid_child');
                child = { destroy: result.destroy, requestLeave: function (accept) { return accept(); } };
            } catch (_) {
                childRoot.replaceChildren();
                childRoot.append(element('p', '', name + ' could not load. Refresh the page to try again.'));
            }
        }
        function emptyIllustration(file) {
            const image = element('img', 'dashboard-empty-illustration');
            image.src = '/images/illustrations/' + file;
            image.alt = '';
            return image;
        }
        function renderModule(baselineToken) {
            const plan = current.key === 'improvement_plan';
            if (plan && options.demoGuide === true) {
                const section = panel('An improvement plan lists what to fix',
                    'After an assessment, the plan lists what to fix. You can give each item an owner and a due date. This demo keeps everything in your browser and does not build that plan. Create an account to make one from your own result and keep it.');
                const account = element('a', 'dashboard-button', 'Create an account');
                account.setAttribute('href', '/login?intent=create');
                section.append(account);
                const home = available.find(function (item) { return item.key === 'overview'; });
                if (home) section.append(button('Return to Overview', function () { navigate(home.route, true); }));
                main.append(section);
                return;
            }
            const cyber = available.find(function (item) { return item.key === 'cyber_security' && stateFor(item.key) === 'ready'; });
            const home = available.find(function (item) { return item.key === 'overview'; });
            if (!plan) {
                const section = panel('This workspace is not open yet.', 'For now, use the parts of the dashboard that are available.');
                if (current.key === 'evidence') section.prepend(emptyIllustration('evidence-empty.webp'));
                if (cyber) section.append(button('Review saved assessment', function () { navigate(cyber.route, true); }));
                if (home) section.append(button('Return to Overview', function () { navigate(home.route, true); }));
                main.append(section);
                return;
            }
            const section = panel('Your improvement plan appears after you submit your first assessment.',
                cyber && typeof options.readBaseline === 'function' ? 'Checking your saved assessments…'
                    : cyber ? 'Submit an assessment in All checks. This page does not list gaps until then.'
                    : 'For now, use the parts of the dashboard that are available.');
            function homeButton() {
                if (home) section.append(button('Return to Overview', function () { navigate(home.route, true); }));
            }
            if (cyber && typeof options.readBaseline === 'function') {
                const token = baselineToken;
                Promise.resolve().then(function () { return options.readBaseline(); }).then(function (baseline) {
                    if (!active() || token !== planBaselineToken || current.key !== 'improvement_plan') return;
                    const title = section.querySelector('h2');
                    const copy = section.querySelector('p');
                    if (baseline && baseline.submittedId) {
                        title.textContent = 'Review the gaps in your submitted assessment';
                        copy.textContent = 'Your improvement plan will be built from a submitted baseline. Open the results to see the gaps.';
                        section.append(button('Review gaps in your results', function () { navigate(cyber.route, true, undefined, baseline.submittedId); }));
                    } else if (baseline && baseline.complete === false) {
                        title.textContent = 'Your improvement plan appears after you submit your first assessment';
                        copy.textContent = 'We could not check every saved assessment from here. Open All checks to see a submitted result or continue a draft.';
                        section.append(button('Open All checks', function () { navigate(cyber.route, true); }));
                    } else if (baseline && baseline.draftId) {
                        section.prepend(emptyIllustration('plan-empty.webp'));
                        title.textContent = 'Your improvement plan appears after you submit your first assessment';
                        copy.textContent = 'You have a draft assessment. Submit it to create your baseline. This page does not list gaps yet.';
                        section.append(button('Continue your draft', function () { navigate(cyber.route, true, undefined, baseline.draftId); }));
                    } else {
                        section.prepend(emptyIllustration('plan-empty.webp'));
                        copy.textContent = 'There is no submitted assessment yet. Start one in All checks, then come back here after you submit it.';
                        section.append(button('Open assessment', function () { navigate(cyber.route, true); }));
                    }
                    homeButton();
                }, function () {
                    if (!active() || token !== planBaselineToken || current.key !== 'improvement_plan') return;
                    const copy = section.querySelector('p');
                    if (copy) copy.textContent = 'We could not check your saved assessments just now. Open All checks to continue a draft or read a submitted result.';
                    section.append(button('Open All checks', function () { navigate(cyber.route, true); }));
                    homeButton();
                });
            } else {
                section.prepend(emptyIllustration('plan-empty.webp'));
                if (cyber) section.append(button('Open assessment', function () { navigate(cyber.route, true); }));
                homeButton();
            }
            main.append(section);
        }
        function renderServices() {
            // A consultant sees only the selected client's existing projection, not a cross-client roll-up.
            // The directory cannot attest to service delivery; no extra reads or inferred "live" states.
            let catalogue = main;
            if (clientName) {
                const overview = panel('Client service overview');
                overview.append(element('p', '', 'Dashboard plan: ' + planName()));
                const included = model.services.filter(function (service) { return service.state !== 'not_included'; });
                if (included.length) {
                    const list = element('ul', 'dashboard-help-list');
                    included.forEach(function (service) {
                        const item = registry.services.find(function (entry) { return entry.key === service.key; });
                        const row = element('li', 'dashboard-help-item');
                        row.append(element('h3', '', item.label), badge(serviceStates[service.state]));
                        list.append(row);
                    });
                    overview.append(list, element('p', 'dashboard-muted', 'Setup status does not confirm a service is running.'));
                } else {
                    overview.append(element('p', '', model.services.length ? 'No services are marked as included.' : 'No service status was reported.'));
                }
                catalogue = element('details', 'dashboard-panel');
                catalogue.append(element('summary', '', 'Service catalogue and enquiries'));
                closeOnEscape(catalogue);
                main.append(overview, catalogue);
            } else {
                main.append(element('p', 'dashboard-intro', 'What is included, what needs setup and what can be scoped separately?'));
                const subscription = panel('Your plan: ' + planName(), 'Your dashboard subscription does not automatically include monitoring, support or advisory services.');
                subscription.classList.add('dashboard-subscription-panel'); main.append(subscription);
            }
            // Four everyday services a client can ask No Fries to run, each one click
            // from here. The topics are existing service keys, so a request uses the
            // same consent and daily limit as every other Services request.
            const help = panel('No Fries can run it for you', 'Pick only what you need. No big IT contract: No Fries uses its own tools to manage the gaps you choose, remotely, and confirms the price before anything starts.');
            help.classList.add('dashboard-help-panel');
            const helpList = element('ul', 'dashboard-help-list');
            QUICK_REQUESTS.forEach(function (row) {
                const item = element('li', 'dashboard-help-item');
                item.append(element('h3', '', row.title), element('p', 'dashboard-muted', row.copy));
                if (contactSend) {
                    item.append(gated(function () {
                        const control = contactControl(doc, row.key, contactSend, row.title, 'Request ' + row.short);
                        const ask = control.querySelector('button');
                        if (ask) ask.setAttribute('aria-label', 'Request ' + row.title);
                        return control;
                    }));
                } else {
                    item.append(gated(function () {
                        const ask = element('a', 'dashboard-button dashboard-button-secondary', 'Request ' + row.short);
                        ask.href = '/contact.html?service=' + encodeURIComponent(row.key);
                        ask.setAttribute('aria-label', 'Request ' + row.title);
                        return ask;
                    }));
                }
                helpList.append(item);
            });
            help.append(helpList, element('p', 'dashboard-muted', contactSend
                ? 'Each request asks No Fries to contact you by email. Nothing is installed or charged until you agree the scope and price.'
                : 'Opens the contact form with this service named. Nothing is sent until you send the form.'));
            catalogue.append(help);
            // The standing offer, with its public price. #1582: a signed-in request stays in the dashboard as a
            // Managed IT contact request, otherwise the public form opens with Managed IT named.
            const offer = panel('Managed IT · from NZ$39 + GST per user / month', 'No Fries runs your computers, security and support, and fixes the gaps in your assessment with you.');
            offer.classList.add('dashboard-offer-panel');
            const pricingLink = element('a', '', 'See pricing and what’s included');
            pricingLink.href = '/pricing#pricing-managed-it';
            // #657: public links are not behind the details gate; a request that shares details is.
            const offerActions = element('div');
            if (contactSend) {
                const request = element('div', 'dashboard-offer-request');
                request.append(gated(() => contactControl(doc, 'managed_it_core', contactSend, undefined, 'Ask about Managed IT')));
                offerActions.append(request, pricingLink);
                offer.append(offerActions, element('p', 'dashboard-muted', 'Asks No Fries to contact you by email. Nothing is installed or charged until you agree the scope and price.'));
            } else {
                const offerLink = element('a', 'dashboard-button', 'Ask about Managed IT');
                offerLink.href = '/contact.html?service=managed_it';
                offerActions.append(offerLink, pricingLink);
                offer.append(offerActions, element('p', 'dashboard-muted', 'Opens the contact form with this service named. Nothing is sent until you send the form.'));
            }
            catalogue.append(offer);
            const cards = element('div', 'dashboard-service-cards');
            model.services.forEach(function (service) {
                const item = registry.services.find(function (entry) { return entry.key === service.key; });
                const card = panel(item.label, item.description);
                card.append(badge(serviceStates[service.state]));
                const detail = element('div', 'dashboard-service-detail'); detail.hidden = true;
                detail.append(element('p', '', service.state === 'not_included'
                    ? 'Next step: agree the organisation, coverage, deliverables, term and commercial scope with No Fries.'
                    : service.state === 'disabled'
                    ? 'This included service is not available yet. Contact No Fries if you need it.'
                    : 'Next step: verify the agreed assignment, coverage and any required provider connection before activation.'),
                    element('p', 'dashboard-muted', 'This is information only. No request, purchase, assignment or activation has been submitted.'));
                // A plain link to the public contact form with this service named.
                // Nothing is sent from the dashboard, and the form does not include assessment answers.
                const ask = element('a', 'dashboard-button', 'Ask No Fries about this service');
                ask.href = '/contact.html?service=' + encodeURIComponent(item.key);
                detail.append(gated(() => ask), element('p', 'dashboard-muted', 'Opens the contact form with this service named. Nothing is sent until you send the form.'));
                const control = button(service.state === 'not_included' ? 'How to scope this service'
                    : service.state === 'disabled' ? 'About availability' : 'What is needed for setup', function () {
                    detail.hidden = !detail.hidden; control.setAttribute('aria-expanded', String(!detail.hidden));
                }, 'dashboard-text-button');
                control.setAttribute('aria-expanded', 'false');
                detail.id = 'dashboard-service-' + item.key; control.setAttribute('aria-controls', detail.id);
                card.append(control, detail);
                if (contactSend) card.append(gated(() => contactControl(doc, item.key, contactSend, item.label)));
                cards.append(card);
            });
            catalogue.append(cards);
        }
        function handleLocation(eventType) {
            if (!active()) return;
            if (win.location.hash === '#organisations' && typeof options.onOpenOrganisations === 'function') {
                // The organisation chooser belongs to the authenticated host,
                // not the module registry. Restore this view while its normal
                // unsaved-work guard decides whether navigation can proceed.
                if (managedHistory && committedEntry) {
                    let entry = readEntry();
                    if (!entry && eventType === 'hashchange' && observedEntry) {
                        entry = makeEntry(current.route, observedEntry.position + 1, win.location.hash);
                        win.history.replaceState(stateWith(entry), '', win.location.hash);
                    }
                    if (entry) {
                        observedEntry = entry;
                        travelTo(committedEntry).then(function (arrived) {
                            if (arrived && active()) options.onOpenOrganisations();
                        });
                        return;
                    }
                    managedHistory = false; observedEntry = null; committedEntry = null;
                }
                win.history.replaceState(null, '', '#' + current.route);
                options.onOpenOrganisations();
                return;
            }
            if (unmanagedBoundaryHash !== null && win.location.hash === unmanagedBoundaryHash) { unmanagedBoundaryHash = null; return; }
            unmanagedBoundaryHash = null;
            if (!managedHistory) { navigate(win.location.hash, false); main.querySelector('h1').focus(); return; }
            let entry = readEntry();
            if (!entry && eventType === 'hashchange' && observedEntry) {
                const target = resolveRoute(win.location.hash) || first;
                entry = makeEntry(target.route, observedEntry.position + 1, win.location.hash);
                win.history.replaceState(stateWith(entry), '', win.location.hash);
            }
            if (!entry) {
                // A pre-mount/foreign history entry has no trusted position.
                // This is an unmanaged boundary, never a guessed go() delta.
                if (travelling) { travelling.resolve(false); travelling = null; }
                if (navigation) { navigation.resolve(false); navigation = null; }
                if (child) { child.destroy(); child = null; }
                managedHistory = false; observedEntry = null; committedEntry = null;
                unmanagedBoundaryHash = win.location.hash;
                commitNavigation(win.location.hash, false, true);
                return;
            }
            observedEntry = entry;
            if (travelling) {
                const trip = travelling;
                if (entry.id === trip.entry.id) { travelling = null; trip.resolve(true); }
                else if (trip.entry.position === entry.position) { travelling = null; trip.resolve(false); }
                else if (trip.issuedFrom !== entry.id) { trip.issuedFrom = entry.id; win.history.go(trip.entry.position - entry.position); }
                return;
            }
            if (navigation) {
                if (committedEntry && entry.id !== committedEntry.id) travelTo(committedEntry);
                return;
            }
            if (committedEntry && entry.id === committedEntry.id) return;
            if (current.key === 'cyber_security' && entry.route === 'cyber-security' && validCyberLocation(entry.location) &&
                child && typeof child.showQuestion === 'function' && child.showQuestion(entry.location)) {
                committedEntry = entry;
                return;
            }
            navigate(entry.route, false, entry);
        }
        function locationChanged(event) {
            if (!managedHistory) { handleLocation(event && event.type || 'hashchange'); return; }
            const type = event && event.type || 'hashchange';
            if (type === 'popstate' || !queuedEvent) queuedEvent = type;
            if (eventQueued) return;
            eventQueued = true;
            Promise.resolve().then(function () {
                const eventType = queuedEvent; eventQueued = false; queuedEvent = null;
                if (active()) handleLocation(eventType);
            });
        }
        const controller = { informationRead: informationRead, navigate: function (route) { return navigate(route, true); }, requestLeave: function (commit) {
            if (disposed) return Promise.resolve(false);
            if (child) return child.requestLeave(commit);
            if (typeof commit === 'function') commit();
            return Promise.resolve(true);
        }, destroy: function () {
            if (disposed) return;
            disposed = true;
            clearOverviewHosts();
            if (child) { child.destroy(); child = null; }
            if (navigation) { navigation.resolve(false); navigation = null; }
            if (travelling) { travelling.resolve(false); travelling = null; }
            historyEntries.clear();
            if (pagesSheet?.open) pagesSheet.close();
            if (win) { win.removeEventListener('hashchange', locationChanged); win.removeEventListener('popstate', locationChanged); }
            if (doc) doc.title = previousTitle || '';
            if (mounted.get(root) === controller) { root.replaceChildren(); mounted.delete(root); }
        } };
        initialise(); tagInitial();
        if (win) { win.addEventListener('hashchange', locationChanged); win.addEventListener('popstate', locationChanged); }
        mounted.set(root, controller); return controller;
    }

    function validate(input) {
        // Copy only a JSON display snapshot; no executable callbacks or DOM input.
        const model = JSON.parse(JSON.stringify(input));
        if (!model || model.schemaVersion !== 1 || !model.context || !safeText(model.context.organisationId) ||
            !safeText(model.context.displayName) || !['IT manager', 'Executive / board', 'Scoped advisor'].includes(model.audience) ||
            !['Score', 'Govern'].includes(model.subscription) || model.admissionGranted !== false || model.providerAccessGranted !== false ||
            !canonicalInstant(model.generatedAt) || !Array.isArray(model.modules) || !model.modules.length ||
            !Array.isArray(model.services) || !model.summary || !['empty', 'current', 'stale'].includes(model.summary.state)) throw new Error('invalid');
        // Old display payloads have no per-user title. Audience remains a
        // permission-derived classification, never a fallback job title.
        if (!Object.prototype.hasOwnProperty.call(model, 'currentUser')) model.currentUser = { jobTitle: null };
        if (!model.currentUser || typeof model.currentUser !== 'object' || Array.isArray(model.currentUser) ||
            Object.keys(model.currentUser).length !== 1 || !Object.prototype.hasOwnProperty.call(model.currentUser, 'jobTitle') ||
            model.currentUser.jobTitle !== null && !safeJobTitle(model.currentUser.jobTitle)) throw new Error('invalid');
        const keys = model.modules.map(function (item) {
            if (!registry.pages.some(function (entry) { return entry.key === item.key; }) ||
                !moduleStates.includes(item.state)) throw new Error('invalid');
            return item.key;
        });
        if (new Set(keys).size !== keys.length) throw new Error('invalid');
        function readable(key) { return model.modules.some(function (item) { return item.key === key && item.state !== 'disabled'; }); }
        const services = new Set();
        model.services.forEach(function (item) {
            if (!readable('services') || !registry.services.some(function (entry) { return entry.key === item.key; }) ||
                !Object.prototype.hasOwnProperty.call(serviceStates, item.state) || item.operational !== false || services.has(item.key)) throw new Error('invalid');
            services.add(item.key);
        });
        if (!Array.isArray(model.summary.attention) || !Array.isArray(model.summary.metrics) ||
            (!readable('overview') && (model.summary.attention.length || model.summary.metrics.length))) throw new Error('invalid');
        model.summary.attention.forEach(function (item) {
            if (!readable(item.module) || !['title', 'owner', 'due', 'source', 'nextAction'].every(function (key) { return safeText(item[key]); }) ||
                !['High', 'Medium', 'Low', 'Unrated'].includes(item.priority)) throw new Error('invalid');
        });
        model.summary.metrics.forEach(function (item) {
            if (!readable(item.module) || !Object.prototype.hasOwnProperty.call(metricLabels, item.kind) ||
                !['value', 'period', 'version', 'revision', 'evidence'].every(function (key) { return safeText(item[key]); }) ||
                !canonicalInstant(item.asAt) || Date.parse(item.asAt) > Date.parse(model.generatedAt)) throw new Error('invalid');
        });
        return model;
    }
    function safeText(value) { return typeof value === 'string' && !!value.trim() && value.length <= 500 && !/[\u0000-\u001f\u007f]/.test(value); }
    function safeJobTitle(value) { return typeof value === 'string' && !!value && value.length <= 120 &&
        value === value.trim().normalize('NFC') && !/[\u0000-\u001f\u007f-\u009f<>]/u.test(value); }
    function canonicalInstant(value) {
        return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
            Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
    }
    function showState(root, state) {
        if (mounted.has(root)) mounted.get(root).destroy();
        root.replaceChildren(); root.classList.add('nofries-dashboard');
        const doc = root.ownerDocument;
        const panel = doc.createElement('section'); panel.className = 'dashboard-status-panel'; panel.setAttribute('role', 'status');
        const heading = doc.createElement('h1');
        heading.textContent = state === 'loading' ? 'Loading your dashboard' : state === 'error' ? 'The dashboard could not load' : 'This dashboard is not available';
        const copy = doc.createElement('p'); copy.textContent = state === 'loading' ? 'Checking the latest authorised organisation context.'
            : 'No organisation records are shown. Reopen the dashboard through your authenticated organisation context.';
        panel.append(heading, copy); root.append(panel);
        let disposed = false;
        const controller = { destroy: function () {
            if (disposed) return;
            disposed = true;
            if (mounted.get(root) === controller) { root.replaceChildren(); mounted.delete(root); }
        } };
        mounted.set(root, controller); return controller;
    }
    return Object.freeze({ mount: mount, showState: showState, validate: validate, contactControl: contactControl, detailsGate: detailsGate, reportDetails: reportDetails });
}));
