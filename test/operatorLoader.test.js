const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const loaderSource = fs.readFileSync(path.join(root, 'js', 'operator-loader.js'), 'utf8');
const operatorSource = fs.readFileSync(
    path.join(root, 'api', 'shared', 'protectedAssets', 'operator.js'),
    'utf8'
);
const salesSource = fs.readFileSync(
    path.join(root, 'api', 'shared', 'protectedAssets', 'mssp.js'),
    'utf8'
);

function flushAsyncWork() {
    return new Promise((resolve) => setImmediate(resolve));
}

function jsonResponse(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body
    };
}

function createHarness(fetchImpl, search = '') {
    const loadingStatus = {
        textContent: '',
        append: jest.fn()
    };
    const classes = new Set(['operator-loading']);
    const appendedScripts = [];
    const document = {
        body: {
            dataset: { page: 'operator' },
            classList: {
                remove(value) { classes.delete(value); }
            }
        },
        head: {
            append: jest.fn((script) => appendedScripts.push(script))
        },
        getElementById(id) {
            return id === 'loadingStatus' ? loadingStatus : null;
        },
        createElement(tagName) {
            return { tagName: String(tagName).toUpperCase() };
        }
    };
    const window = {
        clearTimeout: jest.fn(),
        location: { replace: jest.fn(), search },
        setTimeout: jest.fn(() => 1)
    };

    vm.runInNewContext(loaderSource, {
        AbortController,
        document,
        fetch: fetchImpl,
        window
    });

    return {
        appendedScripts,
        classes,
        document,
        loadingStatus,
        window
    };
}

describe('operator session loader', () => {
    test('redirects a signed-out session without loading the protected application', async () => {
        const fetchImpl = jest.fn(async () => jsonResponse(401, {
            authenticated: false,
            code: 'authentication_required'
        }));
        const harness = createHarness(fetchImpl);

        await flushAsyncWork();
        await flushAsyncWork();

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl).toHaveBeenCalledWith('/api/auth/session', expect.objectContaining({
            credentials: 'same-origin',
            cache: 'no-store'
        }));
        expect(harness.window.location.replace).toHaveBeenCalledWith(
            '/api/auth/login?returnTo=%2Foperator'
        );
        expect(harness.document.head.append).not.toHaveBeenCalled();
        expect(harness.appendedScripts).toHaveLength(0);
    });

    test('opens the admin portal after session verification without loading the retired work console', async () => {
        const fetchImpl = jest.fn(async () => jsonResponse(200, {
            authenticated: true,
            expiresAt: '2026-08-23T05:00:00.000Z'
        }));
        const harness = createHarness(fetchImpl);

        await flushAsyncWork();
        await flushAsyncWork();

        expect(harness.window.location.replace).not.toHaveBeenCalled();
        expect(harness.document.head.append).not.toHaveBeenCalled();
        expect(harness.appendedScripts).toHaveLength(0);
        expect(harness.classes.has('operator-loading')).toBe(false);
    });

    test('a failed sign-in start shows a retry screen instead of looping back into sign-in', async () => {
        const fetchImpl = jest.fn();
        const harness = createHarness(fetchImpl, '?signin=retry');

        await flushAsyncWork();

        expect(fetchImpl).not.toHaveBeenCalled();
        expect(harness.window.location.replace).not.toHaveBeenCalled();
        expect(harness.loadingStatus.textContent).toContain('Staff sign-in could not start');
        expect(harness.classes.has('operator-loading')).toBe(false);
        expect(harness.appendedScripts).toHaveLength(0);
    });

    test('a session check that times out or fails on the network explains itself', async () => {
        const fetchImpl = jest.fn(async () => { throw new Error('The user aborted a request.'); });
        const harness = createHarness(fetchImpl);

        await flushAsyncWork();
        await flushAsyncWork();

        expect(harness.loadingStatus.textContent).toBe('Your session could not be checked in time. Nothing was changed.');
        expect(harness.window.location.replace).not.toHaveBeenCalled();
        expect(harness.appendedScripts).toHaveLength(0);
    });

    test('contains no legacy Static Web Apps authentication route', () => {
        expect(loaderSource).not.toContain('/.auth/');
    });
});

describe('protected application session-expiry recovery', () => {
    test('operator API requests redirect a mid-session 401 to same-domain sign-in', () => {
        expect(operatorSource).toMatch(
            /if \(response\.status === 401\) \{[\s\S]{0,320}window\.location\.replace\('\/api\/auth\/login\?returnTo=%2Foperator'\)/
        );
    });

    test('sales API requests redirect a mid-session 401 to same-domain sign-in', () => {
        expect(salesSource).toMatch(
            /if \(response\.status === 401\) \{[\s\S]{0,320}window\.location\.assign\('\/api\/auth\/login\?returnTo=%2Fscoping'\)/
        );
    });
});

describe('admin portal shell', () => {
    test('shows the overview and only the menu links and tool section for panels that are on', async () => {
        const node = (hidden = true) => ({ hidden, textContent: '', append() {} });
        const links = Object.fromEntries(['#accountListPanel', '#accountLookupPanel', '#accountToolsPanel', '#contactRequestsPanel']
            .map(href => [href, node(false)]));
        const nodes = { loadingStatus: node(false), loadingPanel: node(false), adminOverview: node(true),
            accountListPanel: node(false), accountLookupPanel: node(false), contactRequestsPanel: node(true),
            accountToolsPanel: node(true), accountActionsPanel: node(true), frameworkAccessPanel: node(true),
            consultantAssignmentPanel: node(true), accountWipePanel: node(false),
            adminMenu: { hidden: true, querySelector: selector => links[selector.match(/href="([^"]+)"/)[1]] } };
        const classes = new Set(['operator-loading']);
        const document = { body: { dataset: { page: 'operator' }, classList: { remove(value) { classes.delete(value); } } },
            head: { append: jest.fn() }, getElementById: id => nodes[id] || null };
        const window = { clearTimeout: jest.fn(), setTimeout: jest.fn(() => 1), location: { replace: jest.fn(), search: '' } };
        const fetch = jest.fn(async () => jsonResponse(200, { authenticated: true }));
        vm.runInNewContext(loaderSource, { AbortController, document, window, fetch });
        await flushAsyncWork(); await flushAsyncWork();
        expect(nodes.loadingPanel.hidden).toBe(true);
        expect(nodes.adminOverview.hidden).toBe(false);
        expect(classes.has('operator-loading')).toBe(false);
        expect(nodes.accountToolsPanel.hidden).toBe(false);
        expect(nodes.adminMenu.hidden).toBe(false);
        expect(Object.fromEntries(Object.entries(links).map(([href, link]) => [href, link.hidden]))).toEqual({
            '#accountListPanel': false, '#accountLookupPanel': false, '#accountToolsPanel': false, '#contactRequestsPanel': true });
        expect(document.head.append).not.toHaveBeenCalled();
    });
});

// #1449: a signed-in account that is not staff sees one card instead of the admin shell.
// The admin scripts are staff-only (403), so the public loader must detect it itself.
function deniedHarness(capabilityStatus) {
    const node = extra => ({ hidden: false, textContent: '', ...extra });
    const heading = node();
    const loadingStatus = { textContent: '', parts: [], append(...items) { this.parts.push(...items); } };
    const loadingPanel = node({ hidden: true, querySelector: selector => selector === 'h1' ? heading : null });
    const overview = node({ hidden: true });
    const elements = { loadingStatus, loadingPanel, adminOverview: overview };
    const document = {
        body: { dataset: { page: 'operator' }, classList: { remove: jest.fn() } },
        getElementById: id => elements[id] || null,
        createElement: tag => ({ tagName: tag.toUpperCase() })
    };
    const window = {
        clearTimeout: jest.fn(), setTimeout: jest.fn(() => 1), location: { replace: jest.fn(), search: '' },
        addEventListener: jest.fn()
    };
    const fetchImpl = jest.fn(async url => url === '/api/auth/session'
        ? jsonResponse(200, { authenticated: true })
        : jsonResponse(capabilityStatus, { code: 'dashboard_admin_access_denied' }));
    vm.runInNewContext(loaderSource, { AbortController, document, fetch: fetchImpl, window });
    return { document, window, fetchImpl, heading, loadingStatus, loadingPanel, overview };
}

test('a non-staff account gets one staff sign-in card, never the admin shell', async () => {
    const h = deniedHarness(403);
    await flushAsyncWork();
    expect(h.fetchImpl).toHaveBeenCalledWith('/api/dashboard-admin/entry-capabilities', expect.objectContaining({
        credentials: 'same-origin', cache: 'no-store', redirect: 'error'
    }));
    expect(h.document.body.dataset.adminAccess).toBe('denied');
    expect([h.overview.hidden, h.loadingPanel.hidden, h.heading.textContent]).toEqual([true, false, 'Staff account needed']);
    expect(h.loadingStatus.textContent).toBe('This account is not a No Fries staff account, so the admin tools are not available. ');
    const link = h.loadingStatus.parts[0];
    expect([link.href, link.textContent]).toEqual(['/api/auth/login?returnTo=%2Foperator', 'Sign in with your staff account']);
    expect(h.window.location.replace).not.toHaveBeenCalled();
});

test('an unconfirmed staff sign-in says so instead of "not a staff account"', async () => {
    const h = deniedHarness(401);
    await flushAsyncWork();
    expect([h.overview.hidden, h.heading.textContent]).toEqual([true, 'Staff sign-in needed']);
    expect(h.loadingStatus.textContent).toBe('Your staff sign-in could not be confirmed, so the admin tools are not available. ');
});

test('a capability outage still opens the shell so each panel reports itself', async () => {
    const h = deniedHarness(503);
    await flushAsyncWork();
    expect(h.document.body.dataset.adminAccess).toBeUndefined();
    expect(h.overview.hidden).toBe(false);
});
