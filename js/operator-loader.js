(function () {
    if (document.body.dataset.page !== 'operator') {
        return;
    }

    const LOGIN_URL = '/api/auth/login?returnTo=%2Foperator';
    const SESSION_TIMEOUT_MS = 12000;
    const loadingStatus = document.getElementById('loadingStatus');
    const adminNavigation = document.getElementById('dashboardAdminNavigation');
    const CAPABILITY_TIMEOUT_MS = 5000;
    const RETRY_RETURN = /(?:^\?|&)signin=retry(?:&|$)/.test(String(window.location.search || ''));
    let adminSequence = 0;
    let adminRequest = null;
    let staffSessionVerified = false;
    let pageActive = true;

    if (adminNavigation) {
        adminNavigation.hidden = true;
        window.addEventListener('pagehide', function () {
            pageActive = false;
            cancelAdminDiscovery();
        });
        window.addEventListener('pageshow', function (event) {
            pageActive = true;
            if (event.persisted) discoverAdminNavigation();
        });
        window.addEventListener('focus', discoverAdminNavigation);
    }

    if (RETRY_RETURN) {
        // Sign-in could not start. Never bounce straight back into it.
        showUnavailable('Staff sign-in could not start just now. Nothing was changed. Wait a minute, then try again.');
    } else {
        verifySessionAndLoad().catch(function (error) {
            showUnavailable(error && error.message || 'The protected workspace could not be opened.');
        });
    }

    async function verifySessionAndLoad() {
        setStatus('Checking your secure No Fries session.');
        const result = await requestSession();
        if (result.response.status === 401) {
            redirectToSignIn();
            return;
        }
        if (!result.response.ok) {
            throw new Error(result.body && result.body.error || 'Session verification is temporarily unavailable.');
        }
        if (!result.body || result.body.authenticated !== true) {
            redirectToSignIn();
            return;
        }
        staffSessionVerified = true;
        // #1449: the admin scripts are served to staff only, so a signed-in account
        // that is not staff must be caught here, before the empty shell opens.
        const access = await requestStaffAccess();
        if (access === 401 || access === 403) {
            showStaffSignIn(access);
            return;
        }
        discoverAdminNavigation();
        openAdmin();
    }

    // Returns the entry-capabilities status. Any other failure (timeout, network,
    // 5xx) opens the shell as before, and each panel reports its own state.
    function requestStaffAccess() {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = window.setTimeout(function () {
            if (controller) controller.abort();
        }, CAPABILITY_TIMEOUT_MS);
        return fetch('/api/dashboard-admin/entry-capabilities', {
            credentials: 'same-origin', cache: 'no-store', redirect: 'error',
            headers: { Accept: 'application/json' }, signal: controller && controller.signal
        }).then(function (response) {
            return response && response.status;
        }).catch(function () {
            return 0;
        }).finally(function () {
            window.clearTimeout(timer);
        });
    }

    // The admin portal is the dashboard's account administration. Each panel
    // script (accounts, account tools, contact requests) shows its own panel
    // once its server capability is confirmed; this only opens the shell and
    // keeps the section menu in step with the panels that are shown.
    function openAdmin() {
        const loadingPanel = document.getElementById('loadingPanel');
        const overview = document.getElementById('adminOverview');
        if (loadingPanel) loadingPanel.hidden = true;
        if (overview) overview.hidden = false;
        document.body.classList.remove('operator-loading');
        syncSections();
        if (typeof MutationObserver === 'function') {
            const observer = new MutationObserver(syncSections);
            ['accountListPanel', 'accountLookupPanel', 'contactRequestsPanel', 'accountActionsPanel',
                'frameworkAccessPanel', 'consultantAssignmentPanel', 'siteLinkPanel', 'colleaguePanel', 'accountWipePanel'].forEach(function (id) {
                const panel = document.getElementById(id);
                if (panel) observer.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
            });
        }
    }

    function syncSections() {
        const shown = function (id) { const panel = document.getElementById(id); return Boolean(panel && !panel.hidden); };
        const tools = document.getElementById('accountToolsPanel');
        const anyTool = ['accountActionsPanel', 'frameworkAccessPanel', 'consultantAssignmentPanel', 'siteLinkPanel', 'colleaguePanel', 'accountWipePanel'].some(shown);
        if (tools) tools.hidden = !anyTool;
        const menu = document.getElementById('adminMenu');
        if (!menu) return;
        menu.hidden = false;
        [['accountListPanel', '#accountListPanel'], ['accountLookupPanel', '#accountLookupPanel'],
            ['accountToolsPanel', '#accountToolsPanel'], ['contactRequestsPanel', '#contactRequestsPanel']].forEach(function (pair) {
            const link = menu.querySelector('a[href="' + pair[1] + '"]');
            if (link) link.hidden = pair[0] === 'accountToolsPanel' ? !anyTool : !shown(pair[0]);
        });
    }

    function cancelAdminDiscovery() {
        adminSequence += 1;
        if (adminNavigation) adminNavigation.hidden = true;
        if (!adminRequest) return;
        window.clearTimeout(adminRequest.timer);
        if (adminRequest.controller) adminRequest.controller.abort();
        adminRequest = null;
    }

    function discoverAdminNavigation() {
        cancelAdminDiscovery();
        if (!adminNavigation || !staffSessionVerified || !pageActive) return;
        const sequence = adminSequence;
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const current = function () { return pageActive && sequence === adminSequence; };
        const timer = window.setTimeout(function () {
            if (current()) cancelAdminDiscovery();
        }, CAPABILITY_TIMEOUT_MS);
        adminRequest = { controller: controller, timer: timer };
        Promise.resolve().then(function () {
            if (!current()) return null;
            return fetch('/api/dashboard-admin/entry-capabilities', {
                credentials: 'same-origin', cache: 'no-store', redirect: 'error',
                headers: { Accept: 'application/json' }, signal: controller && controller.signal
            });
        }).then(async function (response) {
            if (!current() || !response || response.status !== 200 || response.redirected ||
                ['opaque', 'opaqueredirect'].includes(response.type) || !response.headers ||
                !/^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type') || '')) return;
            const value = await response.json();
            // This permission opens only the empty staff entry. The entry must
            // separately check the native gate and current data capabilities.
            if (!current() || !value || Array.isArray(value) || value.entry !== true ||
                Object.keys(value).some(key => !['entry', 'accountActions'].includes(key)) ||
                (Object.hasOwn(value, 'accountActions') && typeof value.accountActions !== 'boolean')) return;
            adminNavigation.hidden = false;
        }).catch(function () {
            // Discovery is optional. Missing or revoked access keeps navigation hidden.
        }).finally(function () {
            if (!current()) return;
            window.clearTimeout(timer);
            adminRequest = null;
        });
    }

    function requestSession() {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = window.setTimeout(function () {
            if (controller) controller.abort();
        }, SESSION_TIMEOUT_MS);
        return fetch('/api/auth/session', {
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { Accept: 'application/json' },
            signal: controller && controller.signal
        }).catch(function () {
            throw new Error('Your session could not be checked in time. Nothing was changed.');
        }).then(function (response) {
            return response.json().catch(function () { return {}; }).then(function (body) {
                return { response, body };
            });
        }).finally(function () {
            window.clearTimeout(timer);
        });
    }

    function redirectToSignIn() {
        window.location.replace(LOGIN_URL);
    }

    function setStatus(message) {
        if (loadingStatus) loadingStatus.textContent = message;
    }

    function showStaffSignIn(status) {
        const loadingPanel = document.getElementById('loadingPanel');
        const overview = document.getElementById('adminOverview');
        document.body.dataset.adminAccess = 'denied';
        document.body.classList.remove('operator-loading');
        if (overview) overview.hidden = true;
        if (!loadingPanel || !loadingStatus) return;
        loadingPanel.hidden = false;
        const heading = loadingPanel.querySelector('h1');
        if (heading) heading.textContent = status === 401 ? 'Staff sign-in needed' : 'Staff account needed';
        setStatus(status === 401 ? 'Your staff sign-in could not be confirmed, so the admin tools are not available. ' :
            'This account is not a No Fries staff account, so the admin tools are not available. ');
        const signIn = document.createElement('a');
        signIn.href = LOGIN_URL;
        signIn.textContent = 'Sign in with your staff account';
        loadingStatus.append(signIn, '.');
    }

    function showUnavailable(message) {
        document.body.classList.remove('operator-loading');
        setStatus(message);
        if (!loadingStatus) return;
        loadingStatus.append(' ');
        const signIn = document.createElement('a');
        signIn.href = LOGIN_URL;
        signIn.textContent = RETRY_RETURN ? 'Try staff sign-in again' : 'Sign in again';
        loadingStatus.append(signIn, '.');
    }
}());
