// A missing URL is never a dashboard route or a command. Only read the
// current selection. Links leave this document through /dashboard.
(function () {
    'use strict';
    if (!document.body || document.body.dataset.page !== 'public-error' || typeof fetch !== 'function') return;
    let revision = 0, expiry, original, controller, assets;
    const byId = id => document.getElementById(id);
    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    }
    function link(href, text, className) {
        const node = element('a', className, text);
        node.href = href;
        return node;
    }
    async function read(path, headers) {
        const response = await fetch(path, { credentials: 'same-origin', mode: 'same-origin', cache: 'no-store',
            redirect: 'error', headers: { Accept: 'application/json', ...headers } });
        if (response.status !== 200 || response.redirected ||
            !/^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type') || '')) throw new Error();
        return response.json();
    }
    async function session() {
        const value = await read('/api/dashboard/session', { 'X-NoFries-Dashboard-Capabilities': 'work-queue-v1 account-label-v1' });
        if (value?.schemaVersion !== 1 || value.authenticated !== true ||
            !['operator_dashboard', 'customer'].includes(value.purpose) ||
            typeof value.generation !== 'string' || !/^[0-9a-f]{64}$/.test(value.generation) ||
            value.selectedBindingId !== null && (typeof value.selectedBindingId !== 'string' ||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.selectedBindingId)) ||
            value.accountType !== undefined && (value.purpose !== 'customer' || !['consultant', 'company'].includes(value.accountType)) ||
            value.accountLabel !== undefined && (value.purpose !== 'customer' || typeof value.accountLabel !== 'string' ||
                !value.accountLabel.trim() || value.accountLabel.length > 254 || /[\u0000-\u001f\u007f-\u009f]/u.test(value.accountLabel)) ||
            value.workQueueAvailable !== undefined && (value.accountType !== 'consultant' || value.workQueueAvailable !== true) ||
            !(Date.parse(value.expiresAt) > Date.now()) || new Date(value.expiresAt).toISOString() !== value.expiresAt) throw new Error();
        return value;
    }
    function asset(tag, id, path) {
        return new Promise((resolve, reject) => {
            const integrity = byId(id)?.content;
            if (!/^sha256-[A-Za-z0-9+/]{43}=$/.test(integrity || '')) return reject();
            const url = path + '?v=' + integrity.slice(7, -1).replace(/\+/g, '-').replace(/\//g, '_');
            const node = element(tag);
            node.integrity = integrity;
            node.crossOrigin = 'anonymous';
            if (tag === 'script') node.src = url;
            else { node.rel = 'stylesheet'; node.href = url; }
            node.onload = resolve;
            node.onerror = reject;
            document.head.append(node);
        });
    }
    function errorView() {
        const section = element('section');
        const missing = !!document.querySelector('a[href^="/report.html#kind=bug"]');
        const receipt = byId('errorSupportReference')?.content;
        const logged = /^NF-[A-F0-9]{16}$/.test(receipt || '');
        const reference = logged ? receipt : window.newReportReference();
        const code = missing ? 'page_not_found' : 'website_request_unavailable';
        const report = '/report.html#kind=error&screen=website&step=load&code=' + code +
            (logged ? '&reference=' : '&reportReference=') + reference;
        const back = link('/dashboard', 'Back to your dashboard', 'dashboard-button');
        back.id = 'errorBackToDashboard';
        const actions = element('p');
        actions.append(back);
        const number = element('p', 'dashboard-muted', logged ? 'Support reference ' : 'Report reference ');
        number.append(element('span', 'dashboard-error-reference', reference));
        section.append(element('h1', '', document.querySelector('main h1').textContent), number,
            actions, link(report, missing ? 'Report a broken link' : 'Report this problem', 'panel-link'));
        return section;
    }
    function show(value, model) {
        const header = element('header', 'site-header shell');
        header.append(document.querySelector('.brand').cloneNode(true));
        const entry = element('div', 'shell'); entry.id = 'dashboardEntry';
        const panel = element('div'); panel.id = 'dashboardStatusPanel';
        const menu = element('div', 'dashboard-account-menu'); menu.id = 'dashboardAccountMenu';
        const account = link(value.purpose === 'customer' ? '/dashboard#settings' : '/dashboard', 'Account');
        account.id = 'dashboardAccountToggle';
        if (value.accountLabel) {
            const identity = element('span', 'dashboard-account-identity', value.accountLabel);
            identity.dir = 'auto';
            menu.append(identity);
            account.setAttribute('aria-label', 'Account, ' + value.accountLabel);
        }
        menu.append(account); panel.append(menu);
        if (value.accountType === 'consultant') {
            const nav = element('nav', 'consultant-navigation');
            nav.setAttribute('aria-label', 'Consultant Dashboard');
            nav.append(link('/dashboard#organisations', 'Organisations', 'panel-link'));
            if (value.workQueueAvailable) nav.append(link('/dashboard#work-queue', 'Work queue', 'panel-link'));
            panel.append(nav);
        }
        const app = element('div'); app.id = 'dashboardApp';
        const view = errorView();
        if (model) controller = window.NoFriesDashboard.mount(app, model, { errorView: view });
        else {
            // No selected organisation, or its read failed. Keep account
            // navigation without asserting any client or module access.
            const main = element('main', 'dashboard-main');
            main.append(view); app.className = 'nofries-dashboard'; app.append(main);
        }
        entry.append(panel, app);
        document.body.dataset.page = 'operator-dashboard';
        document.body.dataset.dashboardState = 'ready';
        document.body.replaceChildren(header, entry);
    }
    function reset() {
        revision++;
        clearTimeout(expiry);
        controller?.destroy();
        controller = null;
        if (original) {
            document.body.replaceWith(original);
            original = null;
        }
    }
    async function open(current) {
        const value = await session();
        if (current !== revision) return;
        original = document.body.cloneNode(true);
        expiry = setTimeout(reset, Math.min(2147483647, Date.parse(value.expiresAt) - Date.now()));
        // Keep the signed-in recovery action while the protected UI loads.
        document.querySelectorAll('a[href^="/login"]').forEach(function (link) {
            link.hidden = true;
            const before = link.previousSibling;
            if (before && before.nodeType === 3 && before.nodeValue.trim() === '·') before.nodeValue = '';
        });
        byId('errorBackToDashboard').className = 'button';
        byId('errorSignedIn').hidden = false;
        byId('errorReturnHome').hidden = true;
        const nav = document.querySelector('nav[aria-label="Main navigation"]');
        nav.setAttribute('aria-label', 'Dashboard navigation');
        nav.replaceChildren(link('/dashboard', 'Your dashboard'), link('/contact.html', 'Contact'));

        assets ||= Promise.all([asset('script', 'dashboardApplicationIntegrity', '/api/dashboard/app.js'),
            asset('link', 'dashboardStyleIntegrity', '/api/dashboard/dashboard.css')]);
        const projection = value.selectedBindingId === null ? null :
            read('/api/dashboard/bootstrap', { 'X-NoFries-Dashboard-Generation': value.generation }).catch(() => null);
        // If a protected asset is unavailable, keep the public recovery
        // controls above. Never mount client information without both pins.
        const [ready, model] = await Promise.all([assets.catch(() => null), projection]);
        if (current !== revision) return;
        const fresh = await session();
        if (current !== revision) return;
        if (Date.parse(fresh.expiresAt) < Date.parse(value.expiresAt)) {
            clearTimeout(expiry);
            expiry = setTimeout(reset, Math.min(2147483647, Date.parse(fresh.expiresAt) - Date.now()));
        }
        if (!['purpose', 'generation', 'selectedBindingId', 'accountType', 'accountLabel', 'workQueueAvailable']
            .every(key => value[key] === fresh[key])) return reset();
        if (!ready) {
            const section = errorView();
            section.querySelector('#errorBackToDashboard').className = 'button';
            document.querySelector('main article').replaceChildren(section);
            return;
        }
        show(fresh, model && window.NoFriesDashboard.validate(model));
    }
    function refresh() {
        reset();
        if (document.hidden) return;
        const current = revision;
        open(current).catch(() => { if (revision === current) reset(); });
    }
    window.addEventListener('pagehide', reset);
    window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
    document.addEventListener('visibilitychange', refresh);
    refresh();
}());
