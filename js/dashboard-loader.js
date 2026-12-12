(function () {
    'use strict';

    const gateway = document.body.dataset.dashboardGateway === 'true';
    const customerProvider = document.body.dataset.customerProvider;
    const externalCustomer = customerProvider === 'external';
    // Missing or unknown public context must use the existing customer selector.
    // Only an explicitly composed staff document uses workforce dashboard entry.
    const customerEntry = externalCustomer ? '/login?provider=external'
        : customerProvider === 'legacy' ? '/login?provider=legacy' : '/login';
    // #734 A: production serves the dashboard with provider "auto", where the page
    // cannot tell which sign-in service holds the session. Try the external one
    // first, then the legacy one; each answers 401 for the other's session.
    const securityBases = externalCustomer ? ['/api/external-customer-auth'] : customerProvider === 'legacy' ? ['/api/customer-auth']
        : customerProvider === 'auto' ? ['/api/external-customer-auth', '/api/customer-auth'] : [];
    const customerReauthentication = externalCustomer ? '/api/external-customer-auth/login'
        : customerProvider === 'legacy' ? '/api/customer-auth/login' : '/login?reauthenticate=1';
    if (document.body.dataset.page !== 'operator-dashboard' && !gateway) return;
    const publicGateway = gateway ? document.getElementById('gatewayPublic') : null;

    const REQUEST_MS = 12000;
    const CLIENT_SETUP_WRITE_MS = 45000;
    // #1000: an evidence file of up to 10 MB may take longer than a JSON read.
    const EVIDENCE_REQUEST_MS = 120000;
    // Fast 5xx and network failures on the opening session reads. Timeouts
    // already waited REQUEST_MS, so they are not tried again here.
    const SESSION_RETRY_MS = [1000, 2000, 4000];
    // A release stops the app for a few minutes. The hosting platform then answers 403, 502 or 503 with its
    // own non-JSON page. That is not a No Fries decision about this person, so the opening session read keeps
    // trying for about three minutes instead of giving up after seven seconds.
    const PLATFORM_RETRY_MS = 10000, PLATFORM_RETRY_LIMIT = 18;
    // Contact requests: three attempts in all, about 1s then 2s apart.
    const CONTACT_ATTEMPTS = 3, CONTACT_RETRY_MS = 1000;
    const ACTION_PLAN_LIMIT = 5;
    // The improvement plan client's first page (its PAGE_SIZE is 20).
    const FIRST_PLAN_PAGE = '/api/dashboard/improvement/plans?limit=20';
    const WITNESS = 'X-NoFries-Dashboard-Witness';
    const FIRST_PAINT = '/api/dashboard/modules/overview?view=first-paint';
    // One steady message while the dashboard opens (round 2: three changing
    // lines over 6 to 16 seconds read as separate waits). Retries still say so.
    const OPENING_MESSAGE = 'Getting your dashboard ready. This can take up to 20 seconds.';
    const OPENING_DETAIL = 'Please keep this page open.';
    // #1551: a signed-in switch (another organisation, Organisations, Work
    // queue) shows one small line, not the full opening screen.
    const INLINE_MESSAGE = 'Loading…';
    const MAX_RECONCILIATIONS = 2;
    const ADD_ORG_RETURN = 'nofries-return-add-organisation';
    // #693: what was typed into Add organisation, kept in this tab only while
    // the consultant signs in again. Never the authority tick.
    const ADD_ORG_DRAFT = 'nofries-add-organisation-draft';
    const ADD_ORG_FIELDS = { organisationName: 120, name: 160, role: 120, address: 500, registrationId: 160 };
    // Customer sign-in returns through /signup, which reads this once. Only a
    // listed dashboard fragment is stored; /signup checks it against its own list.
    const SIGNIN_RETURN = 'nofries-return-route';
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const DIGEST = /^[0-9a-f]{64}$/;
    const ROUTES = ['overview', 'supplier-review', 'your-requirements', 'ai-governance', 'cyber-security', 'it-optimisation', 'improvement-plan', 'evidence', 'board-reports', 'services', 'settings',
        'essential-eight-ml1', 'nz-privacy', 'au-privacy'];
    const ids = { entry: 'dashboardEntry', panel: 'dashboardStatusPanel', heading: 'dashboardHeading', message: 'dashboardMessage',
        status: 'dashboardStatus', retry: 'dashboardRetry', signIn: 'dashboardSignIn', signOut: 'dashboardSignOut',
        chooser: 'dashboardChooser', choices: 'dashboardChoices', more: 'dashboardMore', app: 'dashboardApp' };
    const elements = {};
    Object.keys(ids).forEach(function (key) { elements[key] = document.getElementById(ids[key]); });
    if (Object.keys(elements).some(function (key) { return !elements[key]; })) return;
    // #1287: Microsoft's consent and sign-in return to /dashboard/#microsoft-365=...
    // Read it once into memory, take it out of the address bar, and open Evidence,
    // where the Microsoft 365 card finishes the step. Never stored.
    let microsoft365Return = null;
    if (String(window.location.hash).startsWith('#microsoft-365=')) {
        try {
            const params = new URLSearchParams(decodeURIComponent(window.location.hash.slice('#microsoft-365='.length)));
            microsoft365Return = { state: params.get('state'), tenant: params.get('tenant'), code: params.get('code'), error: params.get('error') };
        } catch (_) { microsoft365Return = { error: 'invalid_request' }; }
        window.history.replaceState(null, '', '#evidence');
    }
    // #1438: Google's sign-in returns to /dashboard/#google-workspace=... the same way.
    let googleWorkspaceReturn = null;
    if (String(window.location.hash).startsWith('#google-workspace=')) {
        try {
            const params = new URLSearchParams(decodeURIComponent(window.location.hash.slice('#google-workspace='.length)));
            googleWorkspaceReturn = { state: params.get('state'), code: params.get('code'), error: params.get('error') };
        } catch (_) { googleWorkspaceReturn = { error: 'invalid_request' }; }
        window.history.replaceState(null, '', '#evidence');
    }
    // Fixed public return targets contain no client, session or assessment data.
    const exampleReturns = { '#cyber-security/nist-example': 'nist', '#cyber-security/iso-example': 'iso' };
    const exampleReturn = exampleReturns[window.location.hash];
    if (exampleReturn) window.history.replaceState(Object.assign({}, window.history.state,
        { nofriesExampleFocus: exampleReturn }), '', '#cyber-security');
    let restoreExampleFocus = true;
    const accountMenu = document.getElementById('dashboardAccountMenu');
    // Escape closes the account menu and returns focus to its summary.
    if (accountMenu && typeof accountMenu.addEventListener === 'function') accountMenu.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape' || !accountMenu.open) return;
        accountMenu.open = false;
        const summary = accountMenu.querySelector && accountMenu.querySelector('summary'); if (summary) summary.focus();
    });
    const accountActions = document.getElementById('dashboardAccountActions');
    const accountToggle = document.getElementById('dashboardAccountToggle');
    const accountSwitch = document.getElementById('dashboardSwitchAccount');
    const settings = document.getElementById('dashboardSettings');
    if (settings) settings.addEventListener('click', function (event) {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
        event.preventDefault();
        if (settings.hidden || !controller || active.busy || active.authorityPending || unresolved) return;
        setAccountMenuOpen(false);
        accountToggle.focus();
        controller.navigate('settings');
    });
    // #1442: production runs 'auto', which can hold either customer session.
    // Plain /login silently signed the same account back in, so 'auto' asks the
    // server to pick the session's own provider and show an account choice.
    if (accountSwitch) accountSwitch.setAttribute('href', externalCustomer ? '/api/external-customer-auth/login?account=choose'
        : customerProvider === 'legacy' ? '/api/customer-auth/login' : customerProvider === 'auto' ? '/login?account=choose' : '/login');
    function setAccountMenuOpen(open) {
        if (accountToggle) accountToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (accountActions) accountActions.hidden = !open;
    }
    if (accountToggle) accountToggle.addEventListener('click', function () {
        if (!accountMenu || accountMenu.hidden) return;
        setAccountMenuOpen(accountToggle.getAttribute('aria-expanded') !== 'true');
    });
    if (accountMenu) accountMenu.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape' || !accountToggle || accountToggle.getAttribute('aria-expanded') !== 'true') return;
        event.preventDefault();
        setAccountMenuOpen(false);
        accountToggle.focus();
    });
    // Name and email stay visible beside Account. The menu holds Switch account.
    function renderAccountIdentity(cycle) {
        if (!accountMenu) return;
        const email = cycle.session && typeof cycle.session.accountLabel === 'string' ? cycle.session.accountLabel : '';
        const rawName = cycle.session && typeof cycle.session.accountName === 'string' ? cycle.session.accountName : '';
        // Microsoft fills an unset display name with "unknown"; show nothing rather than that (#441 RANGI-16).
        const name = rawName && rawName.trim().toLocaleLowerCase() !== 'unknown' &&
            (!email || rawName.toLocaleLowerCase() !== email.toLocaleLowerCase()) ? rawName : '';
        let identity = document.getElementById('dashboardAccountIdentity');
        if (!email && !name) {
            if (identity) identity.remove();
            return;
        }
        if (!identity) {
            identity = document.createElement('p');
            identity.id = 'dashboardAccountIdentity';
            identity.className = 'dashboard-account-identity';
            accountMenu.prepend(identity);
        }
        const label = document.createElement('span');
        label.className = 'dashboard-account-identity-label';
        label.textContent = 'Signed in as';
        const nodes = [label];
        if (name) {
            const strong = document.createElement('strong');
            // Isolate the name so right-to-left text cannot reorder the email beside it.
            strong.setAttribute('dir', 'auto');
            strong.textContent = name;
            nodes.push(strong);
        }
        if (email) {
            const address = document.createElement('span');
            address.className = 'dashboard-account-identity-email';
            address.textContent = email;
            nodes.push(address);
        }
        identity.replaceChildren.apply(identity, nodes);
    }
    const directorySearch = document.getElementById('dashboardOrganisationSearch');
    const directoryStatus = document.getElementById('dashboardOrganisationStatus');
    const directorySearchControls = document.getElementById('dashboardOrganisationSearchControls');
    const directoryClear = document.getElementById('dashboardOrganisationClear');
    const directoryCount = document.getElementById('dashboardOrganisationCount');
    const directoryEmpty = document.getElementById('dashboardOrganisationEmpty');
    const hasDirectorySearch = directorySearch && directorySearchControls && directoryClear && directoryCount && directoryEmpty;

    const skipLink = document.getElementById('dashboardSkipLink');
    if (skipLink) skipLink.addEventListener('click', function (event) {
        if (document.body.dataset.dashboardState !== 'ready') return;
        event.preventDefault();
        const main = elements.app.querySelector('main');
        if (main && !elements.app.hidden && !elements.app.inert) main.focus();
    });

    let active = null;
    let controller = null;
    let portfolioButton = null;
    let lastOrganisationRoute = '#overview';
    // #730: archived client bindings from the latest client list. Kept across
    // refresh cycles so archived rows stay hidden before the list is reread.
    let archivedBindingIds = new Set();
    let portfolioNavigation = null;
    let hadSession = false;
    // #1566: staff and customer sign-ins share this browser's cookies. A staff
    // sign-in in another tab ends this tab's customer sign-in, so the next read
    // returns the staff session. Show that plainly instead of staff controls.
    let sawCustomerSession = false;
    let linkExit = null;
    // An abandoned fetch is not evidence that its server command was cancelled.
    // Retain one immutable command until an acknowledgement or definite denial.
    let unresolved = null;
    const commandContinuations = new WeakMap();
    // Only the last opened organisation's binding ID is kept in this tab session.
    // It is a hint: a fresh directory read and the server selection check
    // decide whether it can be reopened.
    const LAST_ORGANISATION_KEY = 'nofries-dashboard-last-organisation';
    let resumeOffered = false;
    function hintStore() {
        try { return window.localStorage || null; } catch (_) { return null; }
    }
    function lastOrganisationStore() {
        try { return window.sessionStorage || null; } catch (_) { return null; }
    }
    function lastOrganisation() {
        const store = lastOrganisationStore();
        let value = null;
        try { value = store ? store.getItem(LAST_ORGANISATION_KEY) : null; } catch (_) { return null; }
        const [bindingId, expiresAt] = (value || '').split(' ');
        if (UUID.test(bindingId) && Date.parse(expiresAt) > Date.now()) return bindingId;
        return null;
    }
    function saveLastOrganisation(bindingId, expiresAt) {
        const store = lastOrganisationStore();
        try { if (store && UUID.test(bindingId)) store.setItem(LAST_ORGANISATION_KEY, bindingId + ' ' + expiresAt); } catch (_) { /* optional */ }
    }
    // The last two ready bindings cover a consultant switching back to a client.
    // Each visit still checks the fresh projection and reads the module.
    const CYBER_READY_KEY = 'nofries-dashboard-cyber-ready';
    function readyBindings(store) {
        const stored = store.getItem(CYBER_READY_KEY) || '';
        if (stored.length > 73) return [];
        return stored.split(' ').filter(function (id) { return UUID.test(id); });
    }
    function cyberReadyHint(bindingId) {
        const store = hintStore();
        try { return !!store && readyBindings(store).includes(bindingId); } catch (_) { return false; }
    }
    function saveCyberReadyHint(bindingId, ready) {
        const store = hintStore();
        try {
            if (!store || !UUID.test(bindingId || '')) return;
            const recent = readyBindings(store).filter(function (id) { return id !== bindingId; });
            if (ready) recent.unshift(bindingId);
            if (recent.length) store.setItem(CYBER_READY_KEY, recent.slice(0, 2).join(' '));
            else store.removeItem(CYBER_READY_KEY);
        } catch (_) { /* optional */ }
    }
    // D-013: remembers which assessment Overview showed by default for one
    // organisation, so the next visit can read it beside the assessment list
    // instead of after it. A hint: the fresh list still decides what is shown.
    const PICTURE_LATEST_KEY = 'nofries-dashboard-picture-latest';
    const PICTURE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
    function pictureLatestHint(bindingId) {
        const store = hintStore();
        try {
            if (!store || !UUID.test(bindingId || '')) return null;
            const saved = String(store.getItem(PICTURE_LATEST_KEY) || '');
            if (saved.slice(0, bindingId.length + 1) !== bindingId + ' ') return null;
            const assessmentId = saved.slice(bindingId.length + 1);
            return PICTURE_ID.test(assessmentId) ? assessmentId : null;
        } catch (_) { return null; }
    }
    function savePictureLatestHint(bindingId, assessmentId) {
        const store = hintStore();
        try {
            if (store && UUID.test(bindingId || '') && PICTURE_ID.test(assessmentId || '')) store.setItem(PICTURE_LATEST_KEY, bindingId + ' ' + assessmentId);
        } catch (_) { /* optional */ }
    }
    // D-013: remembers which plans the Overview Actions card last listed for one organisation, so the
    // next visit can read their action lists beside the plan index instead of after it. A hint only:
    // an early list is used only if the fresh index names the same plan at the same revision.
    const ACTION_PLANS_KEY = 'nofries-dashboard-action-plans';
    function actionPlansHint(bindingId) {
        const store = hintStore();
        try {
            if (!store || !UUID.test(bindingId || '')) return [];
            const saved = String(store.getItem(ACTION_PLANS_KEY) || '');
            if (saved.slice(0, bindingId.length + 1) !== bindingId + ' ') return [];
            const ids = saved.slice(bindingId.length + 1).split(' ');
            return ids.length <= ACTION_PLAN_LIMIT && new Set(ids).size === ids.length && ids.every(function (id) { return PICTURE_ID.test(id); }) ? ids : [];
        } catch (_) { return []; }
    }
    function saveActionPlansHint(bindingId, planIds) {
        const store = hintStore();
        try {
            if (!store || !UUID.test(bindingId || '')) return;
            if (planIds.length && planIds.length <= ACTION_PLAN_LIMIT && planIds.every(function (id) { return PICTURE_ID.test(id); })) {
                store.setItem(ACTION_PLANS_KEY, bindingId + ' ' + planIds.join(' '));
            } else store.removeItem(ACTION_PLANS_KEY);
        } catch (_) { /* optional */ }
    }
    // The last organisation was once kept browser-wide; that copy is no longer read.
    try { const legacy = hintStore(); if (legacy) legacy.removeItem(LAST_ORGANISATION_KEY); } catch (_) { /* optional */ }
    function forgetLastOrganisation() {
        const store = hintStore();
        try { lastOrganisationStore()?.removeItem(LAST_ORGANISATION_KEY); } catch (_) { /* optional */ }
        try { if (store) store.removeItem(LAST_ORGANISATION_KEY); } catch (_) { /* optional */ }
        // A later sign-in may be a different person: drop the Cyber Security hint too.
        try { if (store) store.removeItem(CYBER_READY_KEY); } catch (_) { /* optional */ }
        try { if (store) store.removeItem(PICTURE_LATEST_KEY); } catch (_) { /* optional */ }
        try { if (store) store.removeItem(ACTION_PLANS_KEY); } catch (_) { /* optional */ }
    }
    if (hasDirectorySearch) {
        directorySearch.addEventListener('input', function () {
            if (!active || !current(active) || active.authorityPending || active.session?.accountType !== 'consultant') return;
            active.directorySearch = directorySearch.value;
            filterDirectory(active);
        });
        if (directoryStatus) directoryStatus.addEventListener('change', function () {
            if (!active || !current(active) || active.authorityPending || active.session?.accountType !== 'consultant') return;
            active.directoryStatus = ['ready', 'setup'].includes(directoryStatus.value) ? directoryStatus.value : 'all';
            filterDirectory(active);
        });
        directoryClear.addEventListener('click', function () {
            if (!active || !current(active) || active.authorityPending || active.session?.accountType !== 'consultant') return;
            active.directorySearch = ''; active.directoryStatus = 'all';
            filterDirectory(active); directorySearch.focus();
        });
    }
    function filterDirectory(cycle) {
        if (!current(cycle)) return;
        // #730: an archived client stays set up but leaves the organisation list
        // until it is restored under Manage clients.
        const archivedBindings = archivedBindingIds;
        Array.from(elements.choices.children).forEach(function (row) {
            if (row.getAttribute('data-binding-id')) row.hidden = archivedBindings.has(row.getAttribute('data-binding-id'));
        });
        if (!hasDirectorySearch) return;
        const rows = Array.from(elements.choices.children).filter(function (row) {
            return (row.getAttribute('data-binding-id') && !archivedBindings.has(row.getAttribute('data-binding-id'))) ||
                row.classList.contains('client-workspace-row');
        });
        const consultant = cycle.session?.accountType === 'consultant';
        const query = consultant ? (cycle.directorySearch || '').trim().toLocaleLowerCase() : '';
        const status = consultant && directoryStatus && ['ready', 'setup'].includes(cycle.directoryStatus) ? cycle.directoryStatus : 'all';
        const filtered = !!query || status !== 'all';
        let visible = 0;
        rows.forEach(function (row) {
            const ready = !!row.getAttribute('data-binding-id');
            const name = ready ? row.textContent : row.querySelector('h3').textContent;
            row.hidden = (!!query && !name.toLocaleLowerCase().includes(query))
                || (status === 'ready' && !ready) || (status === 'setup' && ready);
            if (!row.hidden) visible++;
        });
        // #1449: search and status filter only help with more than one organisation,
        // unless more can be loaded or a filter is already set.
        const fewRows = rows.length < 2 && !filtered && !cycle.directoryHasMore && !cycle.clientHasMore;
        directorySearchControls.hidden = !consultant || !rows.length || fewRows || !!cycle.authorityPending;
        directorySearch.value = cycle.directorySearch || '';
        if (directoryStatus) directoryStatus.value = status;
        directoryClear.hidden = !directorySearch.value && status === 'all';
        directoryCount.textContent = filtered ? visible + ' of ' + rows.length + ' loaded organisations shown'
            : rows.length + (rows.length === 1 ? ' organisation loaded' : ' organisations loaded');
        directoryEmpty.hidden = !filtered || visible > 0 || !rows.length;
        directoryEmpty.textContent = status !== 'ready' && cycle.clientHasMore
            ? 'No loaded organisations match these filters. Clear filters or load more saved setups.'
            : status !== 'setup' && cycle.directoryHasMore
            ? 'No loaded organisations match these filters. Clear filters or load more organisations.'
            : 'No loaded organisations match these filters. Try another name or status, or clear filters.';
    }
    function currentRoute() {
        const hash = String(window.location.hash || '');
        return ROUTES.includes(hash.slice(1)) ? hash : '';
    }
    const signInEntry = customerProvider === 'staff'
        ? '/api/auth/login?returnTo=' + encodeURIComponent('/dashboard' + currentRoute()) : customerEntry;
    elements.signIn.href = signInEntry;
    const signInLabel = elements.signIn.textContent;
    // #653: a signed-in person who has not finished creating their account.
    // These fixed local destinations are the only ones offered; the sign-up
    // page re-reads the state itself and decides what the person may do.
    // The public site's own pages (home and /dashboard on nofries.nz) are built
    // with the provider "auto", not "external", so both count as customer entries
    // here. Staff and legacy pages never ask the sign-up service.
    const setupResumeEntry = externalCustomer || customerProvider === 'auto';
    const SETUP_STATE = '/api/external-customer-signup/state';
    const SETUP_RESUME = '/signup?provider=external';
    const SETUP_PENDING = ['setup_details', 'resume_setup', 'continue_authentication', 'terms', 'resume_acceptance', 'pending_preparation'];
    let setupSwitch = null;
    function setupSwitchLink(visible) {
        if (!visible) { if (setupSwitch) setupSwitch.hidden = true; return; }
        if (!setupSwitch) {
            setupSwitch = document.createElement('a');
            setupSwitch.id = 'dashboardSetupSwitch';
            setupSwitch.className = 'text-link';
            setupSwitch.textContent = 'Use a different email';
            setupSwitch.href = '/api/external-customer-auth/login?account=choose';
            (elements.signIn.parentElement || elements.panel).append(setupSwitch);
        }
        setupSwitch.hidden = false;
    }
    // Display only. A denied first read stays denied unless the sign-up
    // service itself says this sign-in has an unfinished set-up.
    function offerSetupResume(cycle) {
        request(cycle, SETUP_STATE).then(function (result) {
            const status = result.status === 200 && result.value && result.value.state && result.value.state.status;
            if (!current(cycle) || document.body.dataset.dashboardState !== 'denied' || !SETUP_PENDING.includes(status)) return;
            show(cycle, 'setup');
        }).catch(function () { /* Stay on the denied state. */ });
    }
    // A signed-out visitor may be new. Offer account creation beside sign-in.
    const createAccount = document.getElementById('dashboardCreateAccount');
    const createAccountLink = document.getElementById('dashboardCreateAccountLink');
    if (createAccountLink) createAccountLink.href = customerEntry + (customerEntry.indexOf('?') === -1 ? '?' : '&') + 'intent=create';

    function rememberReturnRoute() {
        if (customerProvider === 'staff' || gateway) return;
        const route = currentRoute();
        if (!route) return;
        try { window.sessionStorage.setItem(SIGNIN_RETURN, JSON.stringify({ route: route, at: Date.now() })); } catch (_) {}
    }
    function current(cycle) { return active === cycle && !cycle.closed; }
    function dispose(cycle) {
        if (!cycle || cycle.closed) return;
        cycle.closed = true;
        cycle.cleanup.splice(0).forEach(function (cleanup) { cleanup(); });
    }
    function clearContent() {
        if (portfolioButton) { portfolioButton.hidden = true; portfolioButton.onclick = null; }
        if (portfolioNavigation) { portfolioNavigation.remove(); portfolioNavigation = null; }
        if (accountMenu) { setAccountMenuOpen(false); accountMenu.hidden = true; }
        if (accountToggle) accountToggle.textContent = 'Account';
        if (accountSwitch) accountSwitch.hidden = true;
        delete elements.status.dataset.accessWarning;
        const activation = document.getElementById('customerActivationControls');
        if (activation) activation.remove();
        const clientSetup = document.getElementById('clientSetupControls');
        if (clientSetup) clientSetup.remove();
        const old = controller;
        controller = null;
        if (old) old.destroy();
        elements.app.hidden = true;
        if (publicGateway) publicGateway.hidden = false;
        elements.app.inert = false;
        elements.app.replaceChildren();
        elements.entry.setAttribute('role', 'main');
        elements.choices.replaceChildren();
        if (hasDirectorySearch) {
            directorySearch.value = ''; directoryCount.textContent = '';
            if (directoryStatus) directoryStatus.value = 'all';
            directorySearchControls.hidden = true; directoryEmpty.hidden = true; directoryClear.hidden = true;
        }
        elements.chooser.hidden = true;
        elements.more.hidden = true;
    }
    function clientDraft(cycle) {
        return cycle ? (cycle.captureClientDraft && cycle.captureClientDraft()) || cycle.clientDraft : null;
    }
    function blockPendingClientNavigation(cycle) {
        if (!clientDraft(cycle)?.pending) return false;
        const section = document.getElementById('clientSetupControls');
        const status = section && section.querySelector('.client-workspace-status');
        if (status) {
            const direction = 'Check and resume saved setup before changing organisation or signing out.';
            if (!status.textContent.includes(direction)) status.textContent += (status.textContent ? ' ' : '') + direction;
            status.tabIndex = -1;
            status.focus();
        }
        return true;
    }
    function confirmClientDiscard(cycle) {
        if (blockPendingClientNavigation(cycle)) return false;
        return !clientDraft(cycle)?.dirty || window.confirm('Discard unsaved organisation details?');
    }
    function begin(draft, inline) {
        // Content is about to be cleared. If the keyboard user was in it, keep
        // focus on the loading heading instead of letting it fall to the page.
        const focused = document.activeElement;
        const keepFocus = !!focused && focused !== document.body && [elements.app, elements.chooser, elements.panel]
            .some(function (region) { return region && typeof region.contains === 'function' && region.contains(focused); });
        dispose(active);
        linkExit = null;
        const cycle = { closed: false, cleanup: [], session: null, busy: true, clientDraft: draft || null, directoryPageCount: 0,
            inline: hadSession && typeof inline === 'string' ? inline : null };
        cycle.cleanup.push(function () { window.clearTimeout(cycle.expiryTimer); });
        active = cycle;
        clearContent();
        show(cycle, 'loading');
        if (keepFocus && !elements.panel.hidden) elements.heading.focus();
        return cycle;
    }
    function show(cycle, state, focusHeading) {
        if (!current(cycle)) return;
        const copy = {
            loading: ['Opening your dashboard', OPENING_MESSAGE, OPENING_DETAIL],
            selection: ['Choose an organisation', 'Select the organisation you want to view.', 'Your selection will be checked before the dashboard opens.'],
            ready: ['Your dashboard', 'Choose another organisation or sign out when finished.', 'Dashboard ready.'],
            queue: ['Work queue', 'Follow up on saved improvement actions across your organisations.', ''],
            unauthenticated: ['Please sign in', 'Use the email address for your No Fries account.', 'You are not signed in.'],
            expired: ['Please sign in again', 'Your sign-in has ended. Sign in to continue.', 'This is not a service outage.'],
            switched: ['You were signed out of this dashboard', 'Someone signed in to No Fries staff tools in this browser, which ends the dashboard sign-in. Sign in again to carry on.',
                'Answers you saved are kept. Text you had not saved yet was cleared. To use staff tools and a dashboard at the same time, use a separate browser profile.'],
            denied: ['Dashboard access is unavailable', 'Your current identity does not have the required access.', 'No dashboard content is displayed.'],
            setup: ['Finish setting up your account', 'You started creating a No Fries account. Carry on where you left off.', 'Your sign-in worked. Your account set-up is not finished yet.'],
            unavailable: ['No Fries is having a temporary problem', 'We could not open your dashboard just now. Try again in a moment. You do not need to sign in again.', 'This is a temporary service problem, not a lost sign-in.'],
            signout: ['Sign-out is not confirmed', 'The request may still complete. Retry to check sign-out.', 'Dashboard content has been cleared.']
        }[state];
        if (state === 'loading' && cycle.inline) { copy[0] = cycle.inline; copy[1] = INLINE_MESSAGE; copy[2] = ''; }
        if (state === 'ready' && cycle.session?.purpose === 'customer') {
            if (cycle.session.accountType === 'company') copy[1] = 'View your organisation’s saved assessment and next actions.';
            else if (cycle.session.accountType === 'consultant') {
                copy[0] = 'Viewing ' + (cycle.selectedOrganisationName || 'your organisation');
                copy[1] = 'View this organisation’s saved assessment and next actions, or Return to organisations.';
            }
        }
        document.body.dataset.dashboardState = state;
        if (state === 'loading' && cycle.inline) document.body.dataset.dashboardLoading = 'inline';
        else delete document.body.dataset.dashboardLoading;
        document.body.dataset.dashboardAccountType = cycle.session?.accountType || '';
        elements.panel.hidden = gateway && ['loading', 'unauthenticated'].includes(state) && !hadSession;
        if (skipLink) {
            skipLink.href = state === 'ready' ? '#dashboard-content' : elements.panel.hidden ? '#main-content' : '#dashboardHeading';
            skipLink.textContent = state === 'ready' ? 'Skip to dashboard content' : elements.panel.hidden ? 'Skip to content' : 'Skip to dashboard status';
        }
        if (elements.chooser.tagName === 'DETAILS') elements.chooser.open = state !== 'ready';
        if (publicGateway) publicGateway.hidden = ['ready', 'selection', 'queue'].includes(state);
        if (state === 'selection' && cycle.session?.accountType === 'consultant') {
            const owner = cycle.session.clientSetupAvailable === true;
            copy[0] = 'Your consultant account';
            copy[1] = owner ? 'Choose your own or a client organisation, or add an organisation.'
                : 'Choose an organisation you can access.';
            copy[2] = owner ? 'Account owner. Access is checked when you open an organisation.'
                : 'Only organisations available to your account are listed.';
            if (cycle.session.clientSetupAvailable && !document.getElementById('clientSetupControls')) clientSetupControls(cycle);
            if (cycle.organisationTargetRefused) copy[2] = 'The organisation in that link is not available to this account. Choose an organisation below.';
        }
        elements.heading.textContent = copy[0];
        elements.message.textContent = copy[1];
        elements.status.textContent = copy[2];
        elements.retry.hidden = !['unavailable', 'signout', 'denied'].includes(state);
        elements.retry.disabled = false;
        elements.signIn.hidden = !['unauthenticated', 'expired', 'denied', 'setup', 'switched'].includes(state);
        elements.signIn.textContent = state === 'expired' || state === 'switched' ? 'Sign in again' : state === 'setup' ? 'Finish setting up' : signInLabel;
        // #653: the same button leads back to the set-up form for an unfinished account.
        elements.signIn.href = state === 'setup' ? SETUP_RESUME : signInEntry;
        setupSwitchLink(state === 'setup');
        if (state === 'unauthenticated' || state === 'expired' || state === 'switched') rememberReturnRoute();
        if (createAccount) createAccount.hidden = customerProvider === 'staff' || gateway || state !== 'unauthenticated';
        elements.signOut.hidden = !hadSession || !!unresolved || ['unauthenticated', 'expired', 'switched'].includes(state);
        elements.signOut.disabled = state === 'loading';
        if (accountSwitch) accountSwitch.hidden = cycle.session?.purpose !== 'customer' || elements.signOut.hidden;
        if (settings) settings.hidden = state !== 'ready' || cycle.session?.purpose !== 'customer';
        if (cycle.session || state === 'unauthenticated' || state === 'expired') renderAccountIdentity(cycle);
        if (accountMenu) {
            // A selection changes the organisation, while the account identity
            // already shown in the header can stay visible during the wait.
            const pendingSelection = state === 'loading' && unresolved?.kind === 'selection' &&
                !!document.getElementById('dashboardAccountIdentity');
            if (accountToggle) accountToggle.hidden = pendingSelection;
            accountMenu.hidden = elements.signOut.hidden && !pendingSelection;
            if (accountMenu.hidden) setAccountMenuOpen(false);
        }
        if (['ready', 'selection', 'queue'].includes(state) && cycle.session?.accountType === 'consultant') consultantNavigation(cycle, state);
        if (focusHeading !== false && state !== 'loading' && !(gateway && !hadSession)) elements.heading.focus();
    }
    function failure(cycle, error) {
        if (!current(cycle)) return;
        const firstRead = !cycle.session && !hadSession;
        const loadingSelection = document.body.dataset.dashboardState === 'loading' &&
            (cycle.openSelection || cycle.retrySelectionLoad);
        const revoked = error && (error.expired || error.switchedAccount || [401, 403].includes(error.status));
        cycle = begin(revoked ? null : clientDraft(cycle));
        cycle.busy = false;
        if (revoked) renderAccountIdentity(cycle);
        if (error && (error.status === 401 || error.expired)) {
            unresolved = null;
            // A later sign-in may be a different person; do not reopen this one's organisation.
            forgetLastOrganisation();
            show(cycle, hadSession ? 'expired' : 'unauthenticated');
        } else if (error && error.switchedAccount) {
            unresolved = null;
            forgetLastOrganisation();
            show(cycle, 'switched');
        } else if (unresolved && unresolved.kind === 'logout') show(cycle, 'signout');
        else {
            const denied = error && error.status === 403 && !error.interruptedOverview;
            show(cycle, denied ? 'denied' : 'unavailable');
            if (error?.interruptedOverview && !unresolved) {
                cycle.reloadOverview = true;
                elements.message.textContent = 'Overview was interrupted. Choose Retry to reopen the dashboard and check access to your organisation.';
                elements.status.textContent = 'Your organisation information is hidden until access is confirmed.';
            } else if (!denied && unresolved?.kind === 'selection') {
                elements.message.textContent = 'We could not confirm your organisation selection. Choose Retry to try the same selection again.';
            } else if (!denied && loadingSelection && !unresolved) {
                // Retry reads the current session again. Keep only the stage for the error message.
                cycle.retrySelectionLoad = true;
                elements.message.textContent = error?.timeout
                    ? 'Your organisation selection was confirmed, but the dashboard took too long to open. Choose Retry to load it again.'
                    : 'Your organisation selection was confirmed, but the dashboard could not open. Choose Retry to load it again.';
            }
            if (error && error.status >= 500 && error.supportReference) elements.status.textContent += ' Support reference: ' + error.supportReference + '.';
            if (error && error.status === 403 && setupResumeEntry && firstRead) offerSetupResume(cycle);
            if (denied && sawCustomerSession && customerProvider !== 'staff') offerSwitchedAccount(cycle);
        }
    }
    function invalid(transport) { const error = new Error('dashboard_response_invalid'); error.validation = !transport; return error; }
    function fields(value, keys) {
        return value && typeof value === 'object' && !Array.isArray(value) &&
            Object.keys(value).length === keys.length && keys.every(function (key) { return Object.prototype.hasOwnProperty.call(value, key); });
    }
    function canonicalDate(value) {
        return typeof value === 'string' && /^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/.test(value) &&
            Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
    }
    function session(value) {
        if (!fields(value, ['schemaVersion', 'authenticated', 'purpose', 'expiresAt', 'generation', 'selectedBindingId',
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'accountLabel') ? ['accountLabel'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'accountName') ? ['accountName'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'activationAvailable') ? ['activationAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'clientSetupAvailable') ? ['clientSetupAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'workQueueAvailable') ? ['workQueueAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'paidFrameworkStatusAvailable') ? ['paidFrameworkStatusAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'representativeDetailsAvailable') ? ['representativeDetailsAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'questionnaireExportGateAvailable') ? ['questionnaireExportGateAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'contactRequestsAvailable') ? ['contactRequestsAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'organisationProfileAvailable') ? ['organisationProfileAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'shareLinksAvailable') ? ['shareLinksAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'consultantsAvailable') ? ['consultantsAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'activityAvailable') ? ['activityAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'liveAssessmentAvailable') ? ['liveAssessmentAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'evidenceUploadsAvailable') ? ['evidenceUploadsAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'naReviewAvailable') ? ['naReviewAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'assessmentReportAvailable') ? ['assessmentReportAvailable'] : []),
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'accountType') ? ['accountType'] : [])]) ||
            Object.prototype.hasOwnProperty.call(value, 'accountLabel') && (value.purpose !== 'customer' || typeof value.accountLabel !== 'string' || !value.accountLabel.trim() || value.accountLabel.length > 254 || /[\u0000-\u001f\u007f-\u009f]/u.test(value.accountLabel)) ||
            Object.prototype.hasOwnProperty.call(value, 'accountName') && (value.purpose !== 'customer' || typeof value.accountName !== 'string' || value.accountName !== value.accountName.trim() || !value.accountName || value.accountName.length > 160 || /[\u0000-\u001f\u007f-\u009f\p{Cf}]/u.test(value.accountName)) ||
            value.schemaVersion !== 1 || value.authenticated !== true || !['operator_dashboard', 'customer'].includes(value.purpose) ||
            Object.prototype.hasOwnProperty.call(value, 'activationAvailable') && (value.activationAvailable !== true || value.purpose !== 'operator_dashboard') ||
            Object.prototype.hasOwnProperty.call(value, 'accountType') && (value.purpose !== 'customer' || !['company', 'consultant'].includes(value.accountType)) ||
            Object.prototype.hasOwnProperty.call(value, 'clientSetupAvailable') && (value.clientSetupAvailable !== true || value.accountType !== 'consultant') ||
            Object.prototype.hasOwnProperty.call(value, 'workQueueAvailable') && (value.workQueueAvailable !== true || value.accountType !== 'consultant') ||
            Object.prototype.hasOwnProperty.call(value, 'paidFrameworkStatusAvailable') && (value.paidFrameworkStatusAvailable !== true || value.accountType !== 'consultant') ||
            Object.prototype.hasOwnProperty.call(value, 'representativeDetailsAvailable') && (value.representativeDetailsAvailable !== true || value.purpose !== 'customer') ||
            Object.prototype.hasOwnProperty.call(value, 'questionnaireExportGateAvailable') && (value.questionnaireExportGateAvailable !== true || value.representativeDetailsAvailable !== true) ||
            Object.prototype.hasOwnProperty.call(value, 'contactRequestsAvailable') && (value.contactRequestsAvailable !== true || value.purpose !== 'customer') ||
            Object.prototype.hasOwnProperty.call(value, 'organisationProfileAvailable') && (value.organisationProfileAvailable !== true || value.purpose !== 'customer') ||
            Object.prototype.hasOwnProperty.call(value, 'shareLinksAvailable') && (value.shareLinksAvailable !== true || value.purpose !== 'customer') ||
            Object.prototype.hasOwnProperty.call(value, 'consultantsAvailable') && (value.consultantsAvailable !== true || value.accountType !== 'company') ||
            Object.prototype.hasOwnProperty.call(value, 'activityAvailable') && (value.activityAvailable !== true || value.purpose !== 'customer') ||
            Object.prototype.hasOwnProperty.call(value, 'liveAssessmentAvailable') && (value.liveAssessmentAvailable !== true || value.purpose !== 'customer') ||
            Object.prototype.hasOwnProperty.call(value, 'evidenceUploadsAvailable') && (value.evidenceUploadsAvailable !== true || value.purpose !== 'customer') ||
            Object.prototype.hasOwnProperty.call(value, 'naReviewAvailable') && (value.naReviewAvailable !== true || value.purpose !== 'customer') ||
            Object.prototype.hasOwnProperty.call(value, 'assessmentReportAvailable') && (value.assessmentReportAvailable !== true || value.purpose !== 'customer') ||
            !canonicalDate(value.expiresAt) || typeof value.generation !== 'string' || !DIGEST.test(value.generation) ||
            value.selectedBindingId !== null && (typeof value.selectedBindingId !== 'string' || !UUID.test(value.selectedBindingId))) throw invalid();
        if (Date.parse(value.expiresAt) <= Date.now()) { const error = invalid(); error.expired = true; throw error; }
        if (switchedToStaff(value.purpose)) { const error = invalid(); error.switchedAccount = true; throw error; }
        return Object.freeze({ purpose: value.purpose, generation: value.generation, selectedBindingId: value.selectedBindingId, expiresAt: value.expiresAt,
            ...(value.activationAvailable === true ? { activationAvailable: true } : {}),
            ...(value.clientSetupAvailable === true ? { clientSetupAvailable: true } : {}),
            ...(value.workQueueAvailable === true ? { workQueueAvailable: true } : {}),
            ...(value.paidFrameworkStatusAvailable === true ? { paidFrameworkStatusAvailable: true } : {}),
            ...(value.representativeDetailsAvailable === true ? { representativeDetailsAvailable: true } : {}),
            ...(value.questionnaireExportGateAvailable === true ? { questionnaireExportGateAvailable: true } : {}),
            ...(value.contactRequestsAvailable === true ? { contactRequestsAvailable: true } : {}),
            ...(value.organisationProfileAvailable === true ? { organisationProfileAvailable: true } : {}),
            ...(value.shareLinksAvailable === true ? { shareLinksAvailable: true } : {}),
            ...(value.consultantsAvailable === true ? { consultantsAvailable: true } : {}),
            ...(value.activityAvailable === true ? { activityAvailable: true } : {}),
            ...(value.liveAssessmentAvailable === true ? { liveAssessmentAvailable: true } : {}),
            ...(value.evidenceUploadsAvailable === true ? { evidenceUploadsAvailable: true } : {}),
            ...(value.naReviewAvailable === true ? { naReviewAvailable: true } : {}),
            ...(value.assessmentReportAvailable === true ? { assessmentReportAvailable: true } : {}),
            ...(value.accountType ? { accountType: value.accountType } : {}),
            ...(value.accountLabel ? { accountLabel: value.accountLabel } : {}),
            ...(value.accountName ? { accountName: value.accountName } : {}) });
    }
    function switchedToStaff(purpose) {
        return purpose === 'operator_dashboard' && sawCustomerSession && customerProvider !== 'staff';
    }
    // Display only: after a 403 in a tab that held a customer session, ask
    // which session the browser now holds. The server still decides access.
    function offerSwitchedAccount(cycle) {
        request(cycle, '/api/dashboard/session').then(function (result) {
            const purpose = result.status === 200 && result.value && result.value.purpose;
            if (!current(cycle) || document.body.dataset.dashboardState !== 'denied' || !switchedToStaff(purpose)) return;
            show(cycle, 'switched');
        }).catch(function () { /* Stay on the denied state. */ });
    }
    function sameSession(left, right) {
        return ['purpose', 'generation', 'selectedBindingId', 'activationAvailable', 'clientSetupAvailable', 'workQueueAvailable', 'paidFrameworkStatusAvailable', 'contactRequestsAvailable', 'organisationProfileAvailable', 'shareLinksAvailable', 'consultantsAvailable', 'activityAvailable', 'liveAssessmentAvailable', 'evidenceUploadsAvailable', 'naReviewAvailable', 'assessmentReportAvailable', 'representativeDetailsAvailable', 'questionnaireExportGateAvailable', 'accountType', 'accountLabel', 'accountName']
            .every(function (key) { return left[key] === right[key]; });
    }
    function displayContract(model) {
        // This is only a comparison of freshly validated server display data.
        // Retaining the original snapshot timestamp does not renew authority.
        return JSON.stringify(Object.assign({}, model, { generatedAt: null }));
    }
    function remember(cycle, value) {
        if (!current(cycle)) return;
        hadSession = true;
        if (value.purpose === 'customer') sawCustomerSession = true;
        if (cycle.clientDraft && (value.accountType !== 'consultant' || !value.clientSetupAvailable ||
            cycle.clientDraft.generation !== value.generation || cycle.clientDraft.bindingId !== value.selectedBindingId)) cycle.clientDraft = null;
        cycle.session = value;
        renderAccountIdentity(cycle);
        if (value.activationAvailable === true) activationControls(cycle);
        // This clock only removes content; the server remains the authority.
        window.clearTimeout(cycle.expiryTimer);
        cycle.expiryTimer = window.setTimeout(function () {
            if (!current(cycle)) return;
            const expired = begin();
            expired.busy = false;
            forgetLastOrganisation();
            show(expired, 'expired');
        }, Math.min(2147483647, Math.max(0, Date.parse(value.expiresAt) - Date.now())));
    }
    function secureId() {
        if (!window.crypto || typeof window.crypto.randomUUID !== 'function') throw invalid();
        const id = window.crypto.randomUUID();
        if (typeof id !== 'string' || !UUID.test(id)) throw invalid();
        return id;
    }
    function activationControls(cycle) {
        const previous = document.getElementById('customerActivationControls');
        if (previous) previous.remove();
        const section = document.createElement('section'); section.id = 'customerActivationControls';
        const heading = document.createElement('h2'); heading.textContent = 'Approved customer setup';
        const label = document.createElement('label'); label.textContent = 'Approved setup reference';
        const input = document.createElement('input'); input.type = 'text'; input.autocomplete = 'off';
        label.append(input);
        const status = document.createElement('p'); status.setAttribute('role', 'status');
        const actions = [];
        ['prepare', 'activate'].forEach(function (phase) {
            const button = document.createElement('button'); button.type = 'button';
            button.textContent = phase === 'prepare' ? 'Prepare organisation' : 'Complete approved access';
            actions.push(button);
            button.addEventListener('click', async function () {
                if (!current(cycle) || cycle.busy || unresolved) return;
                const activationId = input.value.trim();
                if (!UUID.test(activationId)) { status.textContent = 'Enter the approved setup reference.'; return; }
                cycle.busy = true; actions.forEach(function (item) { item.disabled = true; });
                input.disabled = true; status.textContent = 'Checking the approved setup.';
                try {
                    const result = requireSuccess(await request(cycle, '/api/dashboard/session',
                        { action: 'customer_activation', activationId: activationId, phase: phase }));
                    if (!fields(result, ['schemaVersion', 'phase', 'next']) || result.schemaVersion !== 1 ||
                        result.phase !== (phase === 'prepare' ? 'prepared' : 'activated') ||
                        result.next !== (phase === 'prepare' ? 'customer_terms' : 'owner_finalisation')) throw invalid();
                    if (current(cycle)) status.textContent = phase === 'prepare'
                        ? 'Organisation prepared. The customer can now review and accept the applicable terms.'
                        : 'Approved access recorded. Complete owner finalisation, then ask the customer to sign in again.';
                } catch (_) {
                    if (current(cycle)) status.textContent = 'Setup could not be confirmed. Check the approval and customer terms, then retry this same reference. No new approval was created.';
                } finally {
                    if (current(cycle)) { cycle.busy = false; input.disabled = false; actions.forEach(function (item) { item.disabled = false; }); }
                }
            });
            section.append(button);
        });
        section.prepend(heading, label); section.append(status); elements.entry.append(section);
        cycle.cleanup.push(function () { section.remove(); });
    }
    function command(kind, body) {
        if (unresolved) throw invalid();
        unresolved = Object.freeze({ kind: kind, body: Object.freeze(body) });
        return unresolved;
    }
    function currentRefresh(cycle, refresh) { return current(cycle) && cycle.refresh === refresh && !refresh.closed; }
    function closeRefresh(refresh) {
        if (refresh.closed) return;
        refresh.closed = true;
        refresh.requests.forEach(function (cancel) { cancel(); });
        refresh.requests.clear();
    }
    function clientSetupWrite(path, body) {
        return path === '/api/customer-signup/clients' && ['create', 'accept', 'resume', 'resume_acceptance'].includes(body?.action);
    }
    function sessionWitness(response) {
        return response?.status === 200 && !response.redirected && !['opaque', 'opaqueredirect'].includes(response.type) &&
            /^application\/json(?:\s*;|\s*$)/i.test(response.headers?.get('content-type') || '') ? response.headers.get(WITNESS) : null;
    }
    function takeFirstRead(cycle, path, generation, signal) {
        const read = cycle.firstReads?.get(path);
        if (!read || read.generation !== generation || read.route !== currentRoute()) return null;
        cycle.firstReads.delete(path);
        if (signal) signal.addEventListener('abort', read.cancel, { once: true });
        return read.response;
    }
    function pageRead(cycle, path, generation, options) {
        return request(cycle, path, undefined, generation, undefined, options?.refresh, options);
    }
    function request(cycle, path, body, generation, csrf, refresh, { readBody, preload, witness } = {}) {
        if (!current(cycle) || refresh && !currentRefresh(cycle, refresh)) return Promise.reject(invalid());
        const abort = typeof AbortController === 'function' ? new AbortController() : null;
        return new Promise(function (resolve, reject) {
            let settled = false;
            const finish = function (callback, value) {
                if (settled) return;
                settled = true;
                window.clearTimeout(timer);
                if (refresh) refresh.requests.delete(cancel);
                callback(value);
            };
            const cancel = function () {
                if (abort) abort.abort();
                const error = invalid(true);
                error.timeout = true;
                finish(reject, error);
            };
            const timer = window.setTimeout(cancel, clientSetupWrite(path, body) ? CLIENT_SETUP_WRITE_MS : REQUEST_MS);
            if (refresh) refresh.requests.add(cancel);
            else cycle.cleanup.push(cancel);
            const headers = { Accept: 'application/json' };
            if (body === undefined && !(preload && path.startsWith('/api/dashboard/ncsc/assessments?'))) headers['X-NoFries-Support-Receipt'] = '1';
            if (path === '/api/dashboard/share-links') headers['X-NoFries-Dashboard-Capabilities'] = 'review-links-v1';
            if (body === undefined && (path === '/api/dashboard/session' || witness)) {
                if (witness) headers[WITNESS] = '1';
                headers['X-NoFries-Dashboard-Capabilities'] = 'work-queue-v1 account-label-v1 contact-request-v1 starter-details-v1 questionnaire-details-v1 account-identity-v1 paid-status-v1 organisation-profile-v1 share-links-v1 consultants-v1 activity-v1 live-assessment-v1 evidence-uploads-v1 na-review-v1 assessment-report-v1';
            }
            if (body !== undefined) headers['Content-Type'] = 'application/json';
            if (generation !== undefined) headers['X-NoFries-Dashboard-Generation'] = generation;
            if (csrf !== undefined) headers['X-CSRF-Token'] = csrf;
            const options = { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
                redirect: 'error', headers: headers };
            if (abort) options.signal = abort.signal;
            if (body !== undefined) options.body = JSON.stringify(body);
            if (preload) preload.cancel = cancel;
            const pending = !preload && !refresh && body === undefined && takeFirstRead(cycle, path, generation, options.signal);
            Promise.resolve().then(function () {
                if (!current(cycle) || settled || refresh && !currentRefresh(cycle, refresh)) throw invalid();
                return pending || fetch(path, options);
            }).then(async function (response) {
                if (!current(cycle) || settled || refresh && !currentRefresh(cycle, refresh)) throw invalid();
                // The normal caller still owns validation and the single body read.
                if (preload) { finish(resolve, response); return; }
                if (body === undefined && path === '/api/dashboard/session' && response?.status === 401 &&
                    !response.redirected && !['opaque', 'opaqueredirect'].includes(response.type)) {
                    finish(resolve, { status: 401 }); return;
                }
                const json = !!response && !!response.headers && /^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type') || '');
                if (response && !response.redirected && !['opaque', 'opaqueredirect'].includes(response.type) && !json &&
                    [403, 502, 503].includes(response.status)) { const error = invalid(); error.platform = true; throw error; }
                if (!response || response.redirected || ['opaque', 'opaqueredirect'].includes(response.type) || !json) throw invalid();
                let value;
                try { value = readBody ? await readBody(response) : await response.json(); } catch (_) { throw invalid(); }
                if (!current(cycle) || settled || refresh && !currentRefresh(cycle, refresh)) throw invalid();
                const ref = response.status >= 500 && response.status <= 599 ? response.headers.get('x-nofries-support-reference') : null;
                const supportReference = typeof ref === 'string' && ref.length === 19 && /^NF-[A-F0-9]{16}$/.test(ref) ? ref : null;
                const result = { status: response.status, value: value, supportReference };
                if (witness) result.witness = sessionWitness(response);
                finish(resolve, result);
            }).catch(function (error) { finish(reject, error); });
        });
    }
    // #1000 evidence files. The upload body and a downloaded file are not JSON,
    // so this keeps request()'s cookies, generation, redirect and cancellation
    // rules without its JSON-only body and response handling.
    function evidenceFetch(cycle, path, generation, file, contentType) {
        if (!current(cycle)) return Promise.reject(invalid());
        const abort = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = window.setTimeout(function () { if (abort) abort.abort(); }, EVIDENCE_REQUEST_MS);
        cycle.cleanup.push(function () { window.clearTimeout(timer); if (abort) abort.abort(); });
        const headers = { Accept: file === undefined ? 'application/octet-stream, application/json' : 'application/json',
            'X-NoFries-Dashboard-Generation': generation };
        if (file !== undefined) headers['Content-Type'] = contentType;
        const options = { method: file === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
            redirect: 'error', headers: headers };
        if (abort) options.signal = abort.signal;
        if (file !== undefined) options.body = file;
        return Promise.resolve().then(function () { return fetch(path, options); }).then(async function (response) {
            if (!current(cycle) || !response || response.redirected || ['opaque', 'opaqueredirect'].includes(response.type)) throw invalid();
            if (response.status === 401) { const error = invalid(); error.status = 401; failure(cycle, error); throw error; }
            const type = (response.headers && response.headers.get('content-type')) || '';
            const json = /^application\/json(?:\s*;|\s*$)/i.test(type);
            if (file === undefined && response.status === 200 && !json) return { status: 200, blob: await response.blob(), type: type };
            let value = null;
            if (json) { try { value = await response.json(); } catch (_) { value = null; } }
            return { status: response.status, value: value };
        }).finally(function () { window.clearTimeout(timer); });
    }
    function evidenceOptions(cycle, snapshot) {
        if (cycle.session?.evidenceUploadsAvailable !== true) return {};
        const path = function (route, artefactId) { return '/api/dashboard/evidence' + route + '?artefactId=' + encodeURIComponent(artefactId); };
        const names = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'text/plain': 'txt',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx' };
        return {
            evidenceUploads: true,
            uploadEvidence: function (target, file, contentType) {
                if (!current(cycle) || cycle.authorityPending || target.indexOf('/api/dashboard/evidence/upload?') !== 0) return Promise.reject(invalid());
                return evidenceFetch(cycle, target, snapshot.generation, file, contentType);
            },
            // A denied or missing file is not a dashboard failure: the
            // reference is then shown as plain text.
            readEvidence: async function (artefactId) {
                if (!current(cycle) || cycle.authorityPending) throw invalid();
                const result = await request(cycle, path('', artefactId), undefined, snapshot.generation);
                if (result.status === 401) { const error = invalid(); error.status = 401; failure(cycle, error); throw error; }
                return { status: result.status, value: result.value };
            },
            // Saved as an attachment from memory; never opened in the page.
            downloadEvidence: async function (artefactId) {
                if (!current(cycle) || cycle.authorityPending) return false;
                const result = await evidenceFetch(cycle, path('/content', artefactId), snapshot.generation);
                if (!current(cycle) || result.status !== 200 || !result.blob) return false;
                const kind = String(result.type).split(';')[0].trim().toLowerCase();
                const url = URL.createObjectURL(result.blob), link = document.createElement('a');
                link.href = url; link.download = 'evidence.' + (names[kind] || 'bin'); link.rel = 'noopener';
                document.body.append(link); link.click(); link.remove();
                window.setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
                return true;
            }
        };
    }
    function downloadHtml(blob, filename) {
        const url = URL.createObjectURL(blob), link = document.createElement('a');
        link.href = url; link.download = filename; link.rel = 'noopener';
        document.body.append(link); link.click(); link.remove();
        window.setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
        return true;
    }
    // #1041: the submitted result saved as a standalone report file from
    // memory; never opened in the page. Offered only when the server says so.
    function reportDownloadOptions(cycle, snapshot) {
        if (cycle.session?.assessmentReportAvailable !== true) return {};
        return {
            downloadReport: async function (assessmentId, issuedLabel) {
                if (!current(cycle) || cycle.authorityPending || typeof assessmentId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(assessmentId)) return false;
                const result = await evidenceFetch(cycle, '/api/dashboard/ncsc/assessments/' + encodeURIComponent(assessmentId) + '/report', snapshot.generation);
                if (!current(cycle) || result.status !== 200 || !result.blob || !/^text\/html(?:\s*;|\s*$)/i.test(String(result.type))) return false;
                const stamp = typeof issuedLabel === 'string' && /^(?:\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z|undated)(?:-\d+)?$/.test(issuedLabel)
                    ? issuedLabel : new Date().toLocaleDateString('en-CA');
                return downloadHtml(result.blob, 'no-fries-assessment-report-' + stamp + '.html');
            }
        };
    }
    // Move the dashboard's "Information as at" time forward after a
    // successful read for the current cycle. Display only.
    function informationRead(cycle) {
        if (current(cycle) && controller && typeof controller.informationRead === 'function') controller.informationRead(new Date().toISOString());
    }
    function requireSuccess(result) {
        if (result.status !== 200) { const error = invalid(); error.status = result.status; error.supportReference = result.supportReference; throw error; }
        return result.value;
    }
    function transientSessionFailure(error) {
        if (!error || unresolved || error.timeout || error.validation || error.expired) return false;
        if (typeof error.status === 'number') return error.status >= 500;
        return true;
    }
    function loadingStage(cycle, message, detail) {
        if (!current(cycle) || document.body.dataset.dashboardState !== 'loading') return;
        if (cycle.inline) {
            // Restores the small line after a retry notice; never the full screen.
            elements.heading.textContent = cycle.inline;
            elements.message.textContent = message === OPENING_MESSAGE ? INLINE_MESSAGE : message;
            elements.status.textContent = detail === OPENING_DETAIL ? '' : detail;
            return;
        }
        elements.heading.textContent = 'Opening your dashboard';
        elements.message.textContent = message;
        elements.status.textContent = detail;
    }
    function waitForRetry(cycle, ms, updating, reference) {
        if (current(cycle) && document.body.dataset.dashboardState === 'loading') {
            elements.heading.textContent = updating ? 'No Fries is being updated' : 'No Fries is having a temporary problem';
            elements.message.textContent = updating ? 'This usually takes a couple of minutes. We\'ll keep trying…' : 'We\'ll keep trying…';
            elements.status.textContent = updating ? 'Your work is saved. You do not need to sign in again.'
                : 'This is a temporary service problem. You do not need to sign in again.';
            if (reference) elements.status.textContent += ' Support reference: ' + reference + '.';
        }
        return new Promise(function (resolve) {
            const timer = window.setTimeout(resolve, ms);
            cycle.cleanup.push(function () { window.clearTimeout(timer); resolve(); });
        });
    }
    // Opening read and the closing witness. A focus refresh uses readSession
    // and keeps its own single-try behaviour.
    async function sessionForReconcile(cycle, message, detail, witness = false) {
        for (let attempt = 0; ; attempt += 1) {
            if (!current(cycle)) throw invalid();
            loadingStage(cycle, attempt ? 'Checking your sign-in again…' : message, attempt ? 'We\'ll keep trying…' : detail);
            let result;
            try { result = await pageRead(cycle, '/api/dashboard/session', undefined, { witness }); }
            catch (error) {
                if (current(cycle) && error && error.platform && !unresolved && attempt < PLATFORM_RETRY_LIMIT) {
                    await waitForRetry(cycle, PLATFORM_RETRY_MS, true);
                    continue;
                }
                if (!current(cycle) || !transientSessionFailure(error) || attempt >= SESSION_RETRY_MS.length) throw error;
                await waitForRetry(cycle, SESSION_RETRY_MS[attempt]);
                continue;
            }
            if (!current(cycle)) throw invalid();
            if (result.status >= 500 && transientSessionFailure({ status: result.status }) && attempt < SESSION_RETRY_MS.length) {
                await waitForRetry(cycle, SESSION_RETRY_MS[attempt], false, result.supportReference);
                continue;
            }
            return result;
        }
    }
    function addOrganisationValues(source) {
        if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
        const values = {};
        const valid = Object.keys(ADD_ORG_FIELDS).every(function (key) {
            values[key] = source[key];
            return typeof source[key] === 'string' && source[key].length <= ADD_ORG_FIELDS[key];
        });
        return valid && Object.keys(source).length === Object.keys(ADD_ORG_FIELDS).length ? values : null;
    }
    function rememberAddOrganisation(typed) {
        try {
            window.sessionStorage.setItem(ADD_ORG_RETURN, '1');
            const kept = typed && UUID.test(typed.requestId) ? addOrganisationValues(typed.values) : null;
            if (kept) window.sessionStorage.setItem(ADD_ORG_DRAFT, JSON.stringify({ requestId: typed.requestId, values: kept }));
            else window.sessionStorage.removeItem(ADD_ORG_DRAFT);
        } catch (_) {}
    }
    function addOrganisationReturnPending() {
        try { return window.sessionStorage.getItem(ADD_ORG_RETURN) === '1'; } catch (_) { return false; }
    }
    // Returns null when no return is waiting, otherwise { requestId, values },
    // both null unless a well-formed draft was kept. The request ID is the
    // refused create's own, so a saved client being completed stays that client.
    function takeAddOrganisationReturn() {
        try {
            if (window.sessionStorage.getItem(ADD_ORG_RETURN) !== '1') return null;
            window.sessionStorage.removeItem(ADD_ORG_RETURN);
            let kept = null;
            try { kept = JSON.parse(window.sessionStorage.getItem(ADD_ORG_DRAFT)); } catch (_) { kept = null; }
            window.sessionStorage.removeItem(ADD_ORG_DRAFT);
            const values = kept && typeof kept === 'object' && !Array.isArray(kept) && Object.keys(kept).length === 2 &&
                typeof kept.requestId === 'string' && UUID.test(kept.requestId) ? addOrganisationValues(kept.values) : null;
            return { requestId: values ? kept.requestId : null, values: values };
        } catch (_) { return null; }
    }
    async function readSession(cycle, refresh) {
        return session(requireSuccess(await request(cycle, '/api/dashboard/session', undefined, undefined, undefined, refresh)));
    }
    async function execute(cycle, pending) {
        const continuation = commandContinuations.get(pending);
        if (pending.kind === 'selection' && continuation && continuation.target.bindingId === pending.body.bindingId) {
            cycle.workQueueTarget = continuation.target;
            cycle.workQueueFilters = continuation.filters;
            cycle.workQueueFocus = continuation.focus;
        }
        if (pending.kind === 'selection') show(cycle, 'loading', false);
        const paths = { initialize: '/api/dashboard/session', selection: '/api/dashboard/selection', logout: '/api/dashboard/logout' };
        const result = await request(cycle, paths[pending.kind], pending.body);
        if (!current(cycle)) return;
        // A definite server rejection ends this command. Network/format/5xx
        // uncertainty retains its exact identity and fields for explicit retry.
        if (result.status >= 400 && result.status < 500) {
            if (unresolved === pending) unresolved = null;
            if (pending.kind === 'selection' && pending.body.bindingId === lastOrganisation()) forgetLastOrganisation();
            requireSuccess(result);
        }
        const value = requireSuccess(result);
        const valid = pending.kind === 'initialize' ? fields(value, ['schemaVersion', 'initialized']) && value.initialized === true :
            pending.kind === 'logout' ? (fields(value, ['schemaVersion', 'loggedOut']) ||
                externalCustomer && fields(value, ['schemaVersion', 'loggedOut', 'signOutUrl']) && providerSignOut(value.signOutUrl)) && value.loggedOut === true :
                fields(value, ['schemaVersion', 'generation', 'selectedBindingId']) && typeof value.generation === 'string' && DIGEST.test(value.generation) &&
                typeof value.selectedBindingId === 'string' && UUID.test(value.selectedBindingId) && value.selectedBindingId === pending.body.bindingId;
        if (!valid || value.schemaVersion !== 1) throw invalid();
        if (unresolved === pending) unresolved = null;
        if (pending.kind === 'logout') {
            forgetLastOrganisation();
            // #1566: end the Microsoft sign-in too when the server offers its sign-out page.
            window.location.assign(externalCustomer ? providerSignOut(value.signOutUrl) || '/login?provider=external' : '/');
            return;
        }
        if (pending.kind === 'selection') cycle.openSelection = true;
        // Original receipts acknowledge commands; they never supply current authority.
        await reconcile(cycle, 0, false);
    }
    // Only Microsoft's own customer sign-out page, returning to this site's login.
    function providerSignOut(value) {
        if (typeof value !== 'string' || typeof window.location.origin !== 'string') return '';
        const back = encodeURIComponent(window.location.origin + '/login?provider=external');
        const match = /^https:\/\/[a-z0-9-]+\.ciamlogin\.com\/[A-Za-z0-9.-]+\/oauth2\/v2\.0\/logout\?post_logout_redirect_uri=([^&#]+)$/.exec(value);
        return match && match[1] === back ? value : '';
    }
    // #695: /dashboard?org=<bindingId> names the organisation to open. Read it
    // once and remove it from the address. The server decides access: a refused
    // or malformed target opens no client and shows the chooser with a notice,
    // never the last-used organisation.
    let organisationTargetTaken = false;
    function takeOrganisationTarget() {
        if (organisationTargetTaken) return null;
        organisationTargetTaken = true;
        let target = null;
        const match = /(?:^\?|&)org=([^&#]*)/.exec(String(window.location.search || ''));
        if (!match) return null;
        try { target = decodeURIComponent(match[1]); } catch (_) { target = ''; }
        try { window.history.replaceState(null, '', String(window.location.pathname || '/dashboard') + String(window.location.hash || '')); } catch (_) { /* keep going */ }
        return target;
    }
    function openOrganisationTarget(cycle, value, target) {
        const refuse = function () {
            // Keep the chooser on later focus/restore: the route must not
            // name a view that would reopen the previously selected client.
            try { window.history.replaceState(null, '', String(window.location.pathname || '/dashboard') + '#organisations'); } catch (_) { /* keep going */ }
            const chooser = begin();
            chooser.organisationTargetRefused = true; chooser.forcePortfolio = true;
            reconcile(chooser, 0, false).catch(function (again) { failure(chooser, again); });
        };
        if (!UUID.test(target)) { refuse(); return; }
        const next = begin();
        try {
            const pending = command('selection', { bindingId: target, expectedGeneration: value.generation, operationId: secureId() });
            execute(next, pending).catch(function (error) {
                // An uncertain (5xx/network) outcome keeps the pending command,
                // so Retry resends this exact selection rather than opening the
                // previously selected organisation.
                if (!current(next) || !error || !(error.status >= 400 && error.status < 500) || error.status === 401) { failure(next, error); return; }
                if (unresolved === pending) unresolved = null;
                refuse();
            });
        } catch (error) { failure(next, error); }
    }
    function resumeLastOrganisation(cycle, value) {
        // Offer this once per page load, only on a plain /dashboard visit.
        // Organisations, Return to organisations and Retry keep the chooser.
        // The reopen is automatic, so an uncertain (5xx/network) failure is not
        // kept for Retry to resend: Retry rereads the session and shows the chooser.
        const offered = resumeOffered;
        resumeOffered = true;
        if (offered || value.purpose !== 'customer' || cycle.forcePortfolio || cycle.openSelection || unresolved ||
            String(window.location.hash || '') !== '' || clientDraft(cycle)) return false;
        const bindingId = lastOrganisation();
        if (!bindingId || archivedBindingIds.has(bindingId) || !(cycle.directoryRows || []).some(function (row) { return row.bindingId === bindingId; })) return false;
        const next = begin();
        try {
            const pending = command('selection', { bindingId: bindingId, expectedGeneration: value.generation, operationId: secureId() });
            execute(next, pending).catch(function (error) {
                if (unresolved === pending) unresolved = null;
                // A definite refusal (other than sign-in) shows the chooser instead.
                if (!current(next) || !error || !(error.status >= 400 && error.status < 500) || error.status === 401) { failure(next, error); return; }
                const chooser = begin();
                reconcile(chooser, 0, false).catch(function (again) { failure(chooser, again); });
            });
        } catch (error) { failure(next, error); }
        return true;
    }
    function cyberListedReady(projection) {
        return Array.isArray(projection?.modules) && projection.modules.some(function (item) {
            return item && item.key === 'cyber_security' && item.state === 'ready';
        });
    }
    function reconcile(cycle, transitions, initializeAllowed) {
        // Initialisation can reconcile again within the same cycle. Track the
        // full chain so focus/restore cannot restart a pending authority check.
        cycle.reconciling = (cycle.reconciling || 0) + 1;
        return reconcileCurrent(cycle, transitions, initializeAllowed).finally(function () { cycle.reconciling -= 1; });
    }
    // #1447. Only after the middle reads and protected assets have passed
    // validation, start the reads the initial page will consume. One read
    // carries a fresh server check of the entire negotiated session.
    async function closingSession(cycle, opening, value, { cyber, improvement, evidence, board, readStatus }) {
        const route = currentRoute(), paths = [];
        if (cyber) {
            if (route === '#evidence' && evidence || route === '#board-reports' && board) {
                paths.push('/api/dashboard/ncsc/assessments?limit=100');
                if (value.liveAssessmentAvailable) paths.push('/api/dashboard/ncsc/assessments?view=current');
                if (route === '#evidence') paths.push(FIRST_PLAN_PAGE);
            } else if ((!route || route === '#overview') && cyber.mountPicture) {
                paths.push(FIRST_PAINT + (improvement ? '&actions=1' : ''));
            } else if (route === '#cyber-security') paths.push('/api/dashboard/ncsc/assessments?limit=50');
        }
        if (paths.length || readStatus) {
            const reads = new Map();
            for (const path of paths) {
                const read = { route, generation: value.generation };
                read.response = pageRead(cycle, path, value.generation, { preload: read, witness: !readStatus && !reads.size });
                read.response.catch(function () {});
                reads.set(path, read);
            }
            // A consultant's status page can confirm the session even on a
            // route without an assessment list. Its rows remain optional.
            const marker = readStatus ? await readStatus(true)
                : sessionWitness(await reads.get(paths[0]).response.catch(() => null));
            if (!current(cycle)) throw invalid();
            if (route === currentRoute() && (!marker || marker === opening.witness)) {
                // A failed page still goes to its usual consumer after a full
                // session check. Never retry it silently or lose its error.
                cycle.firstReads = reads;
                if (marker === opening.witness) return opening;
            } else reads.forEach(read => read.cancel());
        }
        return sessionForReconcile(cycle, OPENING_MESSAGE, OPENING_DETAIL);
    }
    async function reconcileCurrent(cycle, transitions, initializeAllowed) {
        const result = await sessionForReconcile(cycle, OPENING_MESSAGE, OPENING_DETAIL, true);
        if (!current(cycle)) return;
        if (result.status === 409 && initializeAllowed && fields(result.value, ['code']) && result.value.code === 'dashboard_initialization_required') {
            const pending = command('initialize', { operationId: secureId() });
            await execute(cycle, pending);
            return;
        }
        const value = session(requireSuccess(result));
        if (cycle.workQueueTarget && value.selectedBindingId !== cycle.workQueueTarget.bindingId) throw invalid();
        remember(cycle, value);
        const target = value.purpose === 'customer' && value.accountType === 'consultant' ? takeOrganisationTarget() : null;
        if (target !== null) {
            // Already open: keep it. Otherwise ask the server before any client read.
            if (target !== value.selectedBindingId) { resumeOffered = true; openOrganisationTarget(cycle, value, target); return; }
            cycle.openSelection = true;
        } else if (value.purpose === 'customer' && value.accountType === 'consultant' && !cycle.openSelection && addOrganisationReturnPending()) {
            // #693: back from "Sign in again" on Add organisation. Open the
            // organisations list, where the add step reopens, instead of the
            // last organisation's Overview.
            resumeOffered = true; cycle.forcePortfolio = true;
            try { window.history.replaceState(null, '', String(window.location.pathname || '/dashboard') + '#organisations'); } catch (_) { /* keep going */ }
        }
        // Navigation records the chosen view, never authority. Keep it across
        // focus/pageshow rechecks after a consultant selects a client.
        if (cycle.openSelection && value.accountType === 'consultant' && !currentRoute()) {
            window.history.replaceState(null, '', lastOrganisationRoute);
        }
        loadingStage(cycle, OPENING_MESSAGE, OPENING_DETAIL);
        const snapshot = Object.freeze({ generation: value.generation, selectedBindingId: value.selectedBindingId });
        if (value.accountType === 'consultant' && window.location.hash === '#work-queue' && !cycle.openSelection) {
            if (value.workQueueAvailable === true) { mountWorkQueue(cycle); return; }
            window.history.replaceState(null, '', '#organisations');
            cycle.forcePortfolio = true;
        }
        const prefetchProjection = value.selectedBindingId !== null && !(value.accountType === 'consultant' &&
            !cycle.openSelection && (cycle.forcePortfolio || window.location.hash === '#organisations'));
        // The Cyber Security module read starts as soon as the projection lists
        // that module as ready, without waiting for the directory. The fixed
        // protected assets still wait for both reads and the route decision,
        // and nothing mounts before the closing session witness.
        const early = prefetchProjection ? {} : null;
        const canConfirm = value.purpose === 'customer' && typeof result.witness === 'string' && DIGEST.test(result.witness);
        const listed = directory(cycle, value, [], null, undefined, false, early && canConfirm);
        if (early) {
            early.projection = request(cycle, '/api/dashboard/bootstrap', undefined, snapshot.generation).then(requireSuccess);
            // D-013: the module read no longer waits for the projection (one
            // server round trip saved). It is started alongside it, as the focus
            // refresh already does, when this browser last opened this
            // organisation with the module ready. Its outcome is used only if the
            // projection lists the module as ready; otherwise it is discarded.
            const speculative = !cyberReadyHint(value.selectedBindingId) ? null
                : request(cycle, '/api/dashboard/modules/cyber_security', undefined, snapshot.generation)
                    .then(function (result) { return { result: result }; }, function (error) { return { error: error }; });
            early.cyber = early.projection.then(function (projection) {
                if (!current(cycle) || !cyberListedReady(projection)) return null;
                if (!speculative) return request(cycle, '/api/dashboard/modules/cyber_security', undefined, snapshot.generation).then(requireSuccess);
                return speculative.then(function (outcome) {
                    if (outcome.error) throw outcome.error;
                    return requireSuccess(outcome.result);
                });
            });
            [early.projection, early.cyber, listed].forEach(function (work) { work.catch(function () {}); });
        }
        // Both reads depend only on this fresh session. Reconciliation failure
        // disposes the cycle and cancels siblings; neither response admits the protected shell.
        const middle = early ? await Promise.all([listed, early.projection]) : [await listed];
        if (!current(cycle)) return;
        const readStatus = middle[0];
        if (value.selectedBindingId === null || value.accountType === 'consultant' && !cycle.openSelection && (cycle.forcePortfolio || window.location.hash === '#organisations')) {
            if (readStatus) await readStatus();
            if (!current(cycle)) return;
            if (resumeLastOrganisation(cycle, value)) return;
            cycle.busy = false; show(cycle, 'selection'); return;
        }
        // Navigation may change while directory reads are pending. Keep the
        // existing final route decision and fetch if it now opens an organisation.
        const projection = prefetchProjection ? middle[1] :
            requireSuccess(await request(cycle, '/api/dashboard/bootstrap', undefined, snapshot.generation));
        if (!current(cycle)) return;
        // These generation-bound reads are independent. Wait for both before
        // validating or mounting; the final session witness still gates display.
        const prefetchCyber = cyberListedReady(projection);
        loadingStage(cycle, OPENING_MESSAGE, OPENING_DETAIL);
        const prepared = await Promise.all([assets(cycle), early ? early.cyber : prefetchCyber
            ? request(cycle, '/api/dashboard/modules/cyber_security', undefined, snapshot.generation).then(requireSuccess)
            : Promise.resolve(null)]);
        if (!current(cycle)) return;
        const factory = window.NoFriesDashboard;
        if (!factory || typeof factory.validate !== 'function' || typeof factory.mount !== 'function') throw invalid();
        const model = factory.validate(projection);
        if (model.admissionGranted !== false || model.providerAccessGranted !== false) throw invalid();
        cycle.selectedOrganisationName = model.context.displayName;
        const cyberReady = model.modules.some(function (item) { return item.key === 'cyber_security' && item.state === 'ready'; });
        const gateOwnExports = value.questionnaireExportGateAvailable === true && value.accountType === 'company' && model.audience !== 'Scoped advisor';
        const cyber = cyberReady ? await cyberOptions(cycle, snapshot, model.context.organisationId, prepared[1], gateOwnExports) : null;
        const improvementReady = model.modules.some(function (item) { return item.key === 'improvement_plan' && item.state === 'ready'; });
        const improvement = improvementReady ? improvementOptions(cycle, snapshot, model.context.organisationId, cyber) : null;
        const evidenceReady = model.modules.some(function (item) { return item.key === 'evidence' && item.state === 'ready'; });
        const adminReportPreview = value.purpose === 'customer' && value.accountType === 'company' &&
            model.audience === 'IT manager' && prepared[1]?.presentationMode === 'editable' &&
                ['nf-nist-csf-2-0-core', 'nf-iso-27001-2022-readiness'].every(id => cyber?.paidFrameworks?.some(ref => ref.profileId === id));
        const evidencePage = evidenceReady && improvement ? evidencePageOptions(cycle, snapshot, cyber, adminReportPreview) : null;
        const boardReady = model.modules.some(function (item) { return item.key === 'board_reports' && item.state === 'ready'; });
        // #1082, #1083: customer sessions only; editors and admins can save, the server checks again.
        const toolReady = function (key) { return value.purpose === 'customer' && model.modules.some(function (item) { return item.key === key && item.state === 'ready'; }); };
        const toolWrite = model.audience === 'IT manager';
        const aiPage = toolReady('ai_governance') ? aiGovernancePageOptions(cycle, snapshot, toolWrite) : null;
        const itPage = toolReady('it_optimisation') ? itOptimisationPageOptions(cycle, snapshot, toolWrite) : null;
        const reviewPage = toolReady('supplier_review') && window.NoFriesSupplierReviewRegister ? supplierReviewPage(cycle, snapshot, model.context.organisationId, Boolean(aiPage)) : null;
        const requirementsPage = toolReady('own_requirements') && window.NoFriesOwnRequirementsRegister ? ownRequirementsPage(cycle, snapshot,
            gateOwnExports, evidencePage?.readQuestionnaireSources || cyber?.readQuestionnaireSources) : null;
        const privacyPage = toolReady('nz_privacy_register') && window.NoFriesNzPrivacyRegisters ? privacyRegistersPage(cycle, snapshot) : null;
        const readinessMounts = {};
        for (const tool of window.NoFriesDashboardRegistry?.readinessChecks || []) {
            const original = window[tool.component];
            const component = tool.key === 'au_privacy' && typeof original?.mount === 'function' && toolWrite && value.purpose === 'customer'
                ? auPrivacyComponent(original, cycle, snapshot, model.context.organisationId, prepared[1], toolReady('ai_governance')) : original;
            if (toolReady(tool.key) && typeof component?.mount === 'function') {
                // The NZ drill shares the existing paid plan. All reads use the selected generation.
                const drillAvailable = tool.key === 'nz_privacy' && toolWrite &&
                    cyber && prepared[1]?.nzPrivacyBreachDrill === true;
                const checkDrillAccess = drillAvailable ? async function () {
                    const fresh = requireSuccess(await request(cycle, '/api/dashboard/modules/cyber_security', undefined, snapshot.generation));
                    return readinessSelectionCurrent(cycle, snapshot) && fresh.context?.organisationId === model.context.organisationId &&
                        fresh.nzPrivacyBreachDrill === true && cyberContract(fresh) === cycle.cyberContract;
                } : null;
                readinessMounts[tool.key] = readinessCheck(cycle, snapshot, tool, component, toolWrite, checkDrillAccess);
            }
        }
        const boardTools = [...(window.NoFriesDashboardRegistry?.readinessChecks || []).filter(tool => readinessMounts[tool.key]),
            ...(aiPage ? [{ key: 'ai_governance', route: 'ai-governance', label: 'AI use check' }] : []),
            ...(itPage ? [{ key: 'it_optimisation', route: 'it-optimisation', label: 'IT review' }] : [])];
        const boardPage = boardReady && cyber ? boardReportsPageOptions(cycle, snapshot, cyber, improvement, boardTools,
            value.representativeDetailsAvailable === true ? detailsPort(cycle, snapshot) : null) : null;
        const witnessed = canConfirm ? await closingSession(cycle, result, value, { cyber, improvement, evidence: evidencePage, board: boardPage, readStatus })
            : await sessionForReconcile(cycle, OPENING_MESSAGE, OPENING_DETAIL);
        const fresh = session(requireSuccess(witnessed));
        if (!current(cycle)) return;
        if (!sameSession(value, fresh)) {
            if (transitions >= MAX_RECONCILIATIONS) throw invalid();
            const next = begin(undefined, cycle.inline || undefined);
            next.workQueueTarget = cycle.workQueueTarget;
            next.workQueueFilters = cycle.workQueueFilters;
            next.workQueueFocus = cycle.workQueueFocus;
            reconcile(next, transitions + 1, false).catch(function (error) { failure(next, error); });
            return;
        }
        remember(cycle, fresh);
        // The genuine shell creates its own main landmark. The generic entry
        // owns that role only while no protected shell is mounted.
        elements.entry.removeAttribute('role');
        cycle.cyber = !!cyber;
        saveCyberReadyHint(value.selectedBindingId, cycle.cyber);
        cycle.improvement = !!improvement;
        cycle.displayContract = displayContract(model);
        controller = factory.mount(elements.app, model, { window: window, initialRoute: currentRoute(),
            ...(fresh.purpose === 'customer' ? { settingsAccount: { name: fresh.accountName, label: fresh.accountLabel } } : {}),
            ...(fresh.accountType === 'consultant' ? { onOpenOrganisations: function () { return openOrganisations(cycle); } } : {}),
            ...(skipLink ? { omitSkipLink: true } : {}),
            ...(cyber ? { mountCyber: cyber } : {}),
            ...(cyber && cyber.paidFrameworks ? { paidFrameworks: cyber.paidFrameworks, paidHost: cyber.paidHost,
                openFrameworkEnquiry: (link, ref, plan) => openFrameworkEnquiry(cycle, snapshot, cyber.paidFrameworks, link, ref, plan) } : {}),
            ...(cyber && cyber.mountPicture ? { mountPicture: cyber.mountPicture } : {}),
            ...(cyber && typeof cyber.readBaseline === 'function' ? { readBaseline: function () { return cyber.readBaseline(); } } : {}),
            ...(improvement ? { mountImprovement: improvement } : {}),
            ...(evidencePage ? { mountEvidence: evidencePage,
                showEvidenceConnections: fresh.purpose === 'customer' && fresh.accountType === 'company' &&
                    model.audience === 'IT manager' && prepared[1]?.presentationMode === 'editable' &&
                ['nf-nist-csf-2-0-core', 'nf-iso-27001-2022-readiness'].every(id => cyber?.paidFrameworks?.some(ref => ref.profileId === id)) } : {}),
            ...(boardPage ? { mountBoardReports: boardPage } : {}),
            ...(reviewPage ? { mountSupplierReview: reviewPage } : {}),
            ...(requirementsPage ? { mountOwnRequirements: requirementsPage } : {}),
            ...(privacyPage ? { mountPrivacyRegisters: privacyPage } : {}),
            readinessMounts, readOverviewCheck: item => readOverviewCheck(cycle, snapshot, item),
            readToolCheckStatus: (key, onPicker) => {
                if (!(aiPage && key === 'ai_governance' || itPage && key === 'it_optimisation' ||
                    Object.hasOwn(readinessMounts, key))) throw invalid();
                return readToolCheckStatus(cycle, snapshot, key, onPicker, toolWrite);
            },
            ...(aiPage ? { mountAiGovernance: aiPage } : {}),
            ...(itPage ? { mountItOptimisation: itPage } : {}),
            ...(fresh.representativeDetailsAvailable === true ? { representativeDetails: detailsPort(cycle, snapshot) } : {}),
            ...(fresh.contactRequestsAvailable === true ? { contactRequest: contactSender(cycle, snapshot) } : {}),
            ...(fresh.organisationProfileAvailable === true ? { organisationProfile: profilePort(cycle, snapshot) } : {}),
            ...(fresh.shareLinksAvailable === true ? { shareLinks: sharePort(cycle, snapshot, cyber) } : {}),
            ...(fresh.purpose === 'customer' && window.NoFriesApiKeysPanel ? { apiKeys: apiKeysOption(cycle, snapshot) } : {}),
            ...(fresh.purpose === 'customer' && window.NoFriesWebhooksPanel ? { webhooks: webhooksOption(cycle, snapshot) } : {}),
            ...(fresh.consultantsAvailable === true ? { consultants: consultantPort(cycle, snapshot) } : {}),
            ...(fresh.activityAvailable === true ? { activity: activityPort(cycle, snapshot) } : {}),
            ...(fresh.purpose === 'customer' && securityBases.length ? { accountSecurity: securityPort(cycle) } : {}) });
        // Picker cards start in mount's first microtask. Discard unclaimed
        // responses before any subsequent navigation, retry or refresh.
        if (cycle.firstReads) Promise.resolve().then(function () {
            cycle.firstReads.forEach(read => read.cancel());
            cycle.firstReads = null;
        });
        if (!controller || typeof controller.destroy !== 'function') throw invalid();
        if (cycle.openSelection && fresh.purpose === 'customer') saveLastOrganisation(fresh.selectedBindingId, fresh.expiresAt);
        elements.app.hidden = false;
        cycle.busy = false;
        show(cycle, 'ready');
        if (restoreExampleFocus) {
            restoreExampleFocus = false;
            const key = window.history.state && window.history.state.nofriesExampleFocus;
            if (window.location.hash === '#cyber-security' && ['nist', 'iso'].includes(key)) {
                const link = document.getElementById('framework-example-' + key);
                if (link && elements.app.contains(link)) link.focus();
            }
        }
        if (fresh.accountType === 'consultant') portfolioControls(cycle);
    }
    let enquiryScripts;
    function loadEnquiryScripts(template) {
        if (enquiryScripts) return enquiryScripts;
        function load(src, integrity) {
            return new Promise((resolve, reject) => {
                if (!/^sha256-[A-Za-z0-9+/]{43}=$/.test(integrity || '')) { reject(invalid()); return; }
                const script = document.createElement('script');
                const timer = window.setTimeout(() => finish(false), REQUEST_MS);
                function finish(ok) {
                    window.clearTimeout(timer); script.onload = null; script.onerror = null;
                    script.remove(); if (ok) resolve(); else reject(invalid());
                }
                script.src = src; script.integrity = integrity; script.crossOrigin = 'anonymous';
                script.referrerPolicy = 'no-referrer'; script.dataset.enquiryForm = 'true';
                script.onload = () => finish(true); script.onerror = () => finish(false);
                document.head.append(script);
            });
        }
        enquiryScripts = Promise.all([load('/js/contact.js', template.dataset.contact),
            load('/js/enquiry-availability.js', template.dataset.availability)]).catch(error => { enquiryScripts = null; throw error; });
        return enquiryScripts;
    }
    function openFrameworkEnquiry(cycle, snapshot, included, link, ref, plan) {
        const template = document.getElementById('frameworkEnquiryForm');
        const registry = window.NoFriesDashboardRegistry;
        const isLocked = row => !included.some(grant => registry.sameFramework(row, grant));
        // #1132: the offer card can ask for both locked checks in one enquiry.
        const bundle = ref && Array.isArray(ref.bundle) ? registry.paidFrameworks.filter(row => isLocked(row) && ref.bundle.some(item => registry.sameFramework(row, item))) : null;
        const locked = bundle ? (bundle.length > 1 ? { label: 'the organisation paid assessment plan' } : bundle[0] || null)
            : registry.paidFrameworks.find(row => registry.sameFramework(row, ref) && isLocked(row));
        const live = () => current(cycle) && !cycle.busy && !cycle.authorityPending && !cycle.revalidating && !cycle.quietRefreshFailed &&
            !unresolved && Date.parse(cycle.session?.expiresAt) > Date.now() && snapshot.selectedBindingId !== null &&
            cycle.session.selectedBindingId === snapshot.selectedBindingId && cycle.session.generation === snapshot.generation &&
            link.isConnected && elements.app.contains(link);
        if (!template || !locked || !live() || !['monthly', 'annual'].includes(plan)) return false;
        const dialog = document.createElement('dialog');
        if (typeof dialog.showModal !== 'function') return false;
        dialog.className = 'ncsc-leave-dialog framework-enquiry'; dialog.setAttribute('aria-labelledby', 'frameworkEnquiryTitle');
        const title = document.createElement('h2'); title.id = 'frameworkEnquiryTitle'; title.textContent = 'Ask No Fries';
        const close = document.createElement('button'); close.type = 'button'; close.className = 'dashboard-button dashboard-button-secondary';
        close.textContent = 'Close'; close.addEventListener('click', () => dialog.close());
        const notice = document.createElement('p'); notice.setAttribute('role', 'status'); notice.textContent = 'Opening the enquiry form…';
        dialog.append(title, close, notice); link.parentElement.append(dialog);
        dialog.addEventListener('close', () => dialog.remove(), { once: true });
        dialog.showModal();
        const currentForm = () => dialog.open && dialog.isConnected && live();
        loadEnquiryScripts(template).then(() => {
            if (!currentForm()) { if (dialog.open) dialog.close(); return; }
            notice.remove(); dialog.append(template.content.cloneNode(true));
            return window.mountEnquiryForm(dialog, { framework: locked.label + ' on the ' + plan + ' plan',
                organisation: cycle.session.accountType === 'consultant' ? cycle.selectedOrganisationName : '', current: currentForm });
        }).catch(() => {
            if (!currentForm()) return;
            const fallback = document.createElement('a'); fallback.href = '/contact.html'; fallback.textContent = 'Open the contact form';
            notice.textContent = 'The enquiry form could not open here.'; dialog.replaceChildren(title, close, notice, fallback);
        });
        return true;
    }
    function clientSetupControls(cycle) {
        const section = document.createElement('section'); section.id = 'clientSetupControls'; section.className = 'client-workspace';
        const heading = document.createElement('h2'); heading.textContent = 'Add organisation';
        const content = document.createElement('div'), status = document.createElement('p');
        content.className = 'client-workspace-content'; status.className = 'client-workspace-status'; status.setAttribute('role', 'status');
        section.setAttribute('aria-labelledby', 'clientWorkspaceHeading'); heading.id = 'clientWorkspaceHeading';
        section.append(heading, content, status); elements.chooser.append(section);
        let csrf, requestId, pending = null, captureForm = null,
            listCursor = cycle.clientDraft?.listCursor || null, unlimitedList = false, writesClosed = false;
        const clientNames = new Map();
        cycle.captureClientDraft = function () {
            if (pending) return { pending: pending, listCursor: listCursor,
                generation: cycle.session.generation, bindingId: cycle.session.selectedBindingId };
            return captureForm ? captureForm() : null;
        };
        function element(tag, text) { const node = document.createElement(tag); if (text) node.textContent = text; return node; }
        // 10 Dec 2026: show accepted text with its own headings and lists,
        // every line verbatim as text. Texts without blank lines keep the old box.
        function legalText(text) {
            if (text.indexOf('\n\n') === -1) { const plain = element('p', text); plain.className = 'client-signup-terms'; return plain; }
            const box = element('div'); box.className = 'client-signup-terms client-legal-structured';
            const lines = text.split('\n'); let list = null;
            lines.forEach(function (line, index) {
                const value = line.trim();
                if (!value) { list = null; return; }
                if (value.indexOf('- ') === 0) {
                    if (!list) { list = element('ul'); box.append(list); }
                    list.append(element('li', value.slice(2))); return;
                }
                list = null;
                const next = (lines[index + 1] || '').trim();
                const heading = /^\d{1,2}\. [^.]{1,60}$/.test(value) ||
                    value.length <= 40 && !/[.:;,]$/.test(value) && (index === 0 || next.indexOf('- ') === 0);
                box.append(element(heading ? 'h5' : 'p', value));
            });
            return box;
        }
        function button(label, action) { const node = element('button', label); node.type = 'button'; node.className = 'client-action'; node.addEventListener('click', action); return node; }
        function available() { return current(cycle) && !cycle.busy && !cycle.authorityPending && !unresolved; }
        function envelope(result) {
            const response = requireSuccess(result);
            if (!fields(response, ['state','csrfToken']) || typeof response.csrfToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(response.csrfToken)) throw invalid();
            return response;
        }
        function clientList(state) {
            const unlimited = state?.remaining === null;
            if (!fields(state, unlimited ? ['status','clients','remaining','nextCursor'] : ['status','clients','remaining']) ||
                !['clients','clients_read_only'].includes(state.status) || state.status === 'clients_read_only' && !unlimited || !Array.isArray(state.clients) ||
                (unlimited ? state.clients.length > 50 || state.nextCursor !== null &&
                    (typeof state.nextCursor !== 'string' || !/^[A-Za-z0-9_-]{1,16384}$/.test(state.nextCursor))
                    : !Number.isSafeInteger(state.remaining) || state.remaining < 0 ||
                        state.remaining > Number.MAX_SAFE_INTEGER - state.clients.length)) throw invalid();
            const ids = new Set();
            state.clients.forEach(function (client) {
                // discardable is sent only when the server can discard drafts (#151);
                // archived and bindingId only for a set-up client when it can archive (#730).
                const discard = Object.prototype.hasOwnProperty.call(client, 'discardable');
                const archive = Object.prototype.hasOwnProperty.call(client, 'archived');
                if (!fields(client, ['requestId','organisationName','status'].concat(discard ? ['discardable'] : [], archive ? ['archived','bindingId'] : [])) || !UUID.test(client.requestId) ||
                    !validLabel(client.organisationName) || discard && typeof client.discardable !== 'boolean' ||
                    archive && (client.status !== 'ready' || typeof client.archived !== 'boolean' || !UUID.test(client.bindingId)) ||
                    !['ready','pending','details_required'].includes(client.status) || ids.has(client.requestId)) throw invalid();
                ids.add(client.requestId);
            });
            return state.clients;
        }
        const REFUSALS = { starter_client_limit: 'This account has reached its limit of 25 client organisations, including discarded drafts, so this client was not set up. Contact support if you need more.',
            starter_client_discarded: 'This draft has been discarded.', starter_client_not_draft: 'This organisation is not a draft, so it was not discarded.',
            starter_client_not_archivable: 'Only a set-up client can be archived or restored, so nothing changed.' };
        // #730: archive or restore a set-up client. Nothing is deleted; the
        // client leaves the organisation list until it is restored.
        function manageClients(clients, readOnly) {
            const managed = clients.filter(function (client) { return typeof client.archived === 'boolean'; });
            if (!managed.length) return null;
            const box = element('details'); box.className = 'client-manage'; box.id = 'clientManage';
            const archivedCount = managed.filter(function (client) { return client.archived; }).length;
            box.append(element('summary', 'Manage clients' + (archivedCount ? ' (' + archivedCount + ' archived)' : '')),
                element('p', 'Archive a client you no longer work with to take it out of your organisation list. Its answers and results are kept, and you can restore it at any time.'));
            [false, true].forEach(function (archivedGroup) {
                const group = managed.filter(function (client) { return client.archived === archivedGroup; });
                if (!group.length) return;
                box.append(element('h3', archivedGroup ? 'Archived clients' : 'Active clients'));
                const list = element('ul'); list.className = 'client-workspace-list';
                box.append(list);
                group.forEach(function (client) {
                    const row = element('li'); row.className = 'client-manage-row'; row.classList.add('client-workspace-row');
                    row.append(element('strong', client.organisationName));
                    if (!readOnly) {
                        const action = button(archivedGroup ? 'Restore' : 'Archive', function () {
                            if (available()) run({ action: archivedGroup ? 'restore' : 'archive', requestId: client.requestId });
                        });
                        action.setAttribute('aria-label', (archivedGroup ? 'Restore client: ' : 'Archive client: ') + client.organisationName);
                        row.append(action);
                    }
                    list.append(row);
                });
            });
            return box;
        }
        // Discard asks once more in the row itself before sending anything.
        function discardAction(row, client) {
            const discard = button('Discard draft', function () {
                if (!available()) return;
                const question = element('p', 'Discard this draft? It will be removed from your list. This cannot be undone.');
                question.className = 'client-discard-confirm';
                // Unsent details in an open form are guarded exactly as Resume and Cancel do.
                const yes = button('Yes, discard draft', function () {
                    if (available() && confirmClientDiscard(cycle)) run({ action: 'discard', requestId: client.requestId });
                });
                const keep = button('Keep draft', function () { question.remove(); yes.remove(); keep.remove(); discard.hidden = false; discard.focus(); });
                yes.setAttribute('aria-label', 'Yes, discard draft: ' + client.organisationName);
                discard.hidden = true; row.append(question, yes, keep); keep.focus();
            });
            discard.setAttribute('aria-label', 'Discard draft: ' + client.organisationName);
            return discard;
        }
        function hideSavedActions() {
            elements.choices.querySelectorAll('.client-workspace-row').forEach(function (row) {
                row.querySelectorAll('button').forEach(function (action) { action.remove(); });
            });
        }
        function recoverClient() {
            hideSavedActions();
            const savedId = pending.requestId;
            status.textContent = (pending.action === 'accept' ? 'Acceptance is not confirmed. Check this saved client before accepting again. '
                : 'Client setup is not confirmed. Check and resume this saved client. ')
                + 'We will use any recorded acceptance to finish setup, or return to the same terms.';
            content.replaceChildren(button('Check and resume saved setup', function () { run({ action: 'resume', requestId: savedId }); }));
        }
        async function run(body, cursor) {
            if (!available() || body && writesClosed) return;
            section.classList.remove('client-workspace-start');
            cycle.clientMutationPending = !!body;
            cycle.clientReadPending = !body;
            cycle.busy = true; section.setAttribute('aria-busy', 'true');
            const controls = Array.from(content.querySelectorAll('button')).concat(Array.from(content.querySelectorAll('input')));
            const disabled = controls.map(function (control) { const previous = control.disabled; control.disabled = true; return [control, previous]; });
            let submitted = false, savingNotice;
            status.textContent = body ? 'Saving your progress…' : 'Checking your saved client organisations…';
            if (body) {
                pending = body; requestId = body.requestId;
                if (body.action === 'create' && validLabel(body.organisationName)) clientNames.set(requestId, body.organisationName);
            }
            try {
                if (body?.action === 'accept') {
                    // A read checks recent identity just before the deliberate
                    // submission. It does not renew proof or authorise consent;
                    // the server rechecks every durable boundary afterwards.
                    status.textContent = 'Confirming your sign-in before submitting acceptance…';
                    const fresh = envelope(await request(cycle, '/api/customer-signup/clients' +
                        (unlimitedList ? '?requestId=' + body.requestId : ''), undefined, undefined, csrf));
                    if (!current(cycle)) return;
                    const freshClients = clientList(fresh.state);
                    if (fresh.state.status === 'clients_read_only') {
                        pending = null; cycle.clientDraft = null; render(fresh.state); return;
                    }
                    const client = freshClients.find(function (item) { return item.requestId === body.requestId; });
                    if (!client || client.status === 'details_required') throw invalid();
                    csrf = fresh.csrfToken;
                    if (client.status === 'ready') { pending = null; render({ status: 'ready', organisationName: client.organisationName }, body.requestId); return; }
                    status.textContent = 'Recording your acceptance and opening this client dashboard…';
                }
                submitted = !!body;
                const selectedCursor = cursor === undefined ? listCursor : cursor;
                const path = '/api/customer-signup/clients' + (!body && selectedCursor ? '?cursor=' + encodeURIComponent(selectedCursor) : '');
                if (clientSetupWrite(path, body)) {
                    savingNotice = window.setTimeout(function () {
                        if (current(cycle)) status.textContent = 'Still saving this client setup. Please keep this page open.';
                    }, 8000);
                }
                let result = await request(cycle, path, body, undefined, csrf), refusal = null;
                window.clearTimeout(savingNotice);
                if (!current(cycle)) return;
                if (result.status === 409 && fields(result.value, ['code']) &&
                    ['starter_client_limit', 'starter_details_locked', 'starter_client_discarded', 'starter_client_not_draft',
                        'starter_client_not_archivable'].includes(result.value.code)) {
                    // These closed responses definitively reject this command.
                    // Reconcile with GET; never repeat it or restore its form.
                    pending = null; captureForm = null; cycle.clientDraft = null;
                    listCursor = null;
                    content.replaceChildren(); status.textContent = 'Client setup changed. Checking your current client organisations…';
                    refusal = REFUSALS[result.value.code] || null;
                    result = await request(cycle, '/api/customer-signup/clients', undefined, undefined, csrf);
                }
                const response = envelope(result);
                if (!current(cycle)) return;
                const previous = pending;
                if (!body) {
                    if (response.state?.remaining === null && response.state.nextCursor !== null &&
                        response.state.nextCursor === selectedCursor) throw invalid();
                    listCursor = selectedCursor;
                }
                csrf = response.csrfToken; render(response.state, body && body.requestId);
                // A new client setup is now a saved draft: say so before the terms.
                if (body?.action === 'create' && response.state?.status === 'terms') status.textContent = 'Draft saved. Two steps left before this client dashboard is created.';
                const listed = ['clients', 'clients_read_only'].includes(response.state?.status);
                if (body?.action === 'archive' && !refusal && listed) status.textContent = 'Client archived. You can restore it under Manage clients.';
                if (body?.action === 'restore' && !refusal && listed) status.textContent = 'Client restored to your organisation list.';
                if (refusal) status.textContent = refusal;
                if (!body && cursor !== undefined) {
                    const firstRow = Array.from(elements.choices.children).find(function (row) {
                        return row.classList.contains('client-workspace-row') && !row.hidden && row.querySelector('button');
                    });
                    const firstAction = firstRow && firstRow.querySelector('button');
                    heading.tabIndex = -1;
                    (firstAction || (hasDirectorySearch && !directorySearchControls.hidden ? directorySearch : heading)).focus();
                }
                if (pending === previous) pending = null;
            } catch (error) {
                if (!current(cycle)) return;
                if ([401, 403].includes(error.status)) {
                    pending = null; captureForm = null; cycle.clientDraft = null; clientNames.clear(); content.replaceChildren();
                    elements.choices.querySelectorAll('.client-workspace-row').forEach(function (row) { row.remove(); });
                    filterDirectory(cycle);
                }
                if (error.status === 401) {
                    const adding = !body || body.action === 'create';
                    const typed = body?.action === 'create' && body.details
                        ? { requestId: body.requestId, values: { organisationName: body.organisationName, name: body.details.name,
                            role: body.details.role, address: body.details.address, registrationId: body.details.registrationId } } : null;
                    const confirmation = element('h3', 'Confirm your sign-in to continue'); confirmation.tabIndex = -1; content.append(confirmation);
                    status.textContent = body?.action === 'accept'
                        ? submitted ? 'Acceptance is not confirmed. Sign in again, then check the same saved client before accepting again.'
                            : 'This attempt has not submitted acceptance. Sign in again, then open the same saved client to check its status and continue.'
                        : adding ? 'Adding an organisation needs a fresh sign-in to protect your account.'
                        : 'Sign in again to confirm your identity before setting up clients. Open the saved client afterwards to check its recorded progress.';
                    content.append(element('p', adding
                        ? 'After you sign in, you come back to this step to add the organisation.'
                        : 'You will be asked to sign in again. Afterwards you come back to your organisations to resume this step.'));
                    const link = element('a', 'Sign in again to continue');
                    link.href = customerReauthentication; link.className = 'client-action client-action-primary';
                    if (adding) link.addEventListener('click', function () { rememberAddOrganisation(typed); });
                    content.append(link);
                    confirmation.focus();
                    return;
                }
                if (pending && ['accept','resume'].includes(pending.action)) { recoverClient(); return; }
                if (pending) hideSavedActions();
                status.textContent = pending ? 'We could not confirm this step. Retry to check the same request.'
                    : 'We could not load your current client organisations. Retry to refresh the list.';
                const retry = button('Retry', function () { retry.remove(); run(pending || undefined, cursor); }); content.replaceChildren(retry);
            } finally {
                window.clearTimeout(savingNotice);
                if (current(cycle)) {
                    disabled.forEach(function (entry) { entry[0].disabled = entry[1]; });
                    cycle.busy = false; section.setAttribute('aria-busy', 'false');
                    cycle.clientMutationPending = false; cycle.clientReadPending = false;
                }
            }
        }
        function form(existing, draft) {
            if (writesClosed) return;
            if (!draft && !confirmClientDiscard(cycle)) return;
            section.classList.remove('client-workspace-start');
            requestId = draft ? draft.requestId : existing ? existing.requestId : secureId(); content.replaceChildren();
            const form = element('form'); form.className = 'consultant-client-form'; const inputs = {};
            const signInNotice = element('p', 'No Fries may ask you to sign in to Microsoft again when setting up a client. You can then return to your details and tick the authority box again.');
            signInNotice.id = 'client-signin-notice';
            [['organisationName','Client organisation name',120],['name','Your full name',160],['role','Your role for this client',120],
                ['address','Client business address',500],['registrationId','NZBN (optional)',160]].forEach(function (field) {
                const label = element('label', field[1]), input = element('input'); input.type = 'text'; input.name = field[0];
                input.maxLength = field[2]; input.required = field[0] !== 'registrationId'; label.append(input);
                if (field[0] === 'registrationId') {
                    const help = element('span', 'The client organisation’s New Zealand Business Number, if it has one.');
                    help.className = 'field-help'; help.setAttribute('id', 'client-nzbn-help');
                    input.setAttribute('aria-label', field[1]); input.setAttribute('aria-describedby', 'client-nzbn-help'); label.append(help);
                }
                form.append(label); inputs[field[0]] = input;
            });
            const authority = element('label', 'I am authorised to set up this dashboard and accept the terms for this client.');
            const confirmed = element('input'); confirmed.type = 'checkbox'; confirmed.required = true; authority.prepend(confirmed); form.append(authority);
            const submit = element('button', 'Review client terms'); submit.type = 'submit'; submit.className = 'client-action client-action-primary'; form.append(submit);
            form.append(button('Cancel', function () {
                if (!available() || !confirmClientDiscard(cycle)) return;
                captureForm = null; cycle.clientDraft = null;
                run().then(function () {
                    if (!current(cycle)) return;
                    const add = content.querySelector('.client-action-primary');
                    heading.tabIndex = -1;
                    (add || heading).focus();
                });
            }));
            form.addEventListener('submit', function (event) {
                event.preventDefault(); if (!confirmed.checked || cycle.busy) return;
                const details = {}; ['name','role','address','registrationId'].forEach(function (k) { details[k] = inputs[k].value; }); details.authorityConfirmed = true;
                run({ action: 'create', requestId: requestId, organisationName: inputs.organisationName.value, details: details });
            });
            inputs.organisationName.setAttribute('aria-describedby', signInNotice.id);
            content.append(signInNotice, form); inputs.organisationName.focus();
            if (existing) { inputs.organisationName.value = existing.organisationName; inputs.organisationName.readOnly = true; }
            if (draft) {
                Object.keys(inputs).forEach(function (key) { inputs[key].value = draft.values[key]; });
                confirmed.checked = draft.authorityConfirmed;
            }
            captureForm = function () {
                if (pending || cycle.busy) return null;
                const values = {}; Object.keys(inputs).forEach(function (key) { values[key] = inputs[key].value; });
                return { requestId: requestId, existing: !!existing, values: values, authorityConfirmed: confirmed.checked, listCursor: listCursor,
                    dirty: !!confirmed.checked || Object.keys(inputs).some(function (key) {
                        return !(existing && key === 'organisationName') && !!values[key];
                    }),
                    generation: cycle.session.generation, bindingId: cycle.session.selectedBindingId };
            };
        }
        function render(state, responseRequestId) {
            captureForm = null;
            section.classList.remove('client-workspace-start');
            content.replaceChildren(); status.textContent = '';
            if (['clients','clients_read_only'].includes(state?.status)) {
                section.classList.add('client-workspace-start');
                const clients = clientList(state);
                const readOnly = state.status === 'clients_read_only';
                writesClosed = readOnly;
                if (readOnly) csrf = null;
                heading.textContent = readOnly ? 'Saved organisation setups' : 'Add organisation';
                unlimitedList = state.remaining === null;
                // Only the directory grants ready workspaces. Saved setup
                // records contribute incomplete rows to the same list.
                elements.choices.querySelectorAll('.client-workspace-row').forEach(function (row) { row.remove(); });
                elements.choices.querySelectorAll('.consultant-organisation-empty').forEach(function (row) { row.remove(); });
                let incomplete = 0;
                clientNames.clear();
                archivedBindingIds = new Set(clients.filter(function (client) { return client.archived === true; })
                    .map(function (client) { return client.bindingId; }));
                // A fresh visit reopens the last organisation before this list is read,
                // so an archived client is not kept as the one to reopen.
                if (archivedBindingIds.has(lastOrganisation())) forgetLastOrganisation();
                clients.forEach(function (client) {
                    clientNames.set(client.requestId, client.organisationName);
                    if (client.status === 'ready') return;
                    incomplete += 1;
                    const row = element('div'); row.className = 'client-workspace-row';
                    row.dataset.requestId = client.requestId;
                    row.append(element('h3', client.organisationName), element('p', 'Draft, not yet set up · ' +
                        (client.status === 'details_required' ? 'client details needed' : 'check terms and completion status')));
                    let action;
                    if (!readOnly && client.status === 'details_required') action = button('Resume', function () { if (available()) form(client); });
                    if (!readOnly && client.status === 'pending') action = button('Resume', function () {
                        if (!available() || !confirmClientDiscard(cycle)) return;
                        run({ action: 'resume', requestId: client.requestId });
                    });
                    if (action) { action.setAttribute('aria-label', (client.status === 'pending' ? 'Resume setup: ' : 'Resume details: ') + client.organisationName); row.append(action); }
                    if (!readOnly && client.discardable === true) row.append(discardAction(row, client));
                    elements.choices.append(row);
                });
                const shownDirectory = (cycle.directoryRows || []).filter(function (row) { return !archivedBindingIds.has(row.bindingId); });
                if (!shownDirectory.length && !incomplete) {
                    const empty = element('p', archivedBindingIds.size ? 'All your clients are archived. Restore one under Manage clients.'
                        : 'No organisations available yet.'); empty.className = 'consultant-organisation-empty';
                    elements.choices.append(empty);
                }
                cycle.clientHasMore = unlimitedList && state.nextCursor !== null;
                filterDirectory(cycle);
                if (readOnly) content.append(element('p', 'Your saved organisation setups have been kept. Further setup steps are currently unavailable.'));
                else if (unlimitedList || state.remaining > 0) {
                    content.append(element('p', unlimitedList ? 'There is no product limit on the number of organisations you can manage. Each organisation needs its own authorised access and agreed scope.'
                        : 'You can add ' + state.remaining + (state.remaining === 1 ? ' more client organisation.' : ' more client organisations.')));
                    const first = !clients.length && listCursor === null && !cycle.clientHasMore &&
                        !cycle.directoryHasMore && cycle.directoryRows.length <= 1;
                    const add = button(first ? 'Add your first client' : 'Add organisation', function () { if (available()) form(); });
                    if (first) add.id = 'clientSetupFirstAdd';
                    add.classList.add('client-action-primary'); content.append(add);
                } else {
                    content.append(element('p', 'You cannot add more client organisations.'));
                    // #721: say what to do at the limit instead of stopping there.
                    const more = element('p', 'Need more clients? '), ask = element('a', 'Contact us');
                    ask.href = '/contact.html'; more.append(ask, element('span', ' and we will sort it out with you.'));
                    more.id = 'clientSetupMore'; content.append(more);
                }
                if (unlimitedList && state.nextCursor !== null) content.append(button('More saved setups', function () { run(undefined, state.nextCursor); }));
                if (unlimitedList && listCursor !== null) content.append(button('First saved setups', function () { run(undefined, null); }));
                const manage = manageClients(clients, readOnly); if (manage) content.append(manage);
                // A routine focus/cache refresh retains inputs or the exact
                // unresolved command in memory. Session, directory and client reads
                // must all succeed before restoring them to the page.
                const draft = readOnly ? null : cycle.clientDraft; cycle.clientDraft = null;
                if (readOnly) pending = null;
                if (draft?.pending) {
                    // A cancelled fetch cannot prove the command was cancelled.
                    // Keep its exact body and ID for an explicit retry.
                    pending = draft.pending; requestId = pending.requestId; content.replaceChildren();
                    hideSavedActions();
                    if (['accept','resume'].includes(pending.action)) recoverClient();
                    else {
                        status.textContent = 'Check your previous client setup request before starting another.';
                        content.append(button('Retry previous client setup', function () { run(pending); }));
                    }
                } else if (draft) {
                    const existing = state.clients.find(function (client) { return client.requestId === draft.requestId; });
                    if (draft.existing ? existing?.status === 'details_required' && existing.organisationName === draft.values.organisationName
                        : !existing && (unlimitedList || state.remaining > 0)) form(existing, draft);
                } else {
                    const back = takeAddOrganisationReturn();
                    if (back && !readOnly) {
                        // The same rule as an in-memory draft: a saved client still
                        // waiting for details is completed under its own request ID;
                        // one that has moved on is left alone; otherwise a new client.
                        const saved = back.values ? state.clients.find(function (client) { return client.requestId === back.requestId; }) : null;
                        const kept = back.values ? { requestId: back.requestId, values: back.values, authorityConfirmed: false } : null;
                        const reopened = saved ? saved.status === 'details_required' && saved.organisationName === back.values.organisationName
                            : unlimitedList || state.remaining > 0;
                        if (reopened) {
                            form(saved || undefined, kept || undefined);
                            if (kept) status.textContent = 'You are signed in again. Check the details, confirm you are authorised, then review the client terms.';
                        }
                    }
                }
            } else if (state?.status === 'setup_read_only' && fields(state, ['status'])) {
                writesClosed = true; csrf = null; heading.textContent = 'Saved organisation setups';
                pending = null; cycle.clientDraft = null;
                hideSavedActions();
                content.append(element('p', 'Your saved organisation setup has been kept. Further setup steps are currently unavailable.'),
                    button('Back to saved setups', function () { run(); }));
            } else if (state?.status === 'terms' && typeof state.termsText === 'string' && typeof state.scheduleText === 'string' &&
                DIGEST.test(state.termsDigest) && DIGEST.test(state.scheduleDigest) && typeof state.scheduleId === 'string' && UUID.test(responseRequestId)) {
                content.append(element('h3', 'Review the schedule and terms for ' + (clientNames.get(responseRequestId) || 'this client')));
                content.append(element('p', 'Each client has its own schedule and agreement. Your consultancy’s agreement covers only your own organisation.'));
                const steps = element('ol'); steps.className = 'client-draft-steps';
                steps.append(element('li', 'Read the schedule and agreement below.'),
                    element('li', 'Tick to accept, then choose Accept and create client dashboard. We may ask you to confirm your sign-in first.'));
                content.append(element('p', 'Steps left:'), steps,
                    element('p', 'If you leave, the draft stays in your list as “Draft, not yet set up”. Choose Resume to come back.'));
                const schedule = element('section'); schedule.className = 'client-terms-section';
                const scheduleHeading = element('h4', 'Schedule'); scheduleHeading.id = 'clientScheduleHeading';
                schedule.setAttribute('aria-labelledby', scheduleHeading.id);
                const scheduleText = legalText(state.scheduleText);
                schedule.append(scheduleHeading, scheduleText);
                const terms = element('details'); terms.className = 'client-terms-section'; terms.open = true;
                const termsHeading = element('summary', 'Agreement'); termsHeading.id = 'clientTermsHeading';
                terms.setAttribute('aria-labelledby', termsHeading.id);
                const termsText = legalText(state.termsText);
                terms.append(termsHeading, termsText); content.append(schedule, terms);
                const label = element('label', 'I have read and accept this client’s schedule and dashboard terms.');
                label.className = 'client-consent';
                const accepted = element('input'); accepted.type = 'checkbox'; label.prepend(accepted); content.append(label);
                const accept = button('Accept and create client dashboard', function () {
                    if (!accepted.checked) { status.textContent = 'Read and accept the terms to continue.'; return; }
                    run({ action: 'accept', requestId: responseRequestId, terms: { accepted: true, termsVersion: state.termsVersion,
                        termsDigest: state.termsDigest, scheduleId: state.scheduleId, scheduleDigest: state.scheduleDigest } });
                }); accept.classList.add('client-action-primary'); content.append(accept);
            } else if (fields(state, ['status']) && state.status === 'resume_acceptance' && UUID.test(responseRequestId)) {
                content.append(element('p', 'Your terms acceptance is saved. Complete this client setup using the same saved acceptance.'));
                content.append(button('Complete client setup', function () {
                    run({ action: 'resume_acceptance', requestId: responseRequestId });
                }));
            } else if (state?.status === 'ready' && UUID.test(responseRequestId)) {
                elements.choices.querySelectorAll('.client-workspace-row').forEach(function (row) {
                    if (row.dataset.requestId === responseRequestId) row.remove();
                });
                heading.textContent = 'Client setup complete';
                status.textContent = 'Client dashboard ready. Opening it now.';
                const refresh = button('Back to organisations', function () {
                    if (!available()) return;
                    const next = begin(); next.forcePortfolio = true;
                    reconcile(next, 0, false).catch(function (error) { failure(next, error); });
                });
                content.append(refresh);
                // Re-read the directory through its normal authority checks. A ready
                // setup is never used to manufacture a selectable workspace.
                const previous = new Set(cycle.directoryRows.map(function (row) { return row.bindingId; }));
                const name = state.organisationName || clientNames.get(responseRequestId);
                // Open the new client once the directory lists it, through the same
                // selection command as the Organisations list. Only one new row with
                // this name counts; otherwise the person chooses it themselves.
                cycle.openAddedClient = function (value, rows) {
                    if (refresh.parentElement !== content) { cycle.openAddedClient = null; return; }
                    const added = rows.filter(function (row) { return !previous.has(row.bindingId) && row.organisationLabel === name; });
                    if (added.length !== 1) return;
                    cycle.openAddedClient = null;
                    Promise.resolve().then(function () {
                        if (available() && refresh.parentElement === content) openDirectoryBinding(cycle, value, added[0], '#overview');
                    });
                };
                revalidate(cycle);
                // Discovery may lag a successful write. While this confirmation is
                // open, retry reads only, stopping once a new matching row appears.
                [5000, 20000, 60000].forEach(function (delay) {
                    const timer = window.setTimeout(function () {
                        if (available() && refresh.parentElement === content && !cycle.directoryRows.some(function (row) {
                            return !previous.has(row.bindingId) && row.organisationLabel === name;
                        })) revalidate(cycle);
                    }, delay);
                    cycle.cleanup.push(function () { window.clearTimeout(timer); });
                });
            } else throw invalid();
        }
        // The directory is already authenticated. Defer until show() releases
        // its current turn; every response remains bound to this same cycle.
        Promise.resolve().then(function () { if (current(cycle)) run(); });
    }
    function openOrganisations(cycle) {
        if (!current(cycle) || cycle.busy || cycle.authorityPending || unresolved) return Promise.resolve(false);
        return leave(cycle, function () {
            lastOrganisationRoute = currentRoute() || lastOrganisationRoute;
            window.history.replaceState(null, '', '#organisations');
            const next = begin(undefined, 'Organisations'); next.forcePortfolio = true;
            reconcile(next, 0, false).catch(function (error) { failure(next, error); });
        });
    }
    function portfolioControls(cycle) {
        if (!portfolioButton) {
            portfolioButton = document.createElement('button');
            portfolioButton.id = 'consultantPortfolioControls'; portfolioButton.type = 'button';
            portfolioButton.textContent = 'Return to organisations';
            portfolioButton.className = 'button dashboard-account-return';
            // Keep the same guarded action reachable from the native Account menu.
            if (accountActions) accountActions.prepend(portfolioButton);
            else elements.panel.append(portfolioButton);
        }
        portfolioButton.hidden = false;
        portfolioButton.onclick = function () {
            return openOrganisations(cycle);
        };
    }
    function consultantNavigation(cycle, state) {
        if (portfolioNavigation) portfolioNavigation.remove();
        const nav = document.createElement('nav'); nav.className = 'consultant-navigation';
        nav.setAttribute('aria-label', 'Consultant Dashboard');
        const items = [['Organisations', '#organisations', state === 'selection']];
        if (cycle.session.workQueueAvailable === true) items.push(['Work queue', '#work-queue', state === 'queue']);
        items.forEach(function (item) {
            const button = document.createElement('button'); button.type = 'button'; button.textContent = item[0];
            if (item[2]) button.setAttribute('aria-current', 'page');
            button.addEventListener('click', function () {
                if (!current(cycle) || cycle.busy || cycle.authorityPending || unresolved || item[2]) return;
                leave(cycle, function () {
                    lastOrganisationRoute = currentRoute() || lastOrganisationRoute;
                    window.history.replaceState(null, '', item[1]);
                    const next = begin(undefined, item[0]); next.forcePortfolio = true;
                    next.workQueueFilters = cycle.workQueueFilters;
                    next.workQueueFocus = cycle.workQueueFocus;
                    reconcile(next, 0, false).catch(function (error) { failure(next, error); });
                });
            });
            nav.append(button);
        });
        elements.panel.append(nav); portfolioNavigation = nav;
    }
    function queuePage(value) {
        const token = function (text) { return typeof text === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(text); };
        const integer = function (number) { return Number.isSafeInteger(number) && number >= 0; };
        const dateOnly = function (date) { return date === null || typeof date === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date) &&
            canonicalDate(date + 'T00:00:00.000Z'); };
        if (!value || value.schemaVersion !== 1 || !canonicalDate(value.asOf) || value.dueDateBasis !== 'UTC_calendar_day' ||
            !Array.isArray(value.rows) || value.rows.length > 50 || !Array.isArray(value.organisations) || value.organisations.length > 50 ||
            !value.coverage || value.coverage.basis !== 'current_page' || !integer(value.coverage.checkedOrganisations) ||
            !integer(value.coverage.partialOrganisations) || !integer(value.coverage.unavailableOrganisations) || typeof value.coverage.complete !== 'boolean' ||
            value.nextCursor !== null && (typeof value.nextCursor !== 'string' || !value.nextCursor || value.nextCursor.length > 4096)) throw invalid();
        const organisations = new Map();
        value.organisations.forEach(function (organisation) {
            if (!UUID.test(organisation.bindingId) || !validLabel(organisation.organisationLabel) || organisations.has(organisation.bindingId) ||
                !['checked', 'partial', 'unavailable'].includes(organisation.state) || !integer(organisation.plansChecked)) throw invalid();
            organisations.set(organisation.bindingId, organisation);
        });
        const seen = new Set();
        value.rows.forEach(function (row) {
            const organisation = organisations.get(row.bindingId);
            const key = [row.bindingId, row.planId, row.actionId].join('/');
            if (!organisation || organisation.state === 'unavailable' || row.organisationLabel !== organisation.organisationLabel ||
                !token(row.planId) || !token(row.actionId) || !integer(row.planRevision) || row.planRevision > 1024 || seen.has(key) ||
                typeof row.suggestedAction !== 'string' || !row.suggestedAction.trim() || row.suggestedAction.length > 4000 ||
                !['open', 'in_progress', 'blocked', 'completed'].includes(row.status) || typeof row.assigned !== 'boolean' ||
                row.ownerEligibility !== 'not_checked' || !dateOnly(row.dueDate) || !row.assigned && row.dueDate !== null ||
                typeof row.isOverdue !== 'boolean' || row.isOverdue !== (row.status !== 'completed' && row.dueDate !== null && row.dueDate < value.asOf.slice(0, 10)) ||
                row.blockedReason !== null && (typeof row.blockedReason !== 'string' || row.blockedReason.length > 4000)) throw invalid();
            seen.add(key);
        });
        return value;
    }
    function mountWorkQueue(cycle) {
        if (!current(cycle) || cycle.session?.accountType !== 'consultant' || cycle.session.workQueueAvailable !== true) throw invalid();
        cycle.workQueue = true; cycle.busy = false;
        elements.chooser.hidden = true; elements.app.hidden = false;
        const root = elements.app;
        root.classList.add('consultant-work-queue');
        const filters = Object.assign({ query: '', organisation: '', status: 'unfinished', attention: 'all' }, cycle.workQueueFilters || {});
        cycle.workQueueFilters = filters;
        let disposed = false, loading = false, page = null, cursor = null, version = 0;
        function live() { return !disposed && current(cycle); }
        function element(tag, text, className) {
            const node = document.createElement(tag); if (text !== undefined) node.textContent = text;
            if (className) node.className = className; return node;
        }
        function button(text, action, className) {
            const node = element('button', text, className); node.type = 'button'; node.addEventListener('click', action); return node;
        }
        function nzTime(iso) {
            const when = new Date(iso);
            if (Number.isNaN(when.getTime())) return '';
            try {
                return when.toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) + ' NZ time';
            } catch (error) { return iso.slice(0, 16).replace('T', ' ') + ' UTC'; }
        }
        function nzDate(day) {
            const when = new Date(day + 'T12:00:00.000Z');
            if (Number.isNaN(when.getTime())) return day;
            try { return when.toLocaleDateString('en-NZ', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }); } catch (error) { return day; }
        }
        let assessmentRows = [], directoryStart = null, nextDirectoryStart = null;
        const summary = element('section', undefined, 'work-queue-overview'); summary.setAttribute('aria-label', 'Client overview');
        const controls = element('div', undefined, 'work-queue-filters');
        const searchLabel = element('label', 'Search actions or organisations');
        const search = element('input'); search.type = 'search'; search.id = 'workQueueSearch'; search.autocomplete = 'off';
        search.value = filters.query; searchLabel.append(search); controls.append(searchLabel);
        function select(label, id, choices, key) {
            const wrapper = element('label', label), control = element('select'); control.id = id;
            choices.forEach(function (choice) { const option = element('option', choice[1]); option.value = choice[0]; control.append(option); });
            control.value = filters[key]; wrapper.append(control); controls.append(wrapper);
            control.addEventListener('change', function () { filters[key] = control.value; render(); });
            return control;
        }
        const organisations = select('Organisation on this page', 'workQueueOrganisation', [['', 'All shown organisations']], 'organisation');
        select('Action status', 'workQueueStatus', [['unfinished', 'Unfinished'], ['completed', 'Completed'], ['all', 'All actions']], 'status');
        select('Needs attention', 'workQueueAttention', [['all', 'All'], ['overdue', 'Overdue'], ['soon', 'Due soon'], ['blocked', 'Blocked'], ['unassigned', 'Unassigned']], 'attention');
        const clear = button('Clear filters', function () {
            Object.assign(filters, { query: '', organisation: '', status: 'unfinished', attention: 'all' });
            search.value = ''; organisations.value = '';
            controls.querySelectorAll('select').forEach(function (node) {
                if (node.id === 'workQueueStatus') node.value = 'unfinished';
                if (node.id === 'workQueueAttention') node.value = 'all';
            });
            render(); search.focus();
        }, 'work-queue-secondary');
        controls.append(clear, element('p', 'Filters apply to the actions on this page.', 'work-queue-filter-note'));
        const status = element('p', '', 'work-queue-coverage'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
        const checked = element('p', '', 'work-queue-checked');
        const list = element('div', undefined, 'work-queue-groups'); list.id = 'workQueueResults';
        const pager = element('div', undefined, 'work-queue-pager');
        const first = button('First actions', function () { load(null, true); }, 'work-queue-secondary');
        const more = button('Next actions', function () { if (page && page.nextCursor !== null) load(page.nextCursor, true); });
        const refresh = button('Refresh actions', function () { load(null, true); }, 'work-queue-secondary');
        pager.append(first, more, refresh); first.hidden = true; more.hidden = true;
        search.setAttribute('aria-controls', list.id); search.addEventListener('input', function () { filters.query = search.value; render(); });
        root.replaceChildren(summary, controls, status, checked, list, pager);
        function renderSummary() {
            summary.replaceChildren();
            if (!page.organisations.length) return;
            summary.append(element('h2', 'Client overview'));
            const clients = element('ul');
            page.organisations.forEach(function (org, index) {
                const item = element('li');
                item.append(element('strong', org.organisationLabel));
                const found = assessmentRows.find(function (row) { return row.bindingId === org.bindingId; });
                if (found && typeof found.paidStatus === 'string') {
                    const reported = found.paidStatus.split(' · ');
                    Object.values(PAID_STATUS_PROFILES).forEach(function (profile) {
                        const label = profile[1] + ': ';
                        item.append(element('p', reported.find(function (entry) { return entry.startsWith(label); }) || label + 'Not reported'));
                    });
                } else {
                    item.append(element('p', 'Paid assessment status not available here.'));
                }
                // A checked first group on a continuation page may have started
                // on an earlier page. Do not retain past rows across authority reads.
                const full = org.state === 'checked' && (cursor === null || index > 0);
                const count = page.rows.filter(function (row) { return row.bindingId === org.bindingId && row.status !== 'completed'; }).length;
                item.append(element('p', org.state === 'unavailable' ? 'Open actions: unavailable.' :
                    full && org.plansChecked === 0 && count === 0 ? 'No improvement plan found.' :
                    full ? 'Open actions: ' + count + '.' : 'Open actions on this page: ' + count + ' (not a total).'));
                clients.append(item);
            });
            summary.append(clients);
        }
        // Use the task itself for display, search and accessible names. Leave saved notes alone.
        function actionTitle(row) {
            return row.suggestedAction.replace(/^Ask your (?:email or )?IT provider to ([a-z])/, (_, initial) => initial.toUpperCase());
        }
        function visible(row) {
            if (filters.status === 'unfinished' && row.status === 'completed' || filters.status === 'completed' && row.status !== 'completed') return false;
            if (filters.organisation && row.bindingId !== filters.organisation) return false;
            const query = filters.query.trim().toLocaleLowerCase();
            if (query && !(row.organisationLabel + ' ' + actionTitle(row)).toLocaleLowerCase().includes(query)) return false;
            if (filters.attention === 'overdue') return row.isOverdue;
            if (filters.attention === 'blocked') return row.status === 'blocked';
            if (filters.attention === 'unassigned') return !row.assigned;
            if (filters.attention === 'soon') {
                const today = page.asOf.slice(0, 10);
                const through = new Date(Date.parse(today + 'T00:00:00.000Z') + 6 * 86400000).toISOString().slice(0, 10);
                return row.status !== 'completed' && row.dueDate !== null && row.dueDate >= today && row.dueDate <= through;
            }
            return true;
        }
        function render() {
            if (!live() || loading || !page) return;
            list.replaceChildren();
            const rows = page.rows.filter(visible);
            status.textContent = rows.length + (rows.length === 1 ? ' action' : ' actions') + '.' +
                (page.coverage.partialOrganisations ? ' ' + page.coverage.partialOrganisations + ' partly checked.' : '') +
                (page.coverage.unavailableOrganisations ? ' ' + page.coverage.unavailableOrganisations + ' unavailable; their actions are not shown.' : '') +
                (page.nextCursor !== null ? ' More actions or organisations are available.' : '');
            checked.textContent = 'Checked ' + nzTime(page.asOf);
            page.organisations.forEach(function (organisation) {
                if (filters.organisation && filters.organisation !== organisation.bindingId) return;
                const items = rows.filter(function (row) { return row.bindingId === organisation.bindingId; });
                if (!items.length && organisation.state !== 'unavailable') return;
                const section = element('section', undefined, 'work-queue-group');
                section.append(element('h2', organisation.organisationLabel));
                if (organisation.state === 'unavailable') section.append(element('p', 'Improvement actions are currently unavailable for this organisation.', 'work-queue-empty'));
                items.sort(function (left, right) {
                    const a = [left.dueDate || '9999-99-99', left.planId, left.actionId].join('/');
                    const b = [right.dueDate || '9999-99-99', right.planId, right.actionId].join('/'); return a < b ? -1 : a > b ? 1 : 0;
                }).forEach(function (row) {
                    const article = element('article', undefined, 'work-queue-action');
                    const content = element('div', undefined, 'work-queue-action-copy');
                    const title = actionTitle(row);
                    content.append(element('h3', title));
                    if (row.status === 'blocked' && row.blockedReason) content.append(element('p', row.blockedReason, 'work-queue-blocked-reason'));
                    const facts = element('div', undefined, 'work-queue-facts');
                    const labels = { open: 'Open', in_progress: 'In progress', blocked: 'Blocked', completed: 'Completed' };
                    facts.append(element('span', labels[row.status], 'work-queue-badge work-queue-status-' + row.status),
                        element('span', row.assigned ? 'Assigned' : 'Unassigned'),
                        element('span', row.dueDate === null ? 'No due date' : (row.isOverdue ? 'Overdue · ' : 'Due ') + nzDate(row.dueDate),
                            row.isOverdue ? 'work-queue-overdue' : ''));
                    content.append(facts);
                    const open = button('Open action', function () { openAction(row); });
                    open.setAttribute('aria-label', 'Open action: ' + title + ' · ' + organisation.organisationLabel);
                    open.dataset.workQueueAction = [row.bindingId, row.planId, row.actionId].join('/');
                    article.append(content, open); section.append(article);
                });
                list.append(section);
            });
            if (!rows.length) list.prepend(element('p', page.rows.length ? 'No actions on this page match these filters.'
                : 'No saved actions were returned on this page. Other organisations may still need to be checked.', 'work-queue-empty'));
            first.hidden = cursor === null; more.hidden = page.nextCursor === null;
            more.disabled = false; first.disabled = false; refresh.disabled = false;
        }
        function openAction(row) {
            if (!live() || loading || cycle.authorityPending || unresolved || !page || !page.rows.includes(row)) return;
            leave(cycle, function () {
                cycle.workQueueFocus = [row.bindingId, row.planId, row.actionId].join('/');
                const next = begin(undefined, 'Opening plan'); next.workQueueFilters = filters; next.workQueueFocus = cycle.workQueueFocus;
                next.workQueueTarget = Object.freeze({ bindingId: row.bindingId, planId: row.planId, actionId: row.actionId, planRevision: row.planRevision });
                window.history.replaceState(null, '', '#improvement-plan');
                try {
                    const pending = command('selection', { bindingId: row.bindingId, expectedGeneration: cycle.session.generation, operationId: secureId() });
                    commandContinuations.set(pending, { target: next.workQueueTarget, filters: filters, focus: next.workQueueFocus });
                    execute(next, pending).catch(function (error) { failure(next, error); });
                } catch (error) { failure(next, error); }
            });
        }
        async function load(nextCursor, focus) {
            if (!live() || loading) return;
            loading = true; const ownVersion = ++version; page = null;
            const focusOrigin = document.activeElement;
            let ownsFocus = focus ? [first, more, refresh].includes(focusOrigin) : focusOrigin === elements.heading;
            let disabledPagerBlurPending = false;
            const focusEvents = ['focusin', 'pointerdown', 'keydown', 'blur'];
            function movedFocus(event) {
                // Chromium can deliver the blur after disabling our pager.
                // Ignore only that element's first disabled blur; user input
                // and window blur still relinquish ownership below.
                if (disabledPagerBlurPending && event && event.type === 'blur' && event.target === focusOrigin && focusOrigin.disabled) {
                    disabledPagerBlurPending = false; return;
                }
                if (event && event.type === 'focusin' && [focusOrigin, document.body, document.documentElement].includes(event.target)) return;
                ownsFocus = false;
            }
            function releaseFocus() { focusEvents.forEach(function (name) { window.removeEventListener(name, movedFocus, true); }); }
            focusEvents.forEach(function (name) { window.addEventListener(name, movedFocus, true); });
            cycle.cleanup.push(releaseFocus);
            summary.replaceChildren(); assessmentRows = [];
            list.replaceChildren(); checked.textContent = ''; status.textContent = 'Checking current access and saved actions…';
            const unselected = element('option', 'All shown organisations'); unselected.value = ''; organisations.replaceChildren(unselected); organisations.value = '';
            organisations.disabled = true;
            disabledPagerBlurPending = [first, more, refresh].includes(focusOrigin);
            first.disabled = true; more.disabled = true; refresh.disabled = true;
            try {
                const fresh = await readSession(cycle);
                if (!live() || version !== ownVersion) return;
                if (!sameSession(fresh, cycle.session)) { restore(); return; }
                const path = '/api/dashboard/work-queue?limit=50' + (nextCursor === null ? '' : '&cursor=' + encodeURIComponent(nextCursor));
                const data = queuePage(requireSuccess(await request(cycle, path, undefined, fresh.generation)));
                // Bound the optional enrichment to one existing directory page.
                // Match only exact current binding IDs and publish after the closing session check.
                if (fresh.paidFrameworkStatusAvailable === true && data.organisations.length) {
                    directoryStart = nextCursor === null ? null : nextDirectoryStart;
                    try {
                        const details = await directory(cycle, fresh, [], directoryStart, undefined, true);
                        assessmentRows = details ? details.rows : [];
                    } catch (error) {
                        if (error && ([401, 403, 409].includes(error.status) || error.expired)) throw error;
                        assessmentRows = [];
                    }
                    const checkedGroups = data.organisations.filter(function (org) { return org.state === 'checked'; });
                    nextDirectoryStart = checkedGroups.length ? checkedGroups[checkedGroups.length - 1].bindingId : directoryStart;
                }
                if (!live() || version !== ownVersion) return;
                const confirmed = await readSession(cycle);
                if (!live() || version !== ownVersion) return;
                if (!sameSession(fresh, confirmed)) { restore(); return; }
                remember(cycle, confirmed); cursor = nextCursor; page = data; loading = false;
                const all = element('option', 'All shown organisations'); all.value = ''; organisations.replaceChildren(all);
                page.organisations.forEach(function (item) { const option = element('option', item.organisationLabel); option.value = item.bindingId; organisations.append(option); });
                if (filters.organisation && !page.organisations.some(function (item) { return item.bindingId === filters.organisation; })) filters.organisation = '';
                organisations.value = filters.organisation; organisations.disabled = false; renderSummary(); render();
                if (focus && ownsFocus) { status.tabIndex = -1; status.focus(); }
                else if (ownsFocus && cycle.workQueueFocus) {
                    const prior = Array.from(list.querySelectorAll('button')).find(function (node) { return node.dataset.workQueueAction === cycle.workQueueFocus; });
                    if (prior) prior.focus(); cycle.workQueueFocus = null;
                }
            } catch (error) {
                if (!live() || version !== ownVersion) return;
                loading = false; page = null; list.replaceChildren(); checked.textContent = '';
                if (error && ([401, 403, 409].includes(error.status) || error.expired)) { failure(cycle, error); return; }
                status.textContent = 'Work queue is currently unavailable. Return to Organisations or refresh actions to try again.';
                first.hidden = true; more.hidden = true; refresh.disabled = false;
            } finally { releaseFocus(); }
        }
        controller = { destroy: function () { disposed = true; version++; page = null; root.classList.remove('consultant-work-queue'); root.replaceChildren(); },
            requestLeave: function (commit) { if (!live()) return Promise.resolve(false); commit(); return Promise.resolve(true); },
            refresh: function () { return load(null, false); } };
        show(cycle, 'queue');
        load(null, false);
    }
    // Anonymous funnel count (#151 F4): sent only after an API response this
    // page already makes carries X-NoFries-Funnel: on (the flag is on). One
    // same-origin POST per step per page view, with no cookies, referrer or
    // identifiers. After any refusal or error this page sends nothing more.
    let funnelOn = false, funnelOff = false, funnelCampaignOn = false;
    const funnelSent = new Set();
    function funnelMarked(response) {
        try { if (response && response.headers && response.headers.get('x-nofries-funnel') === 'on') funnelOn = true; } catch (_) { /* no marker */ }
        // #784: a second marker says a count may carry this tab's campaign label.
        try { if (funnelOn && response.headers.get('x-nofries-funnel-campaign') === 'on') funnelCampaignOn = true; } catch (_) { /* no marker */ }
    }
    // The ad label kept in this tab by the landing page (source/medium/campaign only; never a click ID).
    function funnelCampaign() {
        if (!funnelCampaignOn) return null;
        try {
            const tag = String(window.sessionStorage.getItem('nofries-enquiry-campaign') || '');
            return /^[a-z0-9._-]{1,40}\/[a-z0-9._-]{0,40}\/[a-z0-9._-]{0,40}$/.test(tag) ? tag : null;
        } catch (_) { return null; }
    }
    function funnelPrivacySignal() {
        try {
            const nav = window.navigator;
            return Boolean(nav && (nav.globalPrivacyControl === true || nav.doNotTrack === '1') || window.doNotTrack === '1');
        } catch (_) { return true; }
    }
    function funnelStep(step) {
        if (!funnelOn || funnelOff || funnelSent.has(step) || typeof window !== 'object' || !window || typeof window.fetch !== 'function') return;
        // Owner decision: Global Privacy Control or Do Not Track means no count.
        if (funnelPrivacySignal()) return;
        funnelSent.add(step);
        const campaign = funnelCampaign();
        try {
            window.fetch('/api/telemetry', { method: 'POST', keepalive: true, credentials: 'omit', mode: 'same-origin',
                cache: 'no-store', redirect: 'error', referrerPolicy: 'strict-origin',
                headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(campaign ? { event: step, campaign: campaign } : { event: step }) })
                .then(function (response) { if (!response || !response.ok) funnelOff = true; }, function () { funnelOff = true; });
        } catch (_) { funnelOff = true; }
    }
    async function cyberOptions(cycle, snapshot, organisationId, preparedValue, questionnaireExportGateAvailable = false) {
        const value = preparedValue || requireSuccess(await request(cycle, '/api/dashboard/modules/cyber_security', undefined, snapshot.generation));
        if (!current(cycle)) throw invalid();
        const contract = cyberContract(value);
        if (value.context?.organisationId !== organisationId) throw invalid();
        cycle.cyberContract = contract;
        const clientFactory = window.NoFriesNcscAssessmentClient;
        const questionnaire = window.NoFriesNcscQuestionnaire;
        if (!clientFactory || typeof clientFactory.createClient !== 'function' ||
            !questionnaire || typeof questionnaire.mount !== 'function') throw invalid();
        const profileMetadata = Array.isArray(value.profileMetadata) ? { profileMetadata: value.profileMetadata } : {};
        const client = clientFactory.createClient({ metadata: value.metadata, ...profileMetadata, fetch: async function (path, options) {
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            // The existing client owns the bounded endpoint and command schema.
            // Bind transport to this exact selection; caller-supplied generations
            // cannot replace the dashboard snapshot.
            const pending = options.method === 'GET' && takeFirstRead(cycle, path, snapshot.generation, options.signal);
            const result = pending ? await pending : await fetch(path, Object.assign({}, options, { headers: Object.assign({}, options.headers,
                { 'X-NoFries-Dashboard-Generation': snapshot.generation }) }));
            funnelMarked(result);
            if (!current(cycle)) throw invalid();
            if (result && [401, 403].includes(result.status)) {
                const error = invalid();
                error.status = result.status;
                // An HTML service page cannot confirm an application denial. Clear the view in either case.
                error.interruptedOverview = result.status === 403 && options.method === 'GET' &&
                    cycle.session?.accountType === 'company' && currentRoute() === '#overview' && !result.redirected &&
                    result.type === 'basic' && /^text\/html(?:\s*;|\s*$)/i.test(result.headers.get('content-type') || '');
                failure(cycle, error); throw error;
            }
            return result;
        }, onAccepted: function () {
            // Only after the client has read and validated the body: a 2xx
            // whose body then stalls, is cut short or is invalid moves nothing.
            informationRead(cycle);
        } });
        function reportOptions() {
            const liveAssessmentAvailable = cycle.session?.liveAssessmentAvailable === true;
            if (!questionnaireExportGateAvailable) return { liveAssessmentAvailable };
            const reportDetails = window.NoFriesDashboard.reportDetails(document, detailsPort(cycle, snapshot));
            return { liveAssessmentAvailable, reportDetails, boardExportGate: reportDetails.gate, questionnaireExportGate: reportDetails.gate };
        }
        const mountCyber = function (root, presentation) {
            if (!current(cycle)) throw invalid();
            return questionnaire.mount(root, { window: window, metadata: value.metadata, ...profileMetadata, client: client,
                ...reportOptions(),
                async reviewedAnswers(source, command) {
                    const selected = () => !cycle.revalidating && !cycle.quietRefreshFailed && !unresolved && readinessSelectionCurrent(cycle, snapshot);
                    if (!selected() || value.presentationMode !== 'editable') throw invalid();
                    const path = '/api/dashboard/ncsc/assessments/' + encodeURIComponent(source.assessmentId) + '/reviewed';
                    const result = await request(cycle, path, command, snapshot.generation);
                    if (!selected()) throw invalid();
                    if ([401, 403].includes(result.status)) {
                        const error = invalid(); error.status = result.status; failure(cycle, error); throw error;
                    }
                    const data = result.value;
                    if (result.status === 409 || data?.revisionSha256 && data.revisionSha256 !== source.revisionSha256) throw new Error('draft_changed');
                    if (result.status !== 200 || data?.schemaVersion !== 1 || data.assessmentId !== source.assessmentId ||
                        data.revisionSha256 !== source.revisionSha256 || (command ? data.saved !== command.id ||
                            data.version !== command.expectedVersion + 1 : !Array.isArray(data.answers))) throw invalid();
                    return data;
                },
                presentationMode: value.presentationMode, organisationId: organisationId,
                displayName: presentation && presentation.displayName,
                initialAssessmentId: presentation && presentation.initialAssessmentId,
                initialQuestionIndex: presentation && presentation.initialQuestionIndex,
                onLocation: presentation && presentation.onLocation, onFunnelStep: funnelStep,
                appendFrameworkComparison: presentation && presentation.appendFrameworkComparison,
                // Overview's first-use action opens the new-assessment step directly.
                openResultDetails: presentation?.openResultDetails,
                startNew: !!(presentation && presentation.startNew === true),
                ...(presentation && typeof presentation.openImprovement === 'function' ? { openImprovement: function (sourceAssessment) {
                    if (!current(cycle) || cycle.authorityPending) return Promise.resolve(false);
                    return presentation.openImprovement(sourceAssessment);
                } } : {}),
                // Usability review 12 Dec: Results says "Open improvement plan" once a plan exists for this check.
                // Wording only, from the plan list Overview last read (no extra request); the button opens the same place.
                ...(presentation && typeof presentation.openImprovement === 'function' && cycle.improvement ? { hasPlan: function (source) {
                    return !!source && typeof source.revisionSha256 === 'string' && /^[a-f0-9]{64}$/.test(source.revisionSha256) &&
                        actionPlansHint(snapshot.selectedBindingId).includes('overview-plan-' + source.revisionSha256);
                } } : {}) });
        };
        mountCyber.canStartCheck = value.presentationMode === 'editable';
        mountCyber.readCheckStatus = async function (onPicker) {
            const live = () => onPicker() && readinessSelectionCurrent(cycle, snapshot);
            const query = Object.assign(Object.create(null), { limit: 50 });
            let latest = null;
            for (let n = 0; n < 100 && live(); n++) {
                const page = await client.list(query);
                if (!live()) throw invalid();
                for (const row of page.assessments) {
                    if (value.presentationMode !== 'editable' && row.status !== 'submitted') continue;
                    if (!latest || row.updatedAt > latest.updatedAt ||
                        row.updatedAt === latest.updatedAt && row.status === 'submitted') latest = row;
                }
                if (page.nextAfterAssessmentId !== null) { query.afterAssessmentId = page.nextAfterAssessmentId; continue; }
                if (!latest) return { state: value.presentationMode === 'editable' ? 'empty' : 'no-submission',
                        editable: value.presentationMode === 'editable' };
                const id = latest.assessmentId;
                if (latest.status !== 'submitted') return { state: 'draft', id, ...latest.progress };
                const { assessment } = await client.read(id);
                if (!live() || assessment.revisionSha256 !== latest.revisionSha256) throw invalid();
                const model = questionnaire.resultModel(assessment, metadataFor(assessment.profileRef), organisationId);
                if (!model) throw invalid();
                return { state: 'done', id, date: latest.updatedAt, result: window.NoFriesCheckHeadlines?.ncsc(model) };
            }
            throw invalid();
        };
        if (value.paidFrameworks) {
            mountCyber.paidFrameworks = value.paidFrameworks;
            mountCyber.paidHost = function (ref, selected) {
                const registry = window.NoFriesDashboardRegistry;
                const live = () => current(cycle) && !cycle.authorityPending &&
                    Date.parse(cycle.session?.expiresAt) > Date.now() && selected() &&
                    value.paidFrameworks.some(row => registry.sameFramework(row, ref));
                const prefix = '/api/dashboard/frameworks/' + encodeURIComponent(ref.profileId) + '/' + encodeURIComponent(ref.version);
                const cleanups = new Set();
                async function renderer(name) {
                    const asset = registry.rendererAsset(ref, name);
                    if (!live() || !asset) throw invalid();
                    // A fresh salt keeps separate loads from sharing a selection identifier in access logs.
                    const nonce = secureId().replace(/-/g, '');
                    const sri = asset.integrity, message = registry.rendererSelection(snapshot.generation, ref, name, nonce);
                    const hash = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(message));
                    const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
                    if (!live()) throw invalid();
                    return new Promise((resolve, reject) => {
                        const node = document.createElement('script');
                        const key = { collection: 'NoFriesPaidCollection', questionnaire: 'NoFriesPaidQuestionnaire', results: 'NoFriesPaidResults' }[name];
                        const cancel = () => finish(null);
                        const timer = window.setTimeout(cancel, REQUEST_MS);
                        function finish(factory) {
                            cleanups.delete(cancel); window.clearTimeout(timer);
                            node.remove();
                            if (factory && typeof factory.mount === 'function' && live()) resolve(factory);
                            else reject(invalid());
                        }
                        node.onload = () => {
                            const factory = window[key]; delete window[key]; finish(factory);
                        };
                        node.onerror = cancel; cleanups.add(cancel);
                        node.integrity = sri; node.crossOrigin = 'anonymous'; node.referrerPolicy = 'no-referrer';
                        node.src = prefix + '/assets/' + name + '.js?v=' + sri.slice(7, -1).replace(/\+/g, '-').replace(/\//g, '_') + '&s=' + nonce + '.' + fingerprint;
                        document.head.append(node);
                    });
                }
                const encodedId = '[A-Za-z0-9](?:[A-Za-z0-9._-]|%3A){0,119}';
                // #948: the live view and amend exist only while the session offers the live assessment.
                const liveAssessment = cycle.session?.liveAssessmentAvailable === true;
                const allowedPath = new RegExp('^/assessments(?:\\?afterAssessmentId=' + encodedId +
                    (liveAssessment ? '|\\?view=current|\\?view=history(?:&before=' + encodedId + ')?' : '') +
                    '|/' + encodedId + '(?:/(?:save|submit' + (liveAssessment ? '|amend|confirm' : '') + '))?)?$');
                async function requestSelected(path, body) {
                    if (!live() || !allowedPath.test(path)) throw invalid();
                    const result = await request(cycle, prefix + path, body, snapshot.generation);
                    if (!live()) throw invalid();
                    // The paid renderer tells a daily limit from a conflict by the framework error code.
                    const code = result.status !== 200 && result.value ? result.value.code : undefined;
                    if (typeof code === 'string' && /^framework_[a-z_]{1,48}$/.test(code)) {
                        const error = invalid(); error.status = result.status; error.supportReference = result.supportReference; error.code = code; throw error;
                    }
                    return requireSuccess(result);
                }
                return { live, renderer, request: requestSelected, prefix, invalid, fields, canonicalDate, newId: secureId, editable: value.presentationMode === 'editable',
                    liveAssessment: liveAssessment,
                    destroy() { for (const cancel of cleanups) cancel(); } };
            };
        }
        mountCyber.readBaseline = async function () {
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            // The list is ordered by assessment id and a page can be shorter than
            // the requested limit. Keep following the cursor before saying that
            // no submitted baseline exists. Stop after a few pages and say the
            // check is incomplete rather than inventing an empty result.
            let after = null, submitted = null, draft = null, complete = false;
            for (let page = 0; page < 4; page += 1) {
                if (!current(cycle) || cycle.authorityPending) throw invalid();
                // A null prototype satisfies the assessment client's plain-object
                // check in the browser and in the loader test realm.
                const query = Object.create(null);
                query.limit = 50;
                if (after !== null) query.afterAssessmentId = after;
                const listed = await client.list(query);
                if (!current(cycle) || cycle.authorityPending) throw invalid();
                const rows = Array.isArray(listed.assessments) ? listed.assessments : [];
                rows.forEach(function (row) {
                    if (row.status === 'submitted') {
                        if (!submitted || row.updatedAt > submitted.updatedAt) submitted = row;
                    } else if (!draft || row.updatedAt > draft.updatedAt) draft = row;
                });
                const next = listed.nextAfterAssessmentId;
                if (next === null) { complete = true; break; }
                if (typeof next !== 'string' || next === after) throw invalid();
                after = next;
            }
            return {
                submittedId: submitted ? submitted.assessmentId : null,
                draftId: complete && !submitted && draft ? draft.assessmentId : null,
                complete: complete
            };
        };
        // Plain topic titles let the Improvement Plan name actions in words.
        const planTitles = function (metadata) {
            return Object.assign(Object.create(null), Object.fromEntries(metadata.controls.map(function (control) {
                return [control.id, control.title];
            })));
        };
        // Each question's concrete follow-up, worded as on the results page, so a
        // plan gap names the actual work (F1-R10). Plan actions are per question,
        // so this is keyed by question id, not control. Display only.
        // #900: the Plan's patching step names the same NCSC NZ targets as Results (#872). Kept word
        // for word with PATCHING_TARGETS in the questionnaire; test/patchingTargets.test.js holds them equal.
        const PLAN_PATCHING_TARGETS = 'Install critical fixes within 2 days for anything reachable from the internet or already being attacked, and within 2 weeks for everything else.';
        const planFollowUps = function (metadata) {
            const followUps = Object.create(null);
            const v2 = !!(metadata.profileRef && metadata.profileRef.profileVersion === '2026-11-28.1');
            metadata.questions.forEach(function (question) {
                const step = question.smallBusiness && question.smallBusiness.checks.join(' ') ||
                    question.guidance && question.guidance.startingActions && question.guidance.startingActions[0];
                const followUp = v2 && question.id === 'NF-NCSC-MCSS-PA-01-Q1' && typeof step === 'string' ? step + ' ' + PLAN_PATCHING_TARGETS : step;
                if (typeof followUp === 'string' && followUp.trim() && followUp.length <= 1000) {
                    followUps[question.id] = followUp;
                }
            });
            // #899: the login-method step depends on the method chosen, which the stored plan
            // action already records, so the profile's one sentence is not shown for it.
            if (metadata.profileRef && metadata.profileRef.profileVersion === '2026-11-28.1') delete followUps['NF-NCSC-MCSS-MF-01-Q2'];
            return followUps;
        };
        if (!Array.isArray(value.profileMetadata)) {
            mountCyber.controlTitles = planTitles(value.metadata);
            mountCyber.itemFollowUps = planFollowUps(value.metadata);
        } else {
            // Scoring v2 (#399), only while the server sends further profiles: a
            // plan does not name its profile, so each plan's wording comes from
            // the profile its source assessment stores, matched on all six fields.
            // Until that is known, or if it cannot be, only wording that every
            // profile having the id agrees on is used, so a plan never shows
            // another profile's titles or follow-ups.
            const planProfiles = [value.metadata].concat(value.profileMetadata);
            const agreed = function (maps) {
                const result = Object.create(null);
                maps.forEach(function (map) {
                    Object.keys(map).forEach(function (key) {
                        if (Object.prototype.hasOwnProperty.call(result, key)) return;
                        const found = maps.filter(function (other) { return Object.prototype.hasOwnProperty.call(other, key); });
                        if (found.every(function (other) { return other[key] === map[key]; })) result[key] = map[key];
                    });
                });
                return result;
            };
            mountCyber.controlTitles = agreed(planProfiles.map(planTitles));
            mountCyber.itemFollowUps = agreed(planProfiles.map(planFollowUps));
            const profileKeys = ['frameworkId', 'frameworkVersion', 'profileId', 'profileVersion', 'catalogueSha256', 'sourceCatalogueSha256'];
            // One read per source assessment: its stored profile never changes.
            const wordingByAssessment = new Map();
            const readWording = async function (assessmentId) {
                // The bounded client validates the read against the profile it names.
                const read = await client.read(assessmentId);
                if (!current(cycle) || cycle.authorityPending) throw invalid();
                const stored = read && read.assessment && read.assessment.profileRef;
                const metadata = stored && planProfiles.find(function (candidate) {
                    return Object.keys(stored).length === profileKeys.length && profileKeys.every(function (key) {
                        return stored[key] === candidate.profileRef[key];
                    });
                });
                if (!metadata) return null;
                // #1551: the plan lists its gaps in the order Results ranks them for this submission.
                const model = questionnaire.resultModel(read.assessment, metadata, organisationId);
                // An older submission may have no evaluation digest: keep the wording, skip the ranking.
                const submission = read.assessment.submission;
                const outputSha256 = submission && submission.evaluation && submission.evaluation.outputSha256;
                const gapRanking = model && typeof outputSha256 === 'string' ? { outputSha256: outputSha256,
                    itemIds: questionnaire.topGaps(model, metadata, metadata.questions.length).map(function (gap) { return gap.itemId; }) } : null;
                return { controlTitles: Object.assign(planTitles(metadata), questionnaire.splitQuestionTitles(metadata)),
                    itemFollowUps: planFollowUps(metadata), ...(gapRanking ? { gapRanking: gapRanking } : {}) };
            };
            mountCyber.planWording = function (assessmentId) {
                if (!current(cycle) || cycle.authorityPending) return Promise.reject(invalid());
                if (!wordingByAssessment.has(assessmentId)) {
                    if (wordingByAssessment.size >= 100) wordingByAssessment.clear();
                    const pending = readWording(assessmentId);
                    wordingByAssessment.set(assessmentId, pending);
                    // A failed read is not remembered, so a later plan view tries again.
                    pending.catch(function () { if (wordingByAssessment.get(assessmentId) === pending) wordingByAssessment.delete(assessmentId); });
                }
                return wordingByAssessment.get(assessmentId);
            };
        }
        if (cycle.session?.liveAssessmentAvailable === true && value.presentationMode === 'editable' &&
            typeof client.live === 'function' && typeof client.amend === 'function') {
            mountCyber.completedAnswer = async function (source, action, selected) {
                const currentSelection = () => current(cycle) && !cycle.authorityPending && !cycle.revalidating &&
                    !cycle.quietRefreshFailed && !unresolved && cycle.session?.liveAssessmentAvailable === true &&
                    cycle.session.generation === snapshot.generation && cycle.session.selectedBindingId === snapshot.selectedBindingId &&
                    Date.parse(cycle.session.expiresAt) > Date.now() && selected();
                return questionnaire.completedAnswerOffer(client, [value.metadata, ...(value.profileMetadata || [])],
                    organisationId, source, action, currentSelection, secureId);
            };
        }
        // The Improvement Plan's empty state offers the latest submitted
        // assessment. This reads the same validated, bounded list as Overview.
        mountCyber.latestSubmitted = async function () {
            // Plain null-prototype records: both bounded clients accept them.
            const plain = function (value) { return Object.assign(Object.create(null), value); };
            // The list is ordered by assessment id, not by date, so the latest
            // submitted one is only known once every page has been read. A very
            // large safety bound stops a runaway cursor; reaching it means the
            // answer is unknown (the plan tab says it could not check), never
            // "none" and never an older assessment presented as the latest.
            let after = null, latest = null, complete = false;
            for (let pageCount = 0; pageCount < 100; pageCount++) {
                if (!current(cycle) || cycle.authorityPending) throw invalid();
                const listed = await client.list(plain(after === null ? { limit: 100 } : { limit: 100, afterAssessmentId: after }));
                if (!current(cycle) || cycle.authorityPending) throw invalid();
                listed.assessments.forEach(function (row) {
                    if (row.status === 'submitted' && (!latest || row.updatedAt > latest.updatedAt)) latest = row;
                });
                const nextAfter = listed.nextAfterAssessmentId;
                if (nextAfter === null) { complete = true; break; }
                if (typeof nextAfter !== 'string' || nextAfter === after) throw invalid();
                after = nextAfter;
            }
            if (!complete || !current(cycle) || cycle.authorityPending) throw invalid();
            return latest && plain({ assessmentId: latest.assessmentId, revision: latest.revision, revisionSha256: latest.revisionSha256,
                profileRef: plain(latest.profileRef), submittedAt: latest.updatedAt });
        };
        // A single bounded list supplies both the displayed report and its candidate plan sources.
        const plain = row => Object.assign(Object.create(null), row);
        const toolSource = row => plain({ assessmentId: row.assessmentId, revision: row.revision,
            revisionSha256: row.revisionSha256, profileRef: plain(row.profileRef), submittedAt: row.updatedAt });
        async function submittedForTools() {
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            // #1551: the current assessment does not depend on the list, so both
            // reads start together. The same checks below still bind them.
            const live = cycle.session?.liveAssessmentAvailable === true ? client.live(plain({ view: 'current' })) : null;
            if (live) live.catch(function () {});
            let after = null, complete = false;
            const submitted = [];
            for (let pageCount = 0; pageCount < 100; pageCount++) {
                if (!current(cycle) || cycle.authorityPending) throw invalid();
                const listed = await client.list(plain(after === null ? { limit: 100 } : { limit: 100, afterAssessmentId: after }));
                if (!current(cycle) || cycle.authorityPending) throw invalid();
                listed.assessments.forEach(function (row) { if (row.status === 'submitted') submitted.push(row); });
                const nextAfter = listed.nextAfterAssessmentId;
                if (nextAfter === null) { complete = true; break; }
                if (typeof nextAfter !== 'string' || nextAfter === after) throw invalid();
                after = nextAfter;
            }
            if (!complete) throw invalid();
            submitted.sort(function (a, b) { return b.updatedAt.localeCompare(a.updatedAt) || a.assessmentId.localeCompare(b.assessmentId); });
            let currentAssessment = null;
            if (cycle.session?.liveAssessmentAvailable === true) {
                currentAssessment = (await (live || client.live(plain({ view: 'current' })))).current;
                if (!current(cycle) || cycle.authorityPending || Boolean(currentAssessment) !== Boolean(submitted.length)) throw invalid();
                if (currentAssessment) {
                    const index = submitted.findIndex(row => row.assessmentId === currentAssessment.assessmentId &&
                        row.revisionSha256 === currentAssessment.revisionSha256);
                    if (index < 0) throw invalid();
                    submitted.unshift(submitted.splice(index, 1)[0]);
                }
            }
            return { submitted, currentAssessment };
        }
        const profiles = [value.metadata].concat(Array.isArray(value.profileMetadata) ? value.profileMetadata : []);
        const keys = ['frameworkId', 'frameworkVersion', 'profileId', 'profileVersion', 'catalogueSha256', 'sourceCatalogueSha256'];
        const metadataFor = function (ref) {
            return ref && profiles.find(function (candidate) {
                return Object.keys(ref).length === keys.length && keys.every(function (key) { return ref[key] === candidate.profileRef[key]; });
            }) || null;
        };
        // Simulate buildShareSummary using only the existing, validated NCSC reads.
        // The server independently selects and freezes its own result on creation.
        mountCyber.readShareSummary = async function (name) {
            const { submitted, currentAssessment } = await submittedForTools();
            // For submitted rows the client requires updatedAt === submittedAt.
            // Match LATEST_SQL's descending timestamp and bytewise ID tie-break.
            let latest = null;
            for (const row of submitted) {
                if (!latest || row.updatedAt > latest.updatedAt ||
                    (row.updatedAt === latest.updatedAt && row.assessmentId > latest.assessmentId)) latest = row;
            }
            if (!latest || !current(cycle) || cycle.authorityPending) throw invalid();
            const assessment = currentAssessment?.assessmentId === latest.assessmentId
                ? currentAssessment : (await client.read(latest.assessmentId)).assessment;
            if (!current(cycle) || cycle.authorityPending || assessment.assessmentId !== latest.assessmentId ||
                assessment.revisionSha256 !== latest.revisionSha256 || assessment.submission?.submittedAt !== latest.updatedAt) throw invalid();
            const profile = metadataFor(assessment.profileRef), evaluation = assessment.submission.evaluation;
            if (!profile || evaluation.status !== 'scored' || evaluation.attainment?.status !== 'scored' || !name.trim()) throw invalid();
            const range = score => {
                if (![score.lowerDisplay, score.upperDisplay].every(value => typeof value === 'string' && /^\d{1,3}\.\d%$/.test(value))) throw invalid();
                return { lower: score.lowerDisplay, upper: score.upperDisplay };
            };
            const titles = new Map(profile.controls.map(control => [control.id, control.title]));
            return {
                schemaVersion: 1, organisationName: name.trim().slice(0, 120), assessment: profile.title,
                framework: 'NCSC Cyber Security Framework', submittedAt: assessment.submission.submittedAt,
                overall: range(evaluation.attainment),
                functions: profile.domains.slice().sort((a, b) => a.order - b.order).map(domain => {
                    const score = evaluation.domains.find(item => item.domainId === domain.id)?.attainment;
                    const heading = { id: domain.id, title: domain.title };
                    return score?.status === 'scored' ? { ...heading, status: 'scored', ...range(score) } : { ...heading, status: 'not_scored' };
                }),
                controlsInPlace: evaluation.controls.filter(control => control.attainment?.status === 'scored' &&
                    control.attainment.lowerPercentTenths === 1000 && titles.has(control.controlId)).map(control => titles.get(control.controlId)),
                controlsAssessed: evaluation.controls.length
            };
        };
        mountCyber.readToolActions = async function (read, context) {
            // #1551: the first plan page does not depend on the assessment list,
            // so it starts alongside it and is handed over once, unchanged.
            let early = context ? null : read(FIRST_PLAN_PAGE);
            if (early) early.catch(function () {});
            const planRead = function (path) {
                if (early && path === FIRST_PLAN_PAGE) { const once = early; early = null; return once; }
                return read(path);
            };
            const { submitted, currentAssessment } = context || await submittedForTools();
            if (!submitted.length) return null;
            const plans = window.NoFriesImprovementActionPlanClient;
            const history = cycle.session?.liveAssessmentAvailable === true ? function (before) {
                return client.live(plain(before ? { view: 'history', before } : { view: 'history' }));
            } : null;
            async function assessment(id) {
                const detail = currentAssessment?.assessmentId === id ? currentAssessment : (await client.read(id)).assessment;
                if (!current(cycle) || cycle.authorityPending ||
                    !questionnaire.resultModel(detail, metadataFor(detail.profileRef), organisationId)) throw invalid();
                return detail;
            }
            return plans.readApplicableActions(planRead, organisationId, submitted.map(toolSource), history, assessment);
        };
        // The questionnaire stays in its own page. Read an authorised source
        // without passing any of the customer's questions to the transport.
        mountCyber.readQuestionnaireSources = async function (read) {
            const context = await submittedForTools();
            const latest = context.submitted[0];
            if (!latest) return [];
            const detail = context.currentAssessment || (await client.read(latest.assessmentId)).assessment;
            if (!current(cycle) || cycle.authorityPending || !readinessSelectionCurrent(cycle, snapshot) ||
                detail.assessmentId !== latest.assessmentId || detail.revision !== latest.revision ||
                detail.revisionSha256 !== latest.revisionSha256 || detail.updatedAt !== latest.updatedAt ||
                !keys.every(key => detail.profileRef[key] === latest.profileRef[key])) throw invalid();
            const actions = read && await mountCyber.readToolActions(read, context);
            if (!current(cycle) || cycle.authorityPending || !readinessSelectionCurrent(cycle, snapshot)) throw invalid();
            return window.NoFriesQuestionnaireSources.fromCheck(detail, metadataFor(detail.profileRef), organisationId, actions || []);
        };
        mountCyber.readBoardChecks = async function () {
            const context = await submittedForTools();
            const { submitted, currentAssessment } = context;
            const framework = 'NCSC cyber check';
            const detail = async function (row) {
                const assessment = currentAssessment?.assessmentId === row.assessmentId ? currentAssessment : (await client.read(row.assessmentId)).assessment;
                if (!current(cycle) || cycle.authorityPending) throw invalid();
                const metadata = assessment && metadataFor(assessment.profileRef);
                const model = metadata && questionnaire.resultModel(assessment, metadata, organisationId);
                // No gaps field: an unreadable result must not read as "no priority gaps".
                if (!model) return { assessmentId: row.assessmentId, submittedAt: row.updatedAt, framework: framework, score: null };
                const attainment = assessment.submission.evaluation.attainment;
                const score = attainment.status === 'scored'
                    ? { kind: 'range', lower: attainment.lowerPercentTenths / 10, upper: attainment.upperPercentTenths / 10 } : null;
                return { assessmentId: row.assessmentId, submittedAt: row.updatedAt, framework: framework, score: score,
                    headline: window.NoFriesCheckHeadlines.ncsc(model),
                    controlTitles: planTitles(metadata),
                    gaps: questionnaire.topGaps(model, metadata, metadata.questions.length).map(function (gap) { return { title: gap.title, itemId: gap.itemId }; }),
                    profileKey: JSON.stringify(assessment.profileRef) };
            };
            const latest = submitted[0] ? await detail(submitted[0]) : null;
            let previous = submitted[1] ? await detail(submitted[1]) : null;
            // Scores from different question sets are never compared.
            if (previous && latest && previous.profileKey !== latest.profileKey) previous = null;
            // #1582: with live assessment, the board report compares the current record with how it
            // stood on earlier NZ days. The trend is display only; a failed read says movement is unavailable.
            const live = cycle.session?.liveAssessmentAvailable === true && Boolean(currentAssessment);
            let trend = null;
            if (live) {
                try { trend = (await client.live(plain({ view: 'trend' }))).points; } catch (_) { trend = null; }
                if (!current(cycle) || cycle.authorityPending) throw invalid();
            }
            return { latest: latest, previous: previous, context, ...(live ? { live: true, trend: trend } : {}),
                submitted: submitted.map(function (row) { return { assessmentId: row.assessmentId, submittedAt: row.updatedAt, framework: framework, score: null }; }) };
        };
        const picture = window.NoFriesOrganisationPicture;
        let pictureSelection = null;
        // The NIST framework this organisation is entitled to, if any.
        const nistReference = function () {
            const registry = window.NoFriesDashboardRegistry;
            if (!registry || !Array.isArray(value.paidFrameworks)) return null;
            return registry.paidFrameworks.find(function (row) {
                return row.profileId === 'nf-nist-csf-2-0-core' && value.paidFrameworks.some(function (grant) { return registry.sameFramework(row, grant); });
            }) || null;
        };
        if (picture && typeof picture.mount === 'function') {
            mountCyber.mountPicture = function (root, presentation) {
                if (!current(cycle)) throw invalid();
                return picture.mount(root, { metadata: value.metadata, ...profileMetadata, client: client, organisationId: organisationId,
                    liveAssessmentAvailable: cycle.session?.liveAssessmentAvailable === true,
                    // #1008: the Not applicable review; buttons only where the module is editable.
                    ...(cycle.session?.naReviewAvailable === true ? { naReview: { editable: value.presentationMode === 'editable',
                        current: function () { return current(cycle) && !cycle.authorityPending && cycle.session?.naReviewAvailable === true; } } } : {}),
                    ...reportDownloadOptions(cycle, snapshot),
                    // #948 L13: after a confirmed NCSC change, offer the related NIST outcomes
                    // through the organisation's own NIST host. Any failure shows nothing.
                    ...(cycle.session?.liveAssessmentAvailable === true && typeof mountCyber.paidHost === 'function' && nistReference() ? {
                        relatedOutcomes: function (container, source, next, stillShown) {
                            const ref = nistReference();
                            if (!ref || !current(cycle) || cycle.authorityPending) return Promise.resolve(null);
                            // The slot may be off the page while Overview reloads the newer assessment.
                            // Only the latest confirmed change's slot may be filled (stillShown).
                            const host = mountCyber.paidHost(ref, function () {
                                return current(cycle) && !cycle.authorityPending && cycle.session?.liveAssessmentAvailable === true &&
                                    (typeof stillShown !== 'function' || stillShown() === true);
                            });
                            return (async function () {
                                const factory = await host.renderer('results');
                                if (!host.live() || !factory.relatedOutcomes) return null;
                                const page = await host.request('/assessments');
                                if (!host.live() || !page || page.schemaVersion !== 1 || !page.publication) return null;
                                return factory.relatedOutcomes.mount(container, { host: host, session: { liveAssessmentAvailable: true },
                                    organisationId: organisationId, source: source, next: next, publication: page.publication, results: factory });
                            }()).catch(function () { return null; }).finally(function () { host.destroy(); });
                        }
                    } : {}),
                    ...(typeof presentation.openCategory === 'function' ? { openCategory: function (selection) {
                        if (current(cycle) && !cycle.authorityPending && cycle.session?.liveAssessmentAvailable === true) {
                            presentation.openCategory(selection);
                        }
                    } } : {}),
                    summary: presentation.summary, displayName: presentation.displayName,
                    ...(typeof presentation.contactControl === 'function' ? { contactControl: presentation.contactControl } : {}),
                    ...(!pictureSelection && !presentation.detailsId ? { readFirstPaint: async function () {
                        if (!current(cycle) || cycle.authorityPending) throw invalid();
                        const actions = typeof presentation.openImprovement === 'function' && cycle.improvement;
                        const response = await pageRead(cycle, FIRST_PAINT + (actions ? '&actions=1' : ''),
                            snapshot.generation, { readBody: client.readOverviewBody });
                        if (response.status === 401 || response.status === 403 && response.value?.code === 'dashboard_access_denied') {
                            const error = invalid(); error.status = response.status; failure(cycle, error); throw error;
                        }
                        const result = requireSuccess(response);
                        if (!current(cycle) || cycle.authorityPending || !fields(result, ['page', 'detail', 'actions'])) throw invalid();
                        const checked = client.validateOverview(result.page, result.detail);
                        // A null Actions value means the optional card was not read; the picture reads it separately.
                        if (!actions && result.actions !== null || actions && result.actions !== null && (!Array.isArray(result.actions.lists) ||
                            result.actions.lists.length > ACTION_PLAN_LIMIT || picture.actionSummary(result.actions, value.metadata) === null)) throw invalid();
                        informationRead(cycle);
                        // #1521: the first-paint bundle has no owner identity, so resolve "You" as the separate reads do.
                        const currentOwner = result.actions ? await actionOwner(cycle, result.actions.lists, async function (path) {
                            if (!current(cycle) || cycle.authorityPending) throw invalid();
                            const value = requireSuccess(await request(cycle, path, undefined, snapshot.generation));
                            if (!current(cycle) || cycle.authorityPending) throw invalid();
                            return value;
                        }) : null;
                        return { ...checked, actions: result.actions && currentOwner ? { ...result.actions, currentOwner } : result.actions };
                    } } : {}),
                    ...(presentation.detailsId || pictureSelection ? { initialAssessmentId: presentation.detailsId || pictureSelection }
                        : pictureLatestHint(snapshot.selectedBindingId) ? { likelyAssessmentId: pictureLatestHint(snapshot.selectedBindingId) } : {}),
                    onSelection: function (assessmentId, source) {
                        if (!current(cycle)) return;
                        if (source === 'user') pictureSelection = assessmentId;
                        // Only the default choice is remembered, never a manual one.
                        else if (!pictureSelection) savePictureLatestHint(snapshot.selectedBindingId, assessmentId);
                    },
                    detailsGate: presentation.detailsGate,
                    ...reportOptions(),
                    openCyber: presentation.openCyber,
                    ...(typeof presentation.openImprovement === 'function' ? { openImprovement: function (sourceAssessment) {
                        if (!current(cycle) || cycle.authorityPending) return Promise.resolve(false);
                        return presentation.openImprovement(sourceAssessment);
                    }, openAction: function (target, openOwnerForm) {
                        if (!current(cycle) || cycle.authorityPending) return Promise.resolve(false);
                        if (!target || typeof target.planId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(target.planId) ||
                            typeof target.actionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(target.actionId) ||
                            !Number.isSafeInteger(target.planRevision) || target.planRevision < 0 || target.planRevision > 1024) return Promise.resolve(false);
                        const chosen = Object.freeze({ bindingId: snapshot.selectedBindingId, planId: target.planId,
                            actionId: target.actionId, planRevision: target.planRevision, openOwnerForm: openOwnerForm === true });
                        cycle.workQueueTarget = chosen;
                        return Promise.resolve(presentation.openImprovement()).then(function (opened) {
                            if (opened !== true && cycle.workQueueTarget === chosen) cycle.workQueueTarget = null;
                            return opened === true;
                        }, function () {
                            if (cycle.workQueueTarget === chosen) cycle.workQueueTarget = null;
                            return false;
                        });
                    } } : {}),
                    ...(typeof presentation.openImprovement === 'function' ? { planGap: function (sourceAssessment, itemId, stillCurrent) {
                        return openGapPlan(cycle, snapshot, presentation, sourceAssessment, itemId, stillCurrent);
                    } } : {}),
                    ...(typeof presentation.openImprovement === 'function' && cycle.improvement
                        ? { readActions: function () { return improvementActions(cycle, snapshot); },
                            readBoardPlan: function (selection) {
                                return window.NoFriesImprovementActionPlanClient.readBoardPlan(async function (path) {
                                    if (!current(cycle) || cycle.authorityPending) throw invalid();
                                    const result = await request(cycle, path, undefined, snapshot.generation);
                                    if (!current(cycle) || cycle.authorityPending) throw invalid();
                                    if (result.status === 401 || result.status === 403 && result.value?.code === 'dashboard_access_denied') {
                                        const error = invalid(); error.status = result.status; failure(cycle, error); throw error;
                                    }
                                    return result;
                                }, organisationId, selection);
                            } } : {}) });
            };
        }
        return mountCyber;
    }
    // Overview's Actions card. Reads only the existing plan index and list
    // routes; any failure leaves the card absent and the rest of Overview intact.
    const OWNER_SUBJECT = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
    // #889, #1521: when an action was assigned to a member ("Assign to me"), ask the plan's
    // editor who the signed-in member is, as the Plan does, so Overview can say "You".
    // Any failure leaves the owner unresolved; it never blocks the Actions card.
    async function actionOwner(cycle, lists, read) {
        const assignedList = lists.find(function (list) {
            return list && list.scope && typeof list.scope.planId === 'string' && Array.isArray(list.actions) &&
                list.actions.some(function (action) { return action && typeof action.ownerSubjectKey === 'string' && action.ownerSubjectKey; });
        });
        if (!assignedList) return null;
        try {
            const editor = await read('/api/dashboard/improvement/editor?planId=' + encodeURIComponent(assignedList.scope.planId));
            const choices = editor && Array.isArray(editor.ownerChoices) ? editor.ownerChoices : [];
            if (choices.length === 1 && choices[0] && typeof choices[0].subjectKey === 'string' && OWNER_SUBJECT.test(choices[0].subjectKey)) return choices[0].subjectKey;
        } catch (error) { if (!current(cycle) || cycle.authorityPending) throw error; }
        return null;
    }
    async function improvementActions(cycle, snapshot) {
        const read = async function (path) {
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            const value = requireSuccess(await request(cycle, path, undefined, snapshot.generation));
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            return value;
        };
        const listPath = function (planId) { return '/api/dashboard/improvement/list?planId=' + encodeURIComponent(planId); };
        // Early reads for the plans listed last time. A failure here is ignored; the normal read below decides.
        const early = new Map(actionPlansHint(snapshot.selectedBindingId).map(function (planId) {
            return [planId, read(listPath(planId)).then(function (value) { return value; }, function () { return null; })];
        }));
        const page = await read('/api/dashboard/improvement/plans?limit=' + ACTION_PLAN_LIMIT);
        if (!page || !Array.isArray(page.plans) || page.plans.length > ACTION_PLAN_LIMIT) throw invalid();
        const lists = await Promise.all(page.plans.map(function (plan) {
            if (!plan || typeof plan.planId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(plan.planId)) throw invalid();
            const started = early.get(plan.planId);
            if (!started) return read(listPath(plan.planId));
            return started.then(function (value) {
                // Use the early list only for the exact plan revision the fresh index reports.
                const same = !!value && !!value.scope && value.scope.planId === plan.planId &&
                    Number.isSafeInteger(plan.planRevision) && value.planRevision === plan.planRevision;
                return same ? value : read(listPath(plan.planId));
            });
        }));
        if (current(cycle) && !cycle.authorityPending) saveActionPlansHint(snapshot.selectedBindingId, page.plans.map(function (plan) { return plan.planId; }));
        const currentOwner = await actionOwner(cycle, lists, read);
        const result = { lists: lists, more: page.nextAfterPlanId !== null, ...(currentOwner ? { currentOwner: currentOwner } : {}) };
        // Advance "Information as at" only when the Actions card will accept
        // every list it was given; an invalid list leaves the time unchanged.
        const picture = window.NoFriesOrganisationPicture;
        if (current(cycle) && !cycle.authorityPending && picture && typeof picture.actionSummary === 'function' &&
            picture.actionSummary(result) !== null) informationRead(cycle);
        return result;
    }
    function detailsPort(cycle, snapshot) {
        const isCurrent = () => current(cycle) && !cycle.authorityPending;
        async function perform(body) {
            if (!isCurrent()) throw invalid();
            const result = await request(cycle, '/api/dashboard/representative-details', body, snapshot.generation);
            const value = result.value;
            // #655, #922: a ready read may name who saved the details (name and role only).
            const named = !!value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'details');
            if (!isCurrent() || result.status !== 200 || !fields(value, named ? ['schemaVersion', 'status', 'details'] : ['schemaVersion', 'status']) ||
                value.schemaVersion !== 1 || !['ready', 'details_required', 'result_required'].includes(value.status)) throw invalid();
            if (named && (value.status !== 'ready' || !fields(value.details, ['name', 'role']) ||
                typeof value.details.name !== 'string' || !value.details.name.trim() || value.details.name.length > 160 ||
                typeof value.details.role !== 'string' || !value.details.role.trim() || value.details.role.length > 120)) throw invalid();
            return named ? { schemaVersion: 1, status: value.status, details: { name: value.details.name.trim(), role: value.details.role.trim() } }
                : { schemaVersion: 1, status: value.status };
        }
        return { read: () => perform(), save: perform, isCurrent };
    }
    // #608: read and save the organisation's own profile. The server checks
    // membership and, to save, organisation.manage; this only shapes results.
    // read() resolves to the profile; save(values) to { status, profile? }.
    // #734 (A): previous sign-in and "sign out of all other sessions" for this
    // customer sign-in realm. Same-origin requests; the server keeps no CSRF
    // token here and refuses any cross-site request.
    function securityPort(cycle) {
        const isCurrent = () => current(cycle) && !cycle.authorityPending;
        const iso = value => value === null || typeof value === 'string' && !Number.isNaN(Date.parse(value));
        let base = securityBases.length === 1 ? securityBases[0] : null;
        async function fetchFrom(root, path, method) {
            if (!isCurrent()) throw invalid();
            const response = await window.fetch(root + path, { method: method, credentials: 'same-origin', cache: 'no-store',
                headers: { Accept: 'application/json' } });
            if (!isCurrent()) throw invalid();
            return response;
        }
        async function call(path, method) {
            if (base === null) {
                // Only a read finds the service; a sign-out is never sent to a guess.
                if (method !== 'GET') throw invalid();
                for (const root of securityBases) {
                    const response = await fetchFrom(root, path, method);
                    if (response.status === 200) return { root: root, value: await response.json() };
                    if (![401, 404].includes(response.status)) throw invalid();
                }
                throw invalid();
            }
            const response = await fetchFrom(base, path, method);
            if (response.status !== 200) throw invalid();
            return { root: base, value: await response.json() };
        }
        return {
            async read() {
                const found = await call('/security', 'GET'), value = found.value;
                if (!fields(value, ['lastSignInAt', 'previousSignInAt', 'signedOutOthersAt', 'sessionHours', 'signOutOthersAvailable', 'signInHistoryAvailable']) ||
                    !iso(value.lastSignInAt) || !iso(value.previousSignInAt) || !iso(value.signedOutOthersAt) || typeof value.signOutOthersAvailable !== 'boolean' ||
                    typeof value.signInHistoryAvailable !== 'boolean') throw invalid();
                base = found.root; // Kept for sign-out only once its answer checks out.
                return value;
            },
            async signOutOthers() {
                const value = (await call('/sign-out-others', 'POST')).value;
                if (!fields(value, ['signedOutOthers', 'at']) || value.signedOutOthers !== true) throw invalid();
                return value;
            }
        };
    }
    // #765 B: the consultant No Fries assigned to this company; admins can remove them.
    // #734 B: the signed-in person's own recent changes in this organisation.
    function activityPort(cycle, snapshot) {
        const ACTIONS = ['ncsc.create', 'ncsc.save', 'ncsc.submit', 'assessment.write', 'improvement.write', 'organisation.manage', 'representative.record', 'contact.request'];
        return {
            async read() {
                if (!current(cycle) || cycle.authorityPending) throw invalid();
                const result = await request(cycle, '/api/dashboard/activity', undefined, snapshot.generation);
                if (!current(cycle)) throw invalid();
                const value = result.value;
                if (result.status !== 200 || !fields(value, ['schemaVersion', 'windowDays', 'entries']) || value.schemaVersion !== 1 ||
                    !Number.isSafeInteger(value.windowDays) || value.windowDays < 1 || value.windowDays > 366 ||
                    !Array.isArray(value.entries) || value.entries.length > 20 || !value.entries.every(function (item) {
                        return fields(item, ['at', 'action', 'result']) && canonicalDate(item.at) && ACTIONS.includes(item.action) &&
                            ['succeeded', 'denied', 'failed'].includes(item.result);
                    })) throw invalid();
                return value;
            }
        };
    }
    function consultantPort(cycle, snapshot) {
        const PATH = '/api/dashboard/consultants';
        const isCurrent = () => current(cycle) && !cycle.authorityPending;
        const listed = value => value && Array.isArray(value.consultants) && value.consultants.length <= 10 && value.consultants.every(item =>
            fields(item, ['assignmentId', 'displayName', 'assignedAt', 'status']) && UUID.test(item.assignmentId) && canonicalDate(item.assignedAt) &&
            typeof item.displayName === 'string' && item.displayName === item.displayName.trim() && item.displayName.length > 0 && item.displayName.length <= 160 &&
            !/[\u0000-\u001f\u007f-\u009f\p{Cf}]/u.test(item.displayName) && ['active', 'pending'].includes(item.status));
        async function call(body) {
            if (!isCurrent()) throw invalid();
            const result = await request(cycle, PATH, body, snapshot.generation);
            if (!isCurrent()) throw invalid();
            return result;
        }
        return {
            isCurrent,
            async read() {
                const result = await call(undefined);
                if (result.status !== 200 || !fields(result.value, ['schemaVersion', 'consultants']) || result.value.schemaVersion !== 1 || !listed(result.value)) throw invalid();
                return result.value.consultants;
            },
            async remove(assignmentId) {
                if (!UUID.test(assignmentId)) throw invalid();
                const result = await call({ action: 'remove', assignmentId: assignmentId });
                const value = result.value;
                if (result.status === 200 && fields(value, ['removed', 'consultants']) && value.removed === assignmentId && listed(value)) return { status: 'removed', consultants: value.consultants };
                if (result.status === 403) return { status: 'denied' };
                if (result.status === 404) return { status: 'gone' };
                throw invalid();
            }
        };
    }
    // #1409: Settings > API access. The server checks the admin role, the paid plan and the
    // api_access switch on every call; a new key's token is shown once and never stored here.
    function apiKeysOption(cycle, snapshot) {
        const PATH = '/api/dashboard/api-keys';
        const live = function () { return current(cycle) && !cycle.authorityPending; };
        const valid = function (value) {
            return !!value && value.schemaVersion === 1 && Array.isArray(value.keys) && value.keys.length <= 20 && value.keys.every(function (key) {
                return key && typeof key.keyId === 'string' && UUID.test(key.keyId) && typeof key.label === 'string' &&
                    ['live', 'revoked', 'expired'].includes(key.status);
            });
        };
        const REFUSED = { api_key_limit: 'You already have five live keys. Revoke one first.', api_key_denied: 'Only an organisation admin on the paid plan can manage API keys.',
            api_key_not_found: 'That key was already revoked.', api_key_input_invalid: 'Check the name and try again.' };
        async function send(body) {
            if (!live()) throw invalid();
            const result = await request(cycle, PATH, body, snapshot.generation);
            if (!live()) throw invalid();
            if (result.status === 401) { const error = invalid(); error.status = 401; failure(cycle, error); throw error; }
            if (result.status === 200 && valid(result.value) && (body === undefined || body.action !== 'create' ||
                typeof result.value.token === 'string' && /^nfk_[A-Za-z0-9_-]{43}$/.test(result.value.token) &&
                typeof result.value.created === 'string' && UUID.test(result.value.created))) return { status: 'saved', value: result.value };
            const code = result.value && result.value.code;
            return { status: 'refused', message: Object.prototype.hasOwnProperty.call(REFUSED, code) ? REFUSED[code] : null };
        }
        const port = {
            read: function () { return send(undefined); },
            create: function (label, expiresInDays) { return send({ action: 'create', label: label, expiresInDays: expiresInDays }); },
            revoke: function (keyId) { return send({ action: 'revoke', keyId: keyId }); }
        };
        return { mount: function (section) { return window.NoFriesApiKeysPanel.mount(section, port, { origin: window.location.origin }); } };
    }
    // #1419: signed webhook endpoints. The server checks the admin role, the paid plan and the
    // webhooks switch. A signing secret is shown once and never stored here.
    function webhooksOption(cycle, snapshot) {
        const PATH = '/api/dashboard/webhooks';
        const live = function () { return current(cycle) && !cycle.authorityPending; };
        const TYPES = ['webhook.test', 'assessment.updated', 'evidence.updated', 'actions.updated', 'registers.updated', 'obligations.reviewed', 'health.updated'];
        const valid = function (value) {
            return !!value && value.schemaVersion === 1 && Array.isArray(value.eventTypes) && value.eventTypes.every(function (type) { return TYPES.includes(type); }) &&
                Array.isArray(value.endpoints) && value.endpoints.length <= 20 && value.endpoints.every(function (endpoint) {
                    return endpoint && typeof endpoint.endpointId === 'string' && UUID.test(endpoint.endpointId) && typeof endpoint.label === 'string' &&
                        typeof endpoint.url === 'string' && /^https:\/\//.test(endpoint.url) && Array.isArray(endpoint.events) &&
                        ['waiting', 'live', 'off', 'stopped'].includes(endpoint.status) && Number.isSafeInteger(endpoint.failures);
                }) &&
                Array.isArray(value.events) && value.events.length <= 50 && value.events.every(function (event) {
                    return event && typeof event.eventId === 'string' && UUID.test(event.eventId) && TYPES.includes(event.type) &&
                        ['pending', 'sending', 'delivered', 'failed', 'cancelled'].includes(event.status) && Number.isSafeInteger(event.attempts);
                });
        };
        const REFUSED = { webhook_limit: 'You already have three endpoints switched on. Switch one off first.',
            webhook_denied: 'Only an organisation admin on the paid plan can manage webhooks.',
            webhook_not_found: 'That endpoint was already switched off.',
            webhook_test_pending: 'A test is already waiting to be sent to that endpoint. Check its status below.',
            webhook_input_invalid: 'Check the name, the HTTPS address and the events, then try again.' };
        const secretNeeded = function (body) { return body !== undefined && (body.action === 'create' || body.action === 'rotate'); };
        async function send(body) {
            if (!live()) throw invalid();
            const result = await request(cycle, PATH, body, snapshot.generation);
            if (!live()) throw invalid();
            if (result.status === 401) { const error = invalid(); error.status = 401; failure(cycle, error); throw error; }
            if (result.status === 200 && valid(result.value) && (!secretNeeded(body) ||
                typeof result.value.secret === 'string' && /^whsec_[A-Za-z0-9+/]{43}=$/.test(result.value.secret) &&
                (body.action !== 'create' || typeof result.value.created === 'string' && UUID.test(result.value.created)))) return { status: 'saved', value: result.value };
            const code = result.value && result.value.code;
            return { status: 'refused', message: Object.prototype.hasOwnProperty.call(REFUSED, code) ? REFUSED[code] : null };
        }
        const port = {
            read: function () { return send(undefined); },
            create: function (label, url, events) { return send({ action: 'create', label: label, url: url, events: events }); },
            test: function (endpointId) { return send({ action: 'test', endpointId: endpointId }); },
            rotate: function (endpointId) { return send({ action: 'rotate', endpointId: endpointId }); },
            disable: function (endpointId) { return send({ action: 'disable', endpointId: endpointId }); }
        };
        return { mount: function (section) { return window.NoFriesWebhooksPanel.mount(section, port); } };
    }
    // #778: list, create and revoke read-only share links. The server checks
    // membership and, to create or revoke, organisation.manage; it builds the
    // summary itself. A created token is shown once and never stored here.
    function sharePort(cycle, snapshot, cyber) {
        const PATH = '/api/dashboard/share-links';
        const isCurrent = () => current(cycle) && !cycle.authorityPending;
        const listed = value => value && Array.isArray(value.links) && value.links.length <= 50 && value.links.every(link =>
            fields(link, ['shareId', 'status', 'createdAt', 'expiresAt', 'revokedAt', 'viewCount', 'lastViewedAt', 'createdByYou', ...(link?.review === true ? ['review'] : [])]) &&
            UUID.test(link.shareId) && ['live', 'revoked', 'expired'].includes(link.status) && Number.isSafeInteger(link.viewCount));
        async function call(body) {
            if (!isCurrent()) throw invalid();
            const result = await request(cycle, PATH, body, snapshot.generation);
            if (!isCurrent()) throw invalid();
            return result;
        }
        async function create(command) {
            const result = await call(command);
            const value = result.value;
            if (result.status === 200 && fields(value, ['created', 'token', 'links']) && /^[A-Za-z0-9_-]{43}$/.test(value.token) && listed(value)) {
                const shareId = value.created?.shareId;
                if (!value.links.some(link => link.shareId === shareId && link.status === 'live' &&
                    (link.review === true) === (command.action === 'createReview'))) throw invalid();
                return { status: 'created', shareId, url: window.location.origin + '/api/share/' + value.token, links: value.links };
            }
            const code = value && value.code;
            if (result.status === 403) return { status: 'denied' };
            if (result.status === 409 && code === 'share_link_no_results') return { status: 'no_results' };
            if (result.status === 409 && code === 'share_link_changed') return { status: 'changed' };
            if (result.status === 409 && code === 'share_link_limit') return { status: 'limit' };
            throw invalid();
        }
        return {
            isCurrent,
            async preview(name) {
                if (!isCurrent() || !cyber) throw invalid();
                // Another admin may have edited or cleared the name since Settings opened.
                if (cycle.session?.organisationProfileAvailable === true) {
                    const profile = await profilePort(cycle, snapshot).read();
                    name = profile.displayName || profile.signUpName;
                }
                const summary = await cyber.readShareSummary(name);
                if (!isCurrent()) throw invalid();
                return summary;
            },
            async read() {
                const result = await call(undefined);
                const value = result.value;
                if (result.status !== 200 || !fields(value, ['schemaVersion', 'resultsAvailable', 'expiryDays', 'defaultExpiryDays', 'links']) ||
                    value.schemaVersion !== 1 || typeof value.resultsAvailable !== 'boolean' || !Array.isArray(value.expiryDays) || !listed(value)) throw invalid();
                return value;
            },
            async create(expiresInDays, summary, expiryDate) {
                const bytes = new TextEncoder().encode(JSON.stringify(summary));
                const digest = await window.crypto.subtle.digest('SHA-256', bytes);
                const previewSha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
                return create({ action: 'create', expiresInDays, expiryDate, previewSha256 });
            },
            createReview: (expiresInDays, requests) => create({ action: 'createReview', expiresInDays, requests }),
            async revoke(shareId) {
                const result = await call({ action: 'revoke', shareId: shareId });
                if (result.status === 200 && fields(result.value, ['revoked', 'links']) && result.value.revoked === shareId && listed(result.value)) return { status: 'revoked', links: result.value.links };
                if (result.status === 403) return { status: 'denied' };
                if (result.status === 404) return { status: 'gone' };
                throw invalid();
            }
        };
    }
    function profilePort(cycle, snapshot) {
        const PATH = '/api/dashboard/organisation-profile';
        const isCurrent = () => current(cycle) && !cycle.authorityPending;
        // #922: the corrected names (null when not set) come with the profile.
        const name = (item, maximum) => item === null || typeof item === 'string' && item.length > 0 && item.length <= maximum &&
            item === item.trim() && !/[\u0000-\u001f\u007f-\u009f<>]/u.test(item);
        const profile = value => fields(value, ['schemaVersion', 'revision', 'website', 'industry', 'region', 'sizeBand',
            'displayName', 'boardName', 'boardRole', 'updatedAt',
            ...(Object.prototype.hasOwnProperty.call(value || {}, 'choices') ? ['choices', 'signUpName'] : [])]) && value.schemaVersion === 1 &&
            Number.isSafeInteger(value.revision) && value.revision >= 0 && name(value.displayName, 200) &&
            (!Object.prototype.hasOwnProperty.call(value, 'choices') || typeof value.signUpName === 'string' && value.signUpName.length > 0 && value.signUpName.length <= 200) &&
            name(value.boardName, 160) && name(value.boardRole, 120) && (value.boardName === null) === (value.boardRole === null) ? value : null;
        return {
            isCurrent,
            async read() {
                if (!isCurrent()) throw invalid();
                const result = await request(cycle, PATH, undefined, snapshot.generation);
                const value = isCurrent() && result.status === 200 && profile(result.value);
                if (!value || !value.choices) throw invalid();
                return value;
            },
            async save(values) {
                if (!isCurrent()) throw invalid();
                const result = await request(cycle, PATH, values, snapshot.generation);
                if (!isCurrent()) throw invalid();
                if (result.status === 200 && profile(result.value)) return { status: 'saved', profile: result.value };
                const code = result.value && result.value.code;
                if (result.status === 409 && code === 'organisation_profile_conflict' && profile(result.value.profile)) return { status: 'conflict', profile: result.value.profile };
                if (result.status === 403) return { status: 'denied' };
                if (result.status === 400) return { status: 'invalid' };
                throw invalid();
            }
        };
    }
    // #409: one "Ask No Fries to contact me" action. A fresh operation id per
    // user action; a network failure or 503 retries that same id, which the
    // server replays as the original outcome. Nothing is stored in the browser.
    function contactSender(cycle, snapshot) {
        return async function (topic) {
            const body = { operationId: secureId(), topic: topic, consentVersion: 'contact-request-v1' };
            for (let attempt = 0; attempt < CONTACT_ATTEMPTS; attempt += 1) {
                if (attempt) {
                    await new Promise(function (resolve) {
                        const timer = window.setTimeout(resolve, CONTACT_RETRY_MS * attempt);
                        cycle.cleanup.push(function () { window.clearTimeout(timer); resolve(); });
                    });
                }
                if (!current(cycle) || cycle.authorityPending) return 'failed';
                let result;
                try { result = await request(cycle, '/api/dashboard/contact-requests', body, snapshot.generation); }
                catch (_) { continue; }
                if (!current(cycle)) return 'failed';
                if (result.status === 503) continue;
                if (result.status === 401) { const error = invalid(); error.status = 401; failure(cycle, error); return 'failed'; }
                const value = result.value;
                if (result.status === 200 && fields(value, ['schemaVersion', 'status']) && value.schemaVersion === 1 &&
                    ['requested', 'already_requested'].includes(value.status)) return value.status;
                return 'failed';
            }
            return 'failed';
        };
    }
    function improvementOptions(cycle, snapshot, organisationId, cyber) {
        const factory = window.NoFriesImprovementActionPlanClient;
        if (!factory || typeof factory.mount !== 'function') throw invalid();
        return function (root, presentation) {
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            const result = factory.mount(root, {
                organisationId: organisationId,
                ...(cycle.workQueueTarget && cycle.workQueueTarget.bindingId === snapshot.selectedBindingId
                    ? { openOwnerForm: cycle.workQueueTarget.openOwnerForm === true,
                        initialTarget: { planId: cycle.workQueueTarget.planId, actionId: cycle.workQueueTarget.actionId,
                        planRevision: cycle.workQueueTarget.planRevision } } : {}),
                sourceAssessment: presentation && presentation.sourceAssessment,
                ...(cyber && cyber.controlTitles ? { controlTitles: cyber.controlTitles } : {}),
                ...(cyber && cyber.itemFollowUps ? { itemFollowUps: cyber.itemFollowUps } : {}),
                ...(cyber?.completedAnswer ? { completedAnswer: cyber.completedAnswer } : {}),
                ...(cyber && typeof cyber.planWording === 'function' ? { planWording: cyber.planWording } : {}),
                ...(cyber && typeof cyber.latestSubmitted === 'function' ? { latestSource: cyber.latestSubmitted } : {}),
                // #1103: evidence uploads come with paid NIST or ISO access; the server re-checks.
                ...(cyber && Array.isArray(cyber.paidFrameworks) && cyber.paidFrameworks.length > 0 ? evidenceOptions(cycle, snapshot) : {}),
                newId: secureId,
                isCurrent: function () { return current(cycle) && !cycle.authorityPending; },
                request: async function (path, body) {
                    if (!current(cycle) || cycle.authorityPending) throw invalid();
                    // The existing request wrapper owns current generation,
                    // cookies, media, origin, budget and cancellation behavior.
                    const result = await request(cycle, path, body, snapshot.generation);
                    if (!current(cycle) || cycle.authorityPending) throw invalid();
                    if ([401, 403].includes(result.status)) {
                        const error = invalid(); error.status = result.status; failure(cycle, error); throw error;
                    }
                    return { status: result.status, value: result.value };
                },
                // Only after the plan client has validated the response.
                onAccepted: function () { informationRead(cycle); }
            });
            cycle.workQueueTarget = null;
            return result;
        };
    }
    // #1084: the Evidence page lists files and reviews from applicable completed actions. Read-only; any failure stays on the page.
    function evidencePageOptions(cycle, snapshot, cyber, adminReportPreview) {
        const register = window.NoFriesEvidenceRegister, client = window.NoFriesImprovementActionPlanClient;
        if (!register || typeof register.mount !== 'function' || !client || typeof client.readApplicableActions !== 'function' ||
            !cyber || typeof cyber.readToolActions !== 'function') return null;
        const files = evidenceOptions(cycle, snapshot);
        const read = async function (path) {
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            const result = await request(cycle, path, undefined, snapshot.generation);
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            if (result.status === 401 || result.status === 403 && result.value?.code === 'dashboard_access_denied') {
                const error = invalid(); error.status = result.status; failure(cycle, error); throw error;
            }
            return result;
        };
        const mount = function (root, presentation) {
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            let alive = true, handle = null, preview = null, accessReview = null, devices = null, microsoft365 = null, google = null;
            const isCurrent = () => alive && current(cycle) && !cycle.authorityPending &&
                cycle.session?.selectedBindingId === snapshot.selectedBindingId && cycle.session.generation === snapshot.generation &&
                Date.parse(cycle.session.expiresAt) > Date.now();
            const loading = document.createElement('p');
            loading.textContent = 'Loading your evidence…';
            const clear = function () {
                for (const part of [devices, microsoft365, google, accessReview, preview, handle]) if (part && typeof part.destroy === 'function') part.destroy();
                devices = microsoft365 = google = accessReview = preview = handle = null;
            };
            const load = async function () {
                if (!alive || !current(cycle)) return;
                clear(); root.replaceChildren(loading);
                try {
                    const actions = await cyber.readToolActions(read);
                    if (!alive || !current(cycle) || cycle.authorityPending) return;
                    root.replaceChildren();
                    handle = register.mount(root, { plan: { actions: actions || [] }, now: new Date(),
                        ...(typeof files.downloadEvidence === 'function' ? { downloadEvidence: files.downloadEvidence } : {}),
                        openPlan: function () { presentation.navigate('improvement_plan'); } });
                    const evidencePost = path => async function (body) {
                        if (!isCurrent()) throw invalid();
                        const result = await request(cycle, path, body, snapshot.generation);
                        if (!isCurrent()) throw invalid();
                        if (result.status === 401 || result.status === 403 && result.value?.code === 'dashboard_access_denied') {
                            const error = invalid(); error.status = result.status; failure(cycle, error); throw error;
                        }
                        return result;
                    };
                    // #1286: live Datto device health; the card stays hidden unless staff linked a site.
                    if (adminReportPreview && isCurrent() && window.NoFriesDeviceHealthCard) devices = window.NoFriesDeviceHealthCard.mount(root, isCurrent,
                        { newId: secureId, send: evidencePost('/api/dashboard/evidence/device-health') });
                    // #1287: Microsoft 365 MFA counts; hidden unless the app settings exist.
                    if (adminReportPreview && isCurrent() && window.NoFriesMicrosoft365Card) {
                        const returned = microsoft365Return; microsoft365Return = null;
                        microsoft365 = window.NoFriesMicrosoft365Card.mount(root, isCurrent, { newId: secureId, returned,
                            send: evidencePost('/api/dashboard/evidence/microsoft-365'),
                            navigate: function (url) { if (isCurrent()) window.location.assign(url); } });
                    }
                    // #1438: Google Workspace 2-Step Verification counts; hidden unless the Google client settings exist.
                    if (adminReportPreview && isCurrent() && window.NoFriesGoogleWorkspaceCard) {
                        const returned = googleWorkspaceReturn; googleWorkspaceReturn = null;
                        google = window.NoFriesGoogleWorkspaceCard.mount(root, isCurrent, { newId: secureId, returned,
                            send: evidencePost('/api/dashboard/evidence/google-workspace'),
                            navigate: function (url) { if (isCurrent()) window.location.assign(url); } });
                    }
                    if (adminReportPreview && isCurrent() && window.NoFriesAccessReview) {
                        accessReview = window.NoFriesAccessReview.mount(root, isCurrent, {
                            organisation: cycle.selectedOrganisationName, newId: secureId, send: evidencePost('/api/dashboard/evidence/access-reviews')
                        });
                    }
                    if (adminReportPreview && isCurrent()) preview = window.NoFriesAdminReportPreview.mount(root, isCurrent, {
                        organisation: cycle.selectedOrganisationName, newId: secureId, send: evidencePost('/api/dashboard/evidence/admin-reports')
                    });
                    informationRead(cycle);
                } catch (_) {
                    if (alive && current(cycle)) { clear(); panelFailure(root, 'Evidence could not load.', load); }
                }
            };
            load();
            return { destroy: function () { alive = false; clear(); } };
        };
        mount.readQuestionnaireSources = () => cyber.readQuestionnaireSources(read);
        return mount;
    }
    function readinessQuestions(key) {
        if (key === 'essential_eight_ml1') return window.NoFriesEssentialEightMl1Content.groups.flatMap(group => group.questions);
        if (key === 'nz_privacy') return window.NoFriesNzPrivacyContent.questions;
        if (key === 'au_privacy') return window.NoFriesAuPrivacyCheckContent.questions;
    }
    function boardToolResult(tool, tools) {
        const headlines = window.NoFriesCheckHeadlines;
        let result, updatedAt = tools.answers?.updatedAt;
        if (tool.key === 'it_optimisation') {
            const inputs = itReviewInputs(tools);
            const hasValue = value => value != null && value !== '';
            if (!Object.values(inputs.support).some(hasValue) && !IT_KINDS.some(kind => inputs[kind].some(row =>
                Object.entries(row).some(([key, value]) => key !== 'id' && hasValue(value))))) return null;
            result = headlines.itReview(window.NoFriesItReviewContent.findings(inputs));
            // Removing a row can also change the findings.
            const stamps = [...tools.records, ...(tools.answers ? [tools.answers] : [])].map(row => row.updatedAt);
            if (!stamps.every(canonicalDate)) throw invalid();
            updatedAt = stamps.sort().at(-1);
        } else {
            const questions = tool.key === 'ai_governance' ? window.NoFriesAiUseCheckContent.questions : readinessQuestions(tool.key);
            result = headlines.practices(tool.key, questions, tools.answers?.payload?.answers);
        }
        if (!result) return null;
        if (!canonicalDate(updatedAt)) throw invalid();
        return { label: tool.label, headline: result.headline, updatedAt };
    }
    // #1084: Board Reports. Built from the NCSC checks the client has already
    // validated; plan progress uses the same applicable actions as Evidence.
    function boardReportsPageOptions(cycle, snapshot, cyber, improvement, boardTools, details) {
        const reports = window.NoFriesBoardReports, planClient = window.NoFriesImprovementActionPlanClient;
        if (!reports || typeof reports.mount !== 'function' || !cyber || typeof cyber.readBoardChecks !== 'function') return null;
        const downloads = reportDownloadOptions(cycle, snapshot);
        const read = async function (path) {
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            const result = await request(cycle, path, undefined, snapshot.generation);
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            if (result.status === 401 || result.status === 403 && result.value?.code === 'dashboard_access_denied') {
                const error = invalid(); error.status = result.status; failure(cycle, error); throw error;
            }
            return result;
        };
        return function (root, presentation) {
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            let alive = true, handle = null;
            const loading = document.createElement('p');
            loading.textContent = 'Loading your board report…';
            const load = async function () {
                if (!alive || !current(cycle)) return;
                if (handle) { handle.destroy(); handle = null; }
                root.replaceChildren(loading);
                try {
                    // #1529: who saved "Add your details", for the Prepared by line. Optional; a failed read leaves it out.
                    const preparer = details ? details.read().then(read => read.details || null, () => null) : Promise.resolve(null);
                    const [checks, results, preparedBy] = await Promise.all([cyber.readBoardChecks(), Promise.allSettled(boardTools.map(async tool => {
                        const readiness = tool.key !== 'ai_governance' && tool.key !== 'it_optimisation';
                        const tools = await toolPort(cycle, snapshot, tool.route, readiness ? tool.key : undefined).read();
                        if (tools.module !== tool.key) throw invalid();
                        return boardToolResult(tool, tools);
                    })), preparer]);
                    if (!alive || !readinessSelectionCurrent(cycle, snapshot)) return;
                    let plan = null, planMissing = false;
                    if (improvement && planClient && typeof planClient.readApplicableActions === 'function' && checks.latest) {
                        try { plan = await cyber.readToolActions(read, checks.context); planMissing = plan === null; }
                        catch (_) { plan = null; /* The summary says plan progress is unavailable. */ }
                    }
                    if (!alive || !readinessSelectionCurrent(cycle, snapshot)) return;
                    root.replaceChildren();
                    handle = reports.mount(root, { latest: checks.latest, previous: checks.previous, submitted: checks.submitted, plan: plan,
                        ...(checks.live === true ? { live: true, trend: checks.trend } : {}),
                        ...(planMissing ? { planMissing: true } : {}),
                        savedChecks: results.flatMap(result => result.value ? [result.value] : []),
                        checksUnavailable: results.some(result => result.status === 'rejected'),
                        now: new Date(), organisationName: cycle.selectedOrganisationName || '',
                        ...(preparedBy ? { preparedBy: preparedBy } : {}),
                        ...(typeof downloads.downloadReport === 'function' ? { ...downloads, downloadSummary(html) {
                            if (!alive || !readinessSelectionCurrent(cycle, snapshot)) return false;
                            return downloadHtml(new Blob([html], { type: 'text/html;charset=utf-8' }), 'no-fries-board-summary.html');
                        } } : {}),
                        ...(improvement ? { openPlan: function () { presentation.navigate('improvement_plan'); } } : {}),
                        openCyber: function () { presentation.navigate('cyber_security'); } });
                    informationRead(cycle);
                } catch (_) {
                    if (alive && current(cycle)) {
                        if (handle) { handle.destroy(); handle = null; }
                        panelFailure(root, 'Board Reports could not load.', load);
                    }
                }
            };
            load();
            return { destroy: function () { alive = false; if (handle) handle.destroy(); } };
        };
    }
    // #1082, #1083: the free AI use check and IT review keep their answers and
    // rows through /api/dashboard/tools/<module>. Every write names the version it
    // replaces, taken only from what this page showed (its base), never from data
    // another editor saved meanwhile; a stale write (409) shows the latest version.
    function toolPort(cycle, snapshot, slug, readinessKey) {
        const PATH = '/api/dashboard/tools/' + slug;
        const live = function () { return current(cycle) && !cycle.authorityPending; };
        const valid = function (value) {
            if (!value || value.schemaVersion !== 1 || !Array.isArray(value.records)) return false;
            const row = value.answers;
            if (!readinessKey) return row === null || !!row && typeof row === 'object';
            return value.module === readinessKey && !value.records.length && (row === null ||
                canonicalDate(row?.updatedAt) && fields(row.payload, ['answers']) &&
                !!row.payload.answers && typeof row.payload.answers === 'object' && !Array.isArray(row.payload.answers));
        };
        // base: the answers row and records as this page last showed or wrote them.
        let base = null;
        const remember = function (tools) { base = { answers: tools.answers, records: new Map(tools.records.map(function (row) { return [row.recordId, row]; })) }; };
        async function send(body) {
            if (!live()) throw invalid();
            const result = await request(cycle, PATH, body, snapshot.generation);
            if (!live()) throw invalid();
            if (result.status === 401 || result.status === 403 && (slug === 'supplier-review' || slug === 'nz-privacy-register' || readinessKey || result.value?.code === 'dashboard_access_denied')) {
                const error = invalid(); error.status = result.status; failure(cycle, error); throw error;
            }
            if (result.status === 200 && valid(result.value)) return { status: 'saved', tools: result.value };
            if (result.status === 409 && result.value && result.value.code === 'tool_records_conflict' && valid(result.value.tools)) {
                return { status: 'conflict', tools: result.value.tools };
            }
            throw invalid();
        }
        return {
            read: async function () { const result = await send(undefined); remember(result.tools); return result.tools; },
            shown: function (recordId) { return base.records.get(recordId) || null; },
            shownRecords: function () { return Array.from(base.records.values()); },
            shownAnswers: function () { return base.answers; },
            answers: async function (payload) {
                const result = await send({ action: 'answers', expectedUpdatedAt: base.answers ? base.answers.updatedAt : null, payload: payload });
                if (result.status === 'saved') base.answers = result.tools.answers;
                return result;
            },
            // match picks the created row from the reply; only rows this page has not shown can be it.
            add: async function (kind, payload, match) {
                const result = await send({ action: 'add', kind: kind, payload: payload });
                if (result.status !== 'saved') return result;
                const made = result.tools.records.filter(function (row) { return row.kind === kind && !base.records.has(row.recordId) && match(row); })
                    .sort(function (x, y) { return Date.parse(y.updatedAt) - Date.parse(x.updatedAt); })[0];
                if (!made) throw invalid();
                base.records.set(made.recordId, made);
                return { status: 'saved', tools: result.tools, record: made };
            },
            update: async function (recordId, payload, archived) {
                const row = base.records.get(recordId);
                if (!row) throw invalid();
                const result = await send({ action: 'update', recordId: recordId, expectedUpdatedAt: row.updatedAt, payload: payload, archived: archived });
                if (result.status !== 'saved') return result;
                const saved = result.tools.records.find(function (item) { return item.recordId === recordId; });
                if (!saved) throw invalid();
                base.records.set(recordId, saved);
                return { status: 'saved', tools: result.tools, record: saved };
            }
        };
    }
    async function readToolCheckStatus(cycle, snapshot, key, onPicker, editable) {
        const live = () => onPicker() && readinessSelectionCurrent(cycle, snapshot);
        if (!live()) throw invalid();
        const tool = window.NoFriesDashboardRegistry.pages.find(item => item.key === key);
        const readiness = window.NoFriesDashboardRegistry.readinessChecks.includes(tool);
        const tools = await toolPort(cycle, snapshot, tool.route, readiness ? key : undefined).read();
        if (!live()) throw invalid();
        if (tools.module !== key) throw invalid();
        const row = tools.answers, headlines = window.NoFriesCheckHeadlines;
        if (!row) {
            if (key === 'it_optimisation' && tools.records.some(record => !record.archived)) return { state: 'draft' };
            return { state: 'empty', editable };
        }
        if (!canonicalDate(row.updatedAt)) throw invalid();
        if (key === 'it_optimisation') {
            const findings = window.NoFriesItReviewContent.findings(itReviewInputs(tools));
            return { state: 'done', date: row.updatedAt, result: headlines?.itReview(findings) };
        }
        const content = { essential_eight_ml1: window.NoFriesEssentialEightMl1Content, nz_privacy: window.NoFriesNzPrivacyContent,
            au_privacy: window.NoFriesAuPrivacyCheckContent, ai_governance: window.NoFriesAiUseCheckContent }[key];
        const questions = content.questions || content.groups.flatMap(group => group.questions);
        const answers = row.payload.answers;
        if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw invalid();
        const answered = key === 'ai_governance' ? content.score(answers).answered :
            questions.filter(q => Object.hasOwn(answers, q.id) && Object.hasOwn(content.choices, answers[q.id])).length;
        if (answered < questions.length) return { state: 'draft', answered, total: questions.length };
        return { state: 'done', date: row.updatedAt, result: headlines?.practices(key, questions, answers) };
    }
    // Same order-free comparison the server applies (it sorts keys and trims text).
    function toolSame(a, b) {
        const norm = function (value) {
            if (Array.isArray(value)) return value.map(norm);
            if (value && typeof value === 'object') {
                const out = {};
                Object.keys(value).sort().forEach(function (key) { if (value[key] !== undefined) out[key] = norm(value[key]); });
                return out;
            }
            return typeof value === 'string' ? value.trim() : value;
        };
        return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
    }
    function toolPayload(row, drop) {
        const out = {};
        Object.keys(row).forEach(function (key) { if (!drop.includes(key) && row[key] !== undefined) out[key] = row[key]; });
        return out;
    }
    // Mounts a tool page; on a stale save it re-reads and shows the latest saved version.
    // Usability review 12 Dec: a panel that fails to load offers its own Retry. Retry reloads only this
    // panel; the selected organisation and the rest of the dashboard stay as they are.
    function panelFailure(root, text, retry) {
        const message = document.createElement('p');
        message.setAttribute('role', 'status');
        message.textContent = text;
        const again = document.createElement('button');
        again.type = 'button'; again.className = 'dashboard-button dashboard-button-secondary'; again.textContent = 'Retry';
        again.addEventListener('click', function () { if (root.contains(again)) retry(); });
        root.replaceChildren(message, again);
    }
    function toolPage(cycle, port, loadingText, failedText, draw) {
        return function (root, presentation) {
            if (!current(cycle) || cycle.authorityPending) throw invalid();
            let alive = true, handles = [];
            const clear = function () { handles.forEach(function (handle) { if (handle && typeof handle.destroy === 'function') handle.destroy(); }); handles = []; };
            const loading = document.createElement('p');
            loading.textContent = loadingText;
            root.replaceChildren(loading);
            const show = function (tools, note) {
                if (!alive || !current(cycle)) return;
                clear(); root.replaceChildren();
                if (note) { const p = document.createElement('p'); p.className = 'dashboard-muted'; p.setAttribute('role', 'status'); p.textContent = note; root.append(p); }
                handles = draw(root, presentation, tools, stale);
            };
            const load = async function () {
                if (!alive || !current(cycle)) return;
                clear(); root.replaceChildren(loading);
                try { const tools = await port.read(); show(tools); informationRead(cycle); }
                catch (_) { if (alive && current(cycle)) { clear(); panelFailure(root, failedText, load); } }
            };
            const stale = function () {
                port.read().then(function (latest) {
                    show(latest, 'Someone else saved this page just now. It shows their latest version; make your change again.');
                }).catch(function () { if (alive && current(cycle)) { clear(); panelFailure(root, failedText, load); } });
            };
            load();
            return { destroy: function () { alive = false; clear(); } };
        };
    }
    function auPrivacyComponent(component, cycle, snapshot, organisationId, initial, aiReady) {
        const features = initial?.auPrivacyWorkflows;
        if (!Array.isArray(features) || initial.presentationMode !== 'editable') return component;
        return { mount(holder, options) {
            const selected = () => holder.isConnected && readinessSelectionCurrent(cycle, snapshot);
            async function confirm(feature) {
                if (!selected()) return false;
                const fresh = requireSuccess(await request(cycle, '/api/dashboard/modules/cyber_security', undefined, snapshot.generation));
                return selected() && fresh.context?.organisationId === organisationId && fresh.presentationMode === 'editable' &&
                    fresh.auPrivacyWorkflows?.includes(feature) === true && cyberContract(fresh) === cycle.cyberContract;
            }
            const access = {};
            if (features.includes('au_privacy_breach_drill')) access.confirmAuBreach = () => confirm('au_privacy_breach_drill');
            if (features.includes('au_privacy_proof_review')) access.confirmAuProof = () => confirm('au_privacy_proof_review');
            if (aiReady && features.includes('au_privacy_decision_review')) access.readDecisionTools = async () => {
                if (!await confirm('au_privacy_decision_review')) throw invalid();
                const tools = await toolPort(cycle, snapshot, 'ai-governance').read();
                if (!await confirm('au_privacy_decision_review') || tools.module !== 'ai_governance') throw invalid();
                return tools.records.filter(row => row.kind === 'ai_tool' && row.archived === false).map(row => {
                    if (typeof row.recordId !== 'string' || typeof row.payload?.name !== 'string' || !canonicalDate(row.updatedAt)) throw invalid();
                    return { id: row.recordId, name: row.payload.name, revision: row.updatedAt };
                });
            };
            return component.mount(holder, { ...options, ...access });
        } };
    }
    function readinessSelectionCurrent(cycle, snapshot) {
        return current(cycle) && !cycle.authorityPending && cycle.session?.generation === snapshot.generation &&
            cycle.session.selectedBindingId === snapshot.selectedBindingId && Date.parse(cycle.session.expiresAt) > Date.now();
    }
    async function readOverviewCheck(cycle, snapshot, item) {
        if (!readinessSelectionCurrent(cycle, snapshot)) throw invalid();
        const readiness = window.NoFriesDashboardRegistry.readinessChecks.includes(item);
        const tools = await toolPort(cycle, snapshot, item.route, readiness ? item.key : undefined).read();
        if (!readinessSelectionCurrent(cycle, snapshot) || tools.module !== item.key) throw invalid();
        const headlines = window.NoFriesCheckHeadlines;
        let result, updatedAt = tools.answers?.updatedAt;
        if (item.key === 'it_optimisation') {
            const inputs = itReviewInputs(tools);
            const records = tools.records.filter(row => IT_KINDS.includes(row.kind) && !row.archived);
            if (!records.length && !Object.values(inputs.support).some(value => value != null && value !== '')) return null;
            updatedAt = [updatedAt, ...records.map(row => row.updatedAt)].filter(Boolean).sort().pop();
            result = headlines.itReview(window.NoFriesItReviewContent.findings(inputs));
        } else {
            const questions = item.key === 'ai_governance' ? window.NoFriesAiUseCheckContent.questions : readinessQuestions(item.key);
            result = headlines.practices(item.key, questions, tools.answers?.payload.answers);
        }
        if (!result && (!tools.answers || !Object.keys(tools.answers.payload.answers || {}).length)) return null;
        if (!result || !canonicalDate(updatedAt)) throw invalid();
        return { ...result, updatedAt };
    }
    function readinessCheck(cycle, snapshot, tool, component, canWrite, checkDrillAccess) {
        return function (root, presentation) {
            const port = toolPort(cycle, snapshot, tool.route, tool.key);
            return toolPage(cycle, port, 'Loading saved answers…', 'Saved answers could not load.',
                function (host, nav, tools, reload) {
                    if (!readinessSelectionCurrent(cycle, snapshot)) throw invalid();
                    const holder = document.createElement('div');
                    host.append(holder);
                    const selected = () => holder.isConnected && readinessSelectionCurrent(cycle, snapshot);
                    const resultSlot = document.createElement('div');
                    const formRoot = document.createElement('div');
                    holder.append(resultSlot, formRoot);
                    const questions = readinessQuestions(tool.key);
                    function showHeadline(payload) {
                        const headlines = window.NoFriesCheckHeadlines;
                        const result = headlines.practices(tool.key, questions, payload?.answers);
                        resultSlot.replaceChildren(...(result ? [headlines.card(document, result)] : []));
                    }
                    showHeadline(tools.answers?.payload);
                    const options = { answers: tools.answers === null ? { answers: {} } : tools.answers.payload, canWrite, pageHeading: nav.pageHeading,
                        requestHelp() { if (selected()) nav.navigate('services'); } };
                    if (checkDrillAccess) options.checkDrillAccess = async () => selected() && await checkDrillAccess() && selected();
                    if (canWrite) options.save = async function (payload) {
                        if (!selected()) throw invalid();
                        const result = await port.answers(payload);
                        if (!selected()) throw invalid();
                        if (result.status === 'conflict') {
                            holder.remove();
                            reload();
                            throw new Error('tool_records_conflict');
                        }
                        showHeadline(result.tools.answers?.payload);
                        return true;
                    };
                    try {
                        const handle = component.mount(formRoot, options);
                        return [{ destroy() { holder.remove(); handle?.destroy?.(); } }];
                    } catch (error) { holder.remove(); throw error; }
                })(root, presentation);
        };
    }
    function supplierReviewPage(cycle, snapshot, organisationId, showAiRegister) {
        const port = toolPort(cycle, snapshot, 'supplier-review');
        return toolPage(cycle, port, 'Loading supplier reviews…', 'The supplier register could not load.',
            function (host, nav, tools, stale) {
                if (tools.module !== 'supplier_review' || tools.answers !== null || !readinessSelectionCurrent(cycle, snapshot)) throw invalid();
                const panel = document.createElement('div');
                host.append(panel);
                const canWrite = tools.canWrite === true;
                // The Health proof pack below follows register saves, so a first supplier can be used without a reload.
                let records = tools.records.slice(), pack = null;
                window.NoFriesSupplierReviewRegister.mount(panel, {
                    records: tools.records, canWrite, showAiRegister, asOf: new Date().toISOString().slice(0, 10),
                    async download() {
                        if (!panel.isConnected || !readinessSelectionCurrent(cycle, snapshot)) throw invalid();
                        // A fresh read rechecks access without changing the edit form's concurrency tokens.
                        const fresh = await toolPort(cycle, snapshot, 'supplier-review').read();
                        if (!panel.isConnected || !readinessSelectionCurrent(cycle, snapshot) || fresh.module !== 'supplier_review') throw invalid();
                        const records = fresh.records.map(row => ({ recordId: row.recordId, archived: row.archived,
                            updatedAt: row.updatedAt, review: window.NoFriesSupplierReviewRecord.normaliseRecord(row.payload) }));
                        const url = URL.createObjectURL(new Blob([JSON.stringify({ schemaVersion: 1, organisationId, records }, null, 2)],
                            { type: 'application/json' }));
                        const link = document.createElement('a'); link.href = url; link.download = 'supplier-reviews.json';
                        panel.append(link); link.click(); link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 60000);
                    },
                    async save(id, payload, archived = false) {
                        if (!canWrite || !panel.isConnected || !readinessSelectionCurrent(cycle, snapshot)) throw invalid();
                        const result = id ? await port.update(id, payload, archived) :
                            await port.add('supplier_review', payload, item => toolSame(item.payload, payload));
                        if (!panel.isConnected || !readinessSelectionCurrent(cycle, snapshot)) throw invalid();
                        if (result.status === 'conflict') { stale(); throw invalid(); }
                        if (result.tools && Array.isArray(result.tools.records)) {
                            records = result.tools.records;
                            if (pack) pack.setRecords(records);
                        }
                        return result.record;
                    }
                });
                const packRoot = document.createElement('div');
                host.append(packRoot);
                pack = canWrite ? healthProofPackSection(cycle, snapshot, packRoot, records) : null;
                return [pack, { destroy() { panel.remove(); } }];
            });
    }
    // #1273: Health proof pack below the supplier register, for editors whose plan includes it.
    function healthProofPackSection(cycle, snapshot, root, records) {
        const panel = window.NoFriesHealthProofPackPanel, supplier = window.NoFriesSupplierReviewRecord;
        if (!panel || typeof panel.mount !== 'function' || !supplier) return null;
        const live = function () { return current(cycle) && !cycle.authorityPending && readinessSelectionCurrent(cycle, snapshot); };
        async function call(path, body) {
            if (!live()) throw invalid();
            const result = await request(cycle, path, body, snapshot.generation);
            if (!live()) throw invalid();
            if (result.status === 401) { const error = invalid(); error.status = 401; failure(cycle, error); throw error; }
            return result;
        }
        const REFUSED = { health_proof_denied: 'A health pack needs this supplier and requirement in scope on your plan. Check your Monthly review answers.',
            health_proof_review_changed: 'Something changed since the preview. Prepare it again.', health_proof_selection_invalid: 'Check the choices and try again.',
            health_supplier_review_changed: 'Something changed since you prepared it. Prepare it again.', health_supplier_selection_invalid: 'Check the choices and try again.' };
        const outcome = function (result) {
            const code = result.value && result.value.code;
            if (result.status === 200 && result.value && result.value.schemaVersion === 1) return { status: 'saved', value: result.value };
            return { status: 'refused', message: Object.prototype.hasOwnProperty.call(REFUSED, code) ? REFUSED[code] : null };
        };
        const health = function (body) { return call('/api/dashboard/health/proof-packs', body).then(outcome); };
        let alive = true, show = null;
        const handles = [];
        const suppliersOf = function (rows) {
            return rows.filter(function (row) { return !row.archived; }).map(function (row) {
                const review = supplier.normaliseRecord(row.payload);
                return { recordId: row.recordId, label: review.vendor + ' · ' + review.product + ' (' + review.instance + ')' };
            });
        };
        (async function () {
            const scope = await call('/api/dashboard/obligations', undefined);
            const own = await call('/api/dashboard/tools/own-requirements', undefined);
            if (!alive || !live() || scope.status !== 200 || own.status !== 200 || !scope.value?.scope?.profile || !Array.isArray(own.value?.requirements)) return;
            show = function (rows) {
                handles.splice(0).forEach(function (handle) { handle.destroy(); });
                const shared = { suppliers: suppliersOf(rows), requirements: own.value.requirements, profile: scope.value.scope.profile,
                    link: function (requirementId) {
                        return call('/api/dashboard/obligations', { action: 'link', id: panel.EDITION.id, version: panel.EDITION.version, requirementId: requirementId }).then(outcome);
                    } };
                const packRoot = document.createElement('div'), requestRoot = document.createElement('div');
                root.replaceChildren(packRoot, requestRoot);
                handles.push(panel.mount(packRoot, Object.assign({}, shared, {
                    prepare: function (selection) { return health(Object.assign({ action: 'prepare' }, selection)); },
                    confirm: function (confirmation) { return health(Object.assign({ action: 'confirm' }, confirmation)); } })));
                // #1279: supplier proof requests share the scope, suppliers and requirement link.
                const ask = window.NoFriesHealthSupplierRequestPanel;
                if (ask && typeof ask.mount === 'function') handles.push(ask.mount(requestRoot, Object.assign({}, shared, {
                    prepare: function (selection) { return health(Object.assign({ action: 'prepareRequest' }, selection)); },
                    confirm: function (confirmation) { return health(Object.assign({ action: 'confirmRequest' }, confirmation)); } })));
            };
            show(records);
        })().catch(function () { if (alive) root.replaceChildren(); });
        return { destroy: function () { alive = false; handles.forEach(function (handle) { handle.destroy(); }); },
            setRecords: function (rows) { records = rows; if (alive && show && live()) show(rows); } };
    }
    // #1056: "Your requirements" reads and writes the 0046 rows through tools/own-requirements.
    function ownRequirementsPage(cycle, snapshot, gateOwnExports, readSources) {
        const PATH = '/api/dashboard/tools/own-requirements';
        const valid = function (value) {
            return !!value && value.schemaVersion === 1 && value.module === 'own_requirements' && Array.isArray(value.requirements) &&
                value.requirements.every(function (row) {
                    return row && typeof row.requirementId === 'string' && UUID.test(row.requirementId) && typeof row.name === 'string' &&
                        typeof row.source === 'string' && typeof row.owner === 'string' && ['not_started', 'in_progress', 'met'].includes(row.status);
                });
        };
        const live = function () { return current(cycle) && !cycle.authorityPending && readinessSelectionCurrent(cycle, snapshot); };
        let shownCount = 0;
        async function send(body, updateCount = true) {
            if (!live()) throw invalid();
            const result = await request(cycle, PATH, body, snapshot.generation);
            if (!live()) throw invalid();
            if (result.status === 401 || result.status === 403) { const error = invalid(); error.status = result.status; failure(cycle, error); throw error; }
            if (result.status === 200 && valid(result.value)) {
                if (updateCount) shownCount = result.value.requirements.length;
                return { status: 'saved', requirements: result.value.requirements, canWrite: result.value.canWrite === true };
            }
            if (updateCount && result.status === 409 && result.value?.code === 'tool_records_conflict' && valid(result.value.tools)) {
                shownCount = result.value.tools.requirements.length;
                return { status: 'conflict', requirements: result.value.tools.requirements };
            }
            throw invalid();
        }
        const port = { read: async function () { return send(undefined); } };
        return toolPage(cycle, port, 'Loading your requirements…', 'Your requirements could not load.', function (host, nav, tools) {
            const panel = document.createElement('div');
            host.append(panel);
            const canWrite = tools.canWrite === true;
            const reviewRoot = document.createElement('div');
            host.append(reviewRoot);
            const review = obligationReviewSection(cycle, snapshot, reviewRoot, tools.requirements, canWrite);
            // Saved requirement changes reach the monthly review so new rows can be linked without a reload.
            const saved = function (result) {
                if (review && result && (result.status === 'saved' || result.status === 'conflict')) review.setRequirements(result.requirements);
                return result;
            };
            // Separate reads keep the register's last displayed count intact for the next import.
            const selected = () => panel.isConnected && live();
            const questionnairePort = canWrite ? {
                isCurrent: selected,
                sources: readSources && (async () => {
                    if (!selected() || !(await send(undefined, false)).canWrite || !selected()) throw invalid();
                    return readSources();
                }),
                gate: content => gateOwnExports ? window.NoFriesDashboard.detailsGate(document,
                    { ...detailsPort(cycle, snapshot), isCurrent: selected }, content, 'questionnaire') : content(),
                async check() {
                    if (!selected()) throw invalid();
                    const fresh = await send(undefined, false);
                    if (!selected() || gateOwnExports && (await detailsPort(cycle, snapshot).read()).status !== 'ready') throw invalid();
                    return fresh;
                }
            } : null;
            return [review, window.NoFriesOwnRequirementsRegister.mount(panel, { requirements: tools.requirements, canWrite, questionnairePort,
                organisationName: typeof cycle.selectedOrganisationName === 'string' ? cycle.selectedOrganisationName : '',
                importRequirements: canWrite ? function (draft) {
                    return send({ action: 'import', source: draft.source, owner: draft.owner, names: draft.names, expectedCount: shownCount }).then(saved);
                } : null,
                update: canWrite ? function (requirementId, expected, next) {
                    return send({ action: 'update', requirementId: requirementId, expected: expected, next: next }).then(saved);
                } : null })];
        });
    }
    // #1401: the monthly obligation review below Your requirements. Hidden when the
    // organisation's plan or switch does not include it, or the route is not served.
    function obligationReviewSection(cycle, snapshot, root, requirements, canWrite) {
        const review = window.NoFriesObligationReview;
        if (!review || typeof review.mount !== 'function') return null;
        const PATH = '/api/dashboard/obligations';
        const live = function () { return current(cycle) && !cycle.authorityPending && readinessSelectionCurrent(cycle, snapshot); };
        const valid = function (value) {
            return !!value && value.schemaVersion === 1 && !!value.scope && typeof value.scope === 'object' && !!value.scope.profile &&
                !!value.queue && Array.isArray(value.queue.items) && typeof value.queue.asOf === 'string' && Array.isArray(value.editions);
        };
        async function call(body) {
            if (!live()) throw invalid();
            const result = await request(cycle, PATH, body, snapshot.generation);
            if (!live()) throw invalid();
            if (result.status === 401) { const error = invalid(); error.status = 401; failure(cycle, error); throw error; }
            return result;
        }
        async function read() {
            const result = await call(undefined);
            if (result.status === 200 && valid(result.value)) return result.value;
            throw invalid();
        }
        const REFUSED = { obligation_scope_unconfirmed: 'On your current answers this guide does not apply yet. Update the answers below, then try again.',
            obligation_review_denied: 'You can see this review but cannot change it.', obligation_edition_missing: 'That guide is no longer published.' };
        async function send(body) {
            const result = await call(body);
            const code = result.value && result.value.code;
            if (result.status === 200 && result.value && result.value.schemaVersion === 1) return { status: 'saved', value: result.value };
            if (result.status === 409 && (code === 'obligation_review_conflict' || code === 'obligation_profile_conflict')) return { status: 'conflict', value: null };
            return { status: 'refused', message: Object.prototype.hasOwnProperty.call(REFUSED, code) ? REFUSED[code] : null };
        }
        let alive = true, handle = null, shown = requirements, turn = 0;
        function show() {
            const mine = ++turn;
            read().then(function (data) {
                if (!alive || !live() || mine !== turn) return;
                if (handle) handle.destroy();
                handle = review.mount(root, { data: data, requirements: shown, canWrite: canWrite, read: read, send: send, newId: secureId });
            }).catch(function () { if (alive && mine === turn) root.replaceChildren(); });
        }
        show();
        return { destroy: function () { alive = false; if (handle) handle.destroy(); },
            setRequirements: function (next) { if (alive && Array.isArray(next)) { shown = next; show(); } } };
    }
    // #1417: the personal information map and privacy request log read and write tools/nz-privacy-register.
    function privacyRegistersPage(cycle, snapshot) {
        const port = toolPort(cycle, snapshot, 'nz-privacy-register');
        return toolPage(cycle, port, 'Loading your privacy registers…', 'The privacy registers could not load.',
            function (host, nav, tools, stale) {
                if (tools.module !== 'nz_privacy_register' || tools.answers !== null || !readinessSelectionCurrent(cycle, snapshot)) throw invalid();
                const panel = document.createElement('div');
                host.append(panel);
                const canWrite = tools.canWrite === true;
                const rows = function (kind) {
                    return tools.records.filter(function (row) { return row.kind === kind; })
                        .map(function (row) { return { id: row.recordId, payload: row.payload, archived: row.archived }; });
                };
                const done = function (result) {
                    if (!panel.isConnected || !readinessSelectionCurrent(cycle, snapshot)) throw invalid();
                    if (result.status === 'conflict') { stale(); throw invalid(); }
                    return { id: result.record.recordId, payload: result.record.payload };
                };
                const live = function () {
                    if (!canWrite || !panel.isConnected || !readinessSelectionCurrent(cycle, snapshot)) throw invalid();
                };
                window.NoFriesNzPrivacyRegisters.mount(panel, { systems: rows('privacy_system'), requests: rows('privacy_request'), canWrite: canWrite,
                    add: canWrite ? async function (kind, payload) {
                        live();
                        return done(await port.add(kind, payload, function (item) { return toolSame(item.payload, payload); }));
                    } : null,
                    update: canWrite ? async function (id, payload, archived) {
                        live();
                        return done(await port.update(id, payload, archived));
                    } : null });
                return [{ destroy: function () { panel.remove(); } }];
            });
    }
    function aiGovernancePageOptions(cycle, snapshot, canWrite) {
        const check = window.NoFriesAiUseCheck, register = window.NoFriesAiToolRegister;
        if (!check || typeof check.mount !== 'function' || !register || typeof register.mount !== 'function') return null;
        return function (root, presentation) {
            const port = toolPort(cycle, snapshot, 'ai-governance');
            return toolPage(cycle, port, 'Loading your AI use check…', 'The AI use check could not load.', function (host, nav, tools, stale) {
                const checkRoot = document.createElement('div'), registerRoot = document.createElement('div');
                host.append(checkRoot, registerRoot);
                const rows = tools.records.filter(function (row) { return row.kind === 'ai_tool'; })
                    .map(function (row) { return Object.assign({}, row.payload, { id: row.recordId, archived: row.archived }); });
                const done = function (result) {
                    if (result.status === 'conflict') { stale(); throw new Error('tool_records_conflict'); }
                    return Object.assign({}, result.record.payload, { id: result.record.recordId });
                };
                return [check.mount(checkRoot, { layout: 'action-first', pageHeading: nav.pageHeading, ...(tools.answers ? { answers: tools.answers.payload } : {}), canWrite: canWrite,
                    save: async function (record) {
                        const result = await port.answers(record);
                        if (result.status === 'conflict') { stale(); return false; }
                        return true;
                    },
                    requestHelp: function () { nav.navigate('services'); return Promise.resolve(); } }),
                register.mount(registerRoot, { records: rows, canWrite: canWrite,
                    add: async function (payload) {
                        const sent = toolPayload(payload, ['id', 'archived']);
                        return done(await port.add('ai_tool', sent, function (row) { return toolSame(row.payload, sent); }));
                    },
                    update: async function (id, payload) {
                        return done(await port.update(id, toolPayload(payload, ['id', 'archived']), false));
                    } })];
            })(root, presentation);
        };
    }
    // The IT review saves one snapshot; this maps it onto records: new rows are
    // added (keeping the page's row id as rowId), changed rows updated, rows the
    // page showed and the user removed archived, and {support, actions} kept as
    // the answers. Rows another editor added meanwhile are left alone.
    const IT_KINDS = ['device_group', 'licence', 'subscription'];
    function itReviewInputs(tools) {
        const inputs = { support: {}, actions: {} };
        IT_KINDS.forEach(function (kind) {
            inputs[kind] = tools.records.filter(function (row) { return row.kind === kind && !row.archived; })
                .map(function (row) { return Object.assign(toolPayload(row.payload, ['rowId']), { id: row.payload.rowId || row.recordId }); });
        });
        if (tools.answers) { inputs.support = tools.answers.payload.support || {}; inputs.actions = tools.answers.payload.actions || {}; }
        return inputs;
    }
    function itOptimisationPageOptions(cycle, snapshot, canWrite) {
        const review = window.NoFriesItReview;
        if (!review || typeof review.mount !== 'function') return null;
        return function (root, presentation) {
            const port = toolPort(cycle, snapshot, 'it-optimisation');
            const rowKey = function (record) { return record.kind + ':' + (record.payload.rowId || record.recordId); };
            return toolPage(cycle, port, 'Loading your IT review…', 'The IT review could not load.', function (host, nav, tools, stale) {
                const holder = document.createElement('div');
                host.append(holder);
                const inputs = itReviewInputs(tools);
                const step = function (result) {
                    if (result.status === 'conflict') { stale(); throw new Error('tool_records_conflict'); }
                };
                return [review.mount(holder, { layout: 'findings-first', pageHeading: nav.pageHeading, inputs: inputs, canWrite: canWrite,
                    save: async function (state) {
                        const shown = new Map(port.shownRecords().filter(function (row) { return IT_KINDS.includes(row.kind) && !row.archived; })
                            .map(function (row) { return [rowKey(row), row]; }));
                        const kept = new Set();
                        for (const kind of IT_KINDS) {
                            for (const row of state[kind] || []) {
                                const key = kind + ':' + String(row.id), payload = Object.assign(toolPayload(row, ['id']), { rowId: String(row.id) });
                                const record = shown.get(key);
                                kept.add(key);
                                if (record) { if (!toolSame(record.payload, payload)) step(await port.update(record.recordId, payload, false)); }
                                else step(await port.add(kind, payload, function (item) { return item.payload.rowId === payload.rowId; }));
                            }
                        }
                        for (const [key, record] of shown) if (!kept.has(key)) step(await port.update(record.recordId, record.payload, true));
                        const answers = { support: state.support || {}, actions: state.actions || {} };
                        const before = port.shownAnswers();
                        if (!before || !toolSame(before.payload, answers)) step(await port.answers(answers));
                    },
                    requestHelp: function () { nav.navigate('services'); return Promise.resolve(); } })];
            })(root, presentation);
        };
    }
    // Overview "Plan this": open the improvement editor at one gap's action.
    // The plan and generate operation IDs derive from the submitted revision
    // digest, so a repeat or concurrent create replays through the existing
    // generate idempotency instead of making a second plan for that revision.
    async function openGapPlan(cycle, snapshot, presentation, source, itemId, stillCurrent) {
        const live = function () { return current(cycle) && !cycle.authorityPending; };
        // The Overview selection can change while this runs. Stop silently,
        // before creating or opening, once the clicked selection is stale.
        const selected = function () { return live() && typeof stillCurrent === 'function' && stillCurrent() === true; };
        if (!selected() || !source || itemId !== null && typeof itemId !== 'string' || typeof source.revisionSha256 !== 'string' ||
            !/^[a-f0-9]{64}$/.test(source.revisionSha256)) return false;
        const planId = 'overview-plan-' + source.revisionSha256;
        async function send(path, body) {
            const result = await request(cycle, path, body, snapshot.generation);
            if (!live()) throw invalid();
            if (result.status === 401) { const error = invalid(); error.status = 401; failure(cycle, error); throw error; }
            return result;
        }
        function view() { return send('/api/dashboard/improvement/view?planId=' + encodeURIComponent(planId)); }
        let target = null, opened = false;
        try {
            let result = await view();
            if (result.status === 404) {
                if (!selected()) return false;
                const created = await send('/api/dashboard/improvement/execute', { planId: planId, type: 'generate',
                    operationId: 'overview-plan-generate-' + source.revisionSha256, expectedRevision: null, actionId: null,
                    payload: { assessmentId: source.assessmentId, assessmentRevision: source.revision,
                        assessmentRevisionSha256: source.revisionSha256 } });
                // 409 can mean another session created it meanwhile: read it again.
                if (created.status !== 200 && created.status !== 409) return false;
                result = await view();
            }
            const value = result.value;
            if (result.status !== 200 || !value || !value.scope || value.scope.planId !== planId || !value.source ||
                value.source.assessmentId !== source.assessmentId || value.source.evaluationOutputSha256 !== source.outputSha256 ||
                !Number.isSafeInteger(value.planRevision) || !Array.isArray(value.actions)) return false;
            if (itemId === null) return selected() && await presentation.openImprovement(source) === true;
            const action = value.actions.find(function (row) { return row && row.itemId === itemId; });
            if (!action || typeof action.actionId !== 'string' || !selected()) return false;
            target = Object.freeze({ bindingId: snapshot.selectedBindingId, planId: planId, actionId: action.actionId,
                planRevision: value.planRevision, openOwnerForm: true });
            cycle.workQueueTarget = target;
            opened = await presentation.openImprovement(source) === true;
        } catch (_) { opened = false; }
        if (!opened && target && cycle.workQueueTarget === target) cycle.workQueueTarget = null;
        return opened;
    }
    function cyberContract(value) {
        // Scoring v2 (#399): the server adds profileMetadata (one entry per extra
        // readable profile) only while NOFRIES_NCSC_PROFILE_V2 is on.
        const keys = ['schemaVersion', 'context', 'generatedAt', 'module', 'summary', 'services',
            'admissionGranted', 'providerAccessGranted', 'metadata', 'presentationMode'];
        const extra = value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'profileMetadata');
        if (extra && (!Array.isArray(value.profileMetadata) || !value.profileMetadata.length || value.profileMetadata.length > 4)) throw invalid();
        if (extra) keys.push('profileMetadata');
        const paid = value && Object.prototype.hasOwnProperty.call(value, 'paidFrameworks');
        if (paid) {
            keys.push('paidFrameworks');
            const registry = window.NoFriesDashboardRegistry, rows = value.paidFrameworks;
            if (!Array.isArray(rows) || rows.length > registry.paidFrameworks.length ||
                rows.some((row, i) => !fields(row, ['moduleId', 'profileId', 'version']) ||
                    !registry.paidFrameworks.some(ref => registry.sameFramework(ref, row)) ||
                    rows.slice(0, i).some(other => registry.sameFramework(other, row)))) throw invalid();
        }
        const drill = value && Object.hasOwn(value, 'nzPrivacyBreachDrill');
        const au = value?.auPrivacyWorkflows;
        if (drill || au !== undefined) {
            const registry = window.NoFriesDashboardRegistry;
            const plan = registry.paidFrameworks.filter(ref => ['nf-nist-csf-2-0-core', 'nf-iso-27001-2022-readiness'].includes(ref.profileId));
            if (!paid || plan.length !== 2 || !plan.every(ref => value.paidFrameworks.some(row => registry.sameFramework(ref, row))) ||
                value.presentationMode !== 'editable') throw invalid();
        }
        if (drill) {
            if (value.nzPrivacyBreachDrill !== true) throw invalid();
            keys.push('nzPrivacyBreachDrill');
        }
        if (au !== undefined) {
            const known = ['au_privacy_breach_drill', 'au_privacy_decision_review', 'au_privacy_proof_review'];
            if (!Array.isArray(au) || !au.length || au.length > known.length ||
                au.some((key, i) => !known.includes(key) || i > 0 && au[i - 1] >= key)) throw invalid();
            keys.push('auPrivacyWorkflows');
        }
        if (!fields(value, keys) ||
            value.schemaVersion !== 1 || value.module?.key !== 'cyber_security' || value.module?.state !== 'ready' ||
            value.admissionGranted !== false || value.providerAccessGranted !== false ||
            !['editable', 'read-only'].includes(value.presentationMode)) throw invalid();
        const contract = [value.metadata, value.presentationMode, value.context, value.module];
        if (drill) contract.push({ nzPrivacyBreachDrill: true });
        if (au) contract.push({ auPrivacyWorkflows: au });
        if (extra) contract.push(value.profileMetadata);
        if (paid) contract.push({ paidFrameworks: value.paidFrameworks });
        return JSON.stringify(contract);
    }
    function leave(cycle, commit) {
        if (!current(cycle) || !confirmClientDiscard(cycle)) return Promise.resolve(false);
        const guardedCommit = function () { if (current(cycle)) commit(); };
        if ((cycle.cyber || cycle.improvement) && controller && typeof controller.requestLeave === 'function') return controller.requestLeave(guardedCommit);
        guardedCommit();
        return Promise.resolve(true);
    }
    const leaveLinks = Array.from(document.querySelectorAll('[data-dashboard-home]'))
        .concat(Array.from(document.querySelectorAll('[data-dashboard-leave]')));
    leaveLinks.forEach(function (link) {
        link.addEventListener('click', function (event) {
            // New-tab/modified clicks keep the current document and its draft.
            if (event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const browsingTarget = link.getAttribute('target');
            if (browsingTarget && browsingTarget !== '_self' || link.getAttribute('download') !== null) return;
            const destination = link.getAttribute('href');
            if (!destination) return;
            if (linkExit) { event.preventDefault(); return; }
            // Signing in with another account must not reopen this account's last organisation.
            const switching = link === accountSwitch;
            const cycle = active;
            if (!current(cycle) || !controller && !clientDraft(cycle)) { if (switching) forgetLastOrganisation(); return; }
            event.preventDefault();
            if (cycle.busy || cycle.authorityPending || unresolved) return;
            const exit = { cycle: cycle, committed: false };
            linkExit = exit;
            Promise.resolve(leave(cycle, function () {
                exit.committed = true;
                if (switching) forgetLastOrganisation();
                dispose(cycle);
                clearContent();
                window.location.assign(destination);
            })).catch(function () {
                // Failed leave decisions retain the current view and its draft.
            }).finally(function () {
                if (linkExit === exit && !exit.committed) linkExit = null;
            });
        });
    });
    function validLabel(value) {
        return typeof value === 'string' && value.trim().length > 0 && value.length <= 200 &&
            !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value);
    }
    const PAID_STATUS_PROFILES = { 'nf-nist-csf-2-0-core': ['2026-09-08.1', 'NIST CSF 2.0'],
        'nf-iso-27001-2022-readiness': ['2026-11-19.1', 'ISO 27001 readiness'] };
    const PAID_STATUS_LABELS = { not_started: 'Not started', in_progress: 'In progress', submitted: 'Submitted' };
    // Status only, for the bindings on this exact directory page and session
    // generation. Any refusal or failure shows no status for the page: the
    // status line is display-only, so a network error, an HTML gateway page or
    // an unreadable body must not take the organisation list down with it.
    // A stale cycle is still caught by the check below.
    async function paidFrameworkStatus(cycle, value, bindings, cursor, refresh, witness) {
        const statuses = new Map(bindings.map(function (binding) { return [binding.bindingId, []]; }));
        let result;
        try {
            result = await pageRead(cycle, '/api/dashboard/organisations/paid-framework-status' + (cursor === null ? '' : '?afterBindingId=' + cursor),
                value.generation, { refresh, witness });
        } catch (_) {
            result = { status: 503 };
        }
        if (!current(cycle) || refresh && !currentRefresh(cycle, refresh)) throw invalid();
        const page = result.status === 200 ? result.value : null;
        const valid = fields(page, ['rows']) && Array.isArray(page.rows) && page.rows.length <= 20 && page.rows.every(function (row) {
            const profile = fields(row, ['bindingId', 'moduleId', 'profileId', 'version', 'status']) && row.moduleId === 'cyber_security' &&
                Object.prototype.hasOwnProperty.call(PAID_STATUS_PROFILES, row.profileId) && PAID_STATUS_PROFILES[row.profileId];
            const list = profile && statuses.get(row.bindingId);
            if (!list || row.version !== profile[0] || !Object.prototype.hasOwnProperty.call(PAID_STATUS_LABELS, row.status) ||
                list.some(function (item) { return item.indexOf(profile[1] + ':') === 0; })) return false;
            list.push(profile[1] + ': ' + PAID_STATUS_LABELS[row.status]);
            return true;
        });
        const rows = bindings.map(function (binding) {
            return Object.freeze({ bindingId: binding.bindingId, organisationLabel: binding.organisationLabel,
                paidStatus: valid ? statuses.get(binding.bindingId).join(' · ') : null });
        });
        return { rows, witness: result.witness };
    }
    async function directory(cycle, value, previous, cursor, refresh, quiet, deferStatus) {
        const pageCount = cursor === null ? 1 : cycle.directoryPageCount + 1;
        const paidStatus = value.paidFrameworkStatusAvailable === true;
        const path = '/api/dashboard/organisations?limit=' + (paidStatus ? 10 : 50) + (cursor === null ? '' : '&afterBindingId=' + cursor);
        const page = requireSuccess(await request(cycle, path, undefined, undefined, undefined, refresh));
        if (!current(cycle) || refresh && !currentRefresh(cycle, refresh)) return;
        if (!fields(page, ['schemaVersion', 'bindings', 'nextAfterBindingId']) || page.schemaVersion !== 1 ||
            !Array.isArray(page.bindings) || page.bindings.length > 50 ||
            page.nextAfterBindingId !== null && (typeof page.nextAfterBindingId !== 'string' || !UUID.test(page.nextAfterBindingId))) throw invalid();
        let last = cursor;
        page.bindings.forEach(function (binding) {
            if (!fields(binding, ['bindingId', 'organisationLabel']) || typeof binding.bindingId !== 'string' || !UUID.test(binding.bindingId) || !validLabel(binding.organisationLabel) ||
                last !== null && binding.bindingId <= last) throw invalid();
            last = binding.bindingId;
        });
        if (page.nextAfterBindingId !== null && (!page.bindings.length || page.nextAfterBindingId !== last || page.nextAfterBindingId === cursor)) throw invalid();
        const bindings = page.bindings.map(function (row) { return Object.freeze({ bindingId: row.bindingId, organisationLabel: row.organisationLabel }); });
        // The directory may activate assignments. Validate this exact page
        // before scheduling its optional status beside the selected page data.
        async function finish(witness = false) {
            const status = paidStatus && bindings.length ? await paidFrameworkStatus(cycle, value, bindings, cursor, refresh, witness) : null;
            if (!current(cycle) || refresh && !currentRefresh(cycle, refresh)) return;
            const rows = previous.concat(status ? status.rows : bindings);
            if (quiet) return { rows: rows, nextAfterBindingId: page.nextAfterBindingId };
            renderDirectory(cycle, value, rows, page.nextAfterBindingId, pageCount);
            return status?.witness;
        }
        return deferStatus && paidStatus && bindings.length ? finish : finish();
    }
    async function refreshDirectory(cycle, value, refresh) {
        // Recheck only pages explicitly loaded with More. Use fresh cursors,
        // stage every page and keep the old list until the final session check.
        const requestedPages = cycle.directoryPageCount;
        let choices = { rows: [], nextAfterBindingId: null };
        for (let pageCount = 1; pageCount <= requestedPages; pageCount += 1) {
            choices = await directory(cycle, value, choices.rows, choices.nextAfterBindingId, refresh, true);
            if (!currentRefresh(cycle, refresh)) return;
            choices.pageCount = pageCount;
            if (choices.nextAfterBindingId === null) break;
        }
        return choices;
    }
    // The one way a directory row is opened: the server's selection command
    // decides access. A route names the view to open; otherwise the last one.
    function openDirectoryBinding(cycle, value, binding, route) {
        if (!current(cycle) || cycle.busy || cycle.authorityPending || unresolved || blockPendingClientNavigation(cycle)) return;
        leave(cycle, function () {
            lastOrganisationRoute = route || currentRoute() || lastOrganisationRoute;
            const next = begin(undefined, 'Opening ' + binding.organisationLabel);
            try {
                const pending = command('selection', { bindingId: binding.bindingId, expectedGeneration: value.generation, operationId: secureId() });
                execute(next, pending).catch(function (error) { failure(next, error); });
            } catch (error) { failure(next, error); }
        });
    }
    function renderDirectory(cycle, value, rows, nextAfterBindingId, pageCount) {
        cycle.directoryPageCount = pageCount;
        cycle.directoryHasMore = nextAfterBindingId !== null;
        // A quiet directory refresh can discover another workspace while the add control is visible.
        const firstAdd = document.getElementById('clientSetupFirstAdd');
        if (firstAdd && (cycle.directoryHasMore || rows.length > 1)) firstAdd.textContent = 'Add organisation';
        const contract = JSON.stringify([value.generation, value.selectedBindingId, rows, nextAfterBindingId]);
        if (cycle.directoryContract === contract) return;
        cycle.directoryRows = rows;
        cycle.directoryContract = contract;
        // Keep incomplete client rows and their focused controls when a fresh
        // directory read changes only the discovered bindings.
        const children = Array.from(elements.choices.children);
        const incomplete = children.filter(function (child) { return child.classList.contains('client-workspace-row'); });
        const existing = new Map(children.filter(function (child) { return child.tagName === 'BUTTON' && child.getAttribute('data-binding-id'); })
            .map(function (child) { return [child.getAttribute('data-binding-id'), child]; }));
        const focused = document.activeElement;
        const choices = rows.map(function (binding) {
            let button = existing.get(binding.bindingId);
            if (!button) {
                button = document.createElement('button');
                button.type = 'button';
                button.setAttribute('data-binding-id', binding.bindingId);
                button.addEventListener('click', function () { openDirectoryBinding(cycle, value, binding); });
            }
            button.textContent = binding.organisationLabel;
            const paidStatus = Object.prototype.hasOwnProperty.call(binding, 'paidStatus')
                ? (binding.paidStatus === null ? 'Assessment status unavailable' : binding.paidStatus) : '';
            if (paidStatus) {
                const detail = document.createElement('span');
                detail.className = 'consultant-organisation-paid-status';
                detail.textContent = paidStatus;
                button.append(detail);
            }
            if (value.accountType === 'consultant') {
                // Discovery retains bindings even when current membership denies
                // access. Selection and resource reads establish current access.
                button.className = 'consultant-organisation-ready';
                button.setAttribute('aria-label', binding.organisationLabel + (paidStatus ? ' · ' + paidStatus : '') + ' · Open organisation');
            }
            button.setAttribute('aria-pressed', String(binding.bindingId === value.selectedBindingId));
            return button;
        });
        choices.push(...incomplete);
        if (!rows.length && !incomplete.length && (value.accountType !== 'consultant' || !value.clientSetupAvailable)) {
            const empty = document.createElement('p'); empty.textContent = 'No organisations available yet.';
            empty.className = 'consultant-organisation-empty';
            choices.push(empty);
        }
        // Remember focus while its node is still attached. Replacing children
        // may move the browser's activeElement to the document body.
        const focusedRow = focused && choices.find(function (row) {
            return row === focused || (incomplete.includes(row) && Array.from(row.querySelectorAll('button')).includes(focused));
        });
        elements.choices.replaceChildren(...choices);
        filterDirectory(cycle);
        if (focusedRow) {
            const target = !focusedRow.hidden && !focused.hidden ? focused
                : (hasDirectorySearch && !directorySearchControls.hidden ? directorySearch : elements.heading);
            target.focus();
        }
        elements.chooser.hidden = !!cycle.authorityPending;
        elements.more.hidden = nextAfterBindingId === null;
        elements.more.onclick = function () {
            if (!current(cycle) || cycle.busy || cycle.authorityPending || unresolved || nextAfterBindingId === null ||
                blockPendingClientNavigation(cycle)) return;
            leave(cycle, function () {
                let ownsFocus = document.activeElement === elements.more;
                if (value.accountType === 'consultant') window.history.replaceState(null, '', '#organisations');
                const next = begin();
                next.directorySearch = cycle.directorySearch || '';
                next.directoryStatus = cycle.directoryStatus || 'all';
                const focusEvents = ['focusin', 'pointerdown', 'keydown', 'blur'];
                function releaseFocus() {
                    focusEvents.forEach(function (name) { window.removeEventListener(name, movedFocus, true); });
                }
                function movedFocus(event) {
                    // Hiding More can naturally leave focus on the body. A
                    // later user action or focus on another control ends this
                    // operation's ownership, even if focus subsequently returns.
                    if (event.type === 'focusin' && [elements.more, document.body, document.documentElement].includes(event.target)) return;
                    ownsFocus = false;
                }
                if (ownsFocus) {
                    focusEvents.forEach(function (name) { window.addEventListener(name, movedFocus, true); });
                    next.cleanup.push(releaseFocus);
                }
                remember(next, value);
                next.directoryPageCount = cycle.directoryPageCount;
                directory(next, value, rows, nextAfterBindingId).then(function () {
                    if (!current(next)) return;
                    if (Date.parse(value.expiresAt) <= Date.now()) { const error = invalid(); error.expired = true; throw error; }
                    releaseFocus();
                    next.busy = false;
                    show(next, 'selection', false);
                    if (!ownsFocus || ![elements.more, document.body, document.documentElement, null].includes(document.activeElement)) return;
                    const ready = Array.from(elements.choices.children).filter(function (node) {
                        return node.tagName === 'BUTTON' && node.getAttribute('data-binding-id');
                    });
                    const visible = ready.filter(function (node) { return !node.hidden; });
                    const target = ready.slice(rows.length).find(function (node) { return !node.hidden; }) || visible[visible.length - 1]
                        || (hasDirectorySearch && !directorySearchControls.hidden ? directorySearch : elements.heading);
                    target.focus();
                }).catch(function (error) { failure(next, error); });
            });
        };
        cycle.cleanup.push(function () { elements.more.onclick = null; });
        if (cycle.openAddedClient) cycle.openAddedClient(value, rows);
    }
    function assets(cycle) {
        function load(tag, metadata, path) {
            return new Promise(function (resolve, reject) {
                const meta = document.getElementById(metadata);
                const integrity = meta && meta.getAttribute('content');
                if (!/^sha256-[A-Za-z0-9+/]{43}=$/.test(integrity || '')) { reject(invalid()); return; }
                // The content-derived URL changes whenever SRI changes; the SRI check still runs.
                path += '?v=' + integrity.slice(7).replace(/\+/g, '-').replace(/\//g, '_').replace(/=$/, '');
                const node = document.createElement(tag);
                let settled = false;
                function finish(error) {
                    if (settled) return;
                    settled = true;
                    window.clearTimeout(timer);
                    node.onload = null;
                    node.onerror = null;
                    if (!current(cycle) || error) reject(error || invalid());
                    else resolve();
                }
                const timer = window.setTimeout(function () { finish(invalid()); }, REQUEST_MS);
                cycle.cleanup.push(function () {
                    finish(invalid());
                    if (node.parentNode) node.parentNode.removeChild(node);
                });
                node.integrity = integrity;
                node.crossOrigin = 'anonymous';
                if (tag === 'script') { node.src = path; node.async = true; }
                else { node.rel = 'stylesheet'; node.href = path; }
                node.onload = function () { finish(); };
                node.onerror = function () { finish(invalid()); };
                document.head.append(node);
            });
        }
        return Promise.all([load('script', 'dashboardApplicationIntegrity', '/api/dashboard/app.js'),
            load('link', 'dashboardStyleIntegrity', '/api/dashboard/dashboard.css')]);
    }
    function start(retrySelectionLoad = false) {
        const cycle = begin(active && active.clientDraft);
        cycle.retrySelectionLoad = retrySelectionLoad;
        const work = unresolved ? execute(cycle, unresolved) : reconcile(cycle, 0, true);
        work.catch(function (error) { failure(cycle, error); });
    }
    elements.retry.addEventListener('click', function () {
        if (!active || active.busy) return;
        // Reload the entry as well as the reads: a new build may now serve different protected assets.
        if (active.reloadOverview && !unresolved) window.location.reload();
        else if (active.quietRefreshFailed) revalidate(active);
        else if (active.authorityPending) revalidate(active);
        else start(active.retrySelectionLoad);
    });
    elements.signOut.addEventListener('click', function () {
        if (!active || active.busy || active.authorityPending || unresolved || blockPendingClientNavigation(active)) return;
        leave(active, function () {
            rememberReturnRoute();
            const cycle = begin();
            const pending = command('logout', {});
            execute(cycle, pending).catch(function (error) { failure(cycle, error); });
        });
    });
    function restore() {
        // Share current fresh reads only while they are pending. Completion,
        // failure or pagehide permits the next return to check authority anew.
        if (active && current(active) && active.reconciling && !unresolved) return;
        const previous = active;
        const cycle = begin(clientDraft(previous));
        cycle.workQueueTarget = previous && previous.workQueueTarget;
        cycle.workQueueFilters = previous && previous.workQueueFilters;
        cycle.workQueueFocus = previous && previous.workQueueFocus;
        if (unresolved) { cycle.busy = false; show(cycle, unresolved.kind === 'logout' ? 'signout' : 'unavailable'); return; }
        reconcile(cycle, 0, true).catch(function (error) { failure(cycle, error); });
    }
    function revalidate(cycle) {
        if (!current(cycle) || cycle.revalidating) return;
        if (cycle.workQueue && controller && typeof controller.refresh === 'function') { controller.refresh(); return; }
        const account = !controller && document.body.dataset.dashboardState === 'selection' && !currentRoute();
        const previousStatus = cycle.quietStatus === undefined ? elements.status.textContent : cycle.quietStatus;
        cycle.quietStatus = previousStatus;
        cycle.quietRefreshFailed = false;
        const refresh = { closed: false, requests: new Set() };
        cycle.refresh = refresh;
        cycle.cleanup.push(function () { closeRefresh(refresh); });
        cycle.revalidating = true;
        // The existing session expiry timer remains armed while read-only checks
        // run. The current, still-valid view and local drafts stay usable; every
        // protected request is independently authorised by the server.
        readSession(cycle, refresh).then(async function (fresh) {
            if (!currentRefresh(cycle, refresh)) return;
            if (!sameSession(fresh, cycle.session)) { restore(); return; }
            if (account) {
                const choices = await refreshDirectory(cycle, fresh, refresh);
                if (!currentRefresh(cycle, refresh)) return;
                const confirmed = await readSession(cycle, refresh);
                if (!currentRefresh(cycle, refresh)) return;
                if (!sameSession(fresh, confirmed)) { restore(); return; }
                remember(cycle, confirmed);
                renderDirectory(cycle, confirmed, choices.rows, choices.nextAfterBindingId, choices.pageCount);
                elements.status.textContent = previousStatus;
                delete elements.status.dataset.accessWarning;
                elements.retry.hidden = true;
                cycle.quietStatus = undefined;
                return;
            }
            // These GETs share only the fresh session/generation, not response
            // data. A failed group cancels every sibling before retry can begin.
            const middle = await Promise.all([
                refreshDirectory(cycle, fresh, refresh),
                request(cycle, '/api/dashboard/bootstrap', undefined, fresh.generation, undefined, refresh).then(requireSuccess),
                cycle.cyber ? request(cycle, '/api/dashboard/modules/cyber_security', undefined,
                    fresh.generation, undefined, refresh).then(requireSuccess) : null
            ]);
            if (!currentRefresh(cycle, refresh)) return;
            const projection = middle[1];
            let model;
            try { model = window.NoFriesDashboard.validate(projection); }
            catch (error) { failure(cycle, error); return; }
            if (displayContract(model) !== cycle.displayContract) { restore(); return; }
            if (cycle.cyber) {
                let contract;
                try { contract = cyberContract(middle[2]); } catch (_) { restore(); return; }
                if (contract !== cycle.cyberContract) { restore(); return; }
            }
            const confirmed = await readSession(cycle, refresh);
            if (!currentRefresh(cycle, refresh)) return;
            if (!sameSession(fresh, confirmed)) { restore(); return; }
            remember(cycle, confirmed);
            renderDirectory(cycle, confirmed, middle[0].rows, middle[0].nextAfterBindingId, middle[0].pageCount);
            informationRead(cycle);
            elements.status.textContent = previousStatus;
            delete elements.status.dataset.accessWarning;
            elements.retry.hidden = true;
            cycle.quietStatus = undefined;
        }).catch(function (error) {
            if (!currentRefresh(cycle, refresh)) return;
            closeRefresh(refresh);
            if (error && (error.expired || [401, 403].includes(error.status))) { failure(cycle, error); return; }
            if (error && error.validation && (!error.status || error.status < 500)) { failure(cycle, error); return; }
            // A transport failure has not extended authority. Keep the old
            // view only until its original expiry timer, with a retry affordance.
            elements.status.textContent = 'Could not refresh access. Retry when the service is available.';
            elements.status.dataset.accessWarning = 'true';
            elements.retry.hidden = false;
            cycle.quietRefreshFailed = true;
        }).finally(function () {
            closeRefresh(refresh);
            if (cycle.refresh === refresh) { cycle.refresh = null; cycle.revalidating = false; }
        });
    }
    window.addEventListener('focus', function () {
        const cycle = active;
        if (cycle?.reloadOverview) return; // Keep explicit Retry available when the user refocuses the window.
        if (cycle && current(cycle) && cycle.session && Date.parse(cycle.session.expiresAt) > Date.now() &&
            !unresolved && (controller || document.body.dataset.dashboardState === 'selection' && !currentRoute()) &&
            !cycle.clientMutationPending) { revalidate(cycle); return; }
        restore();
    });
    window.addEventListener('pageshow', function (event) {
        if (event && event.persisted) { restoreExampleFocus = true; restore(); }
    });
    window.addEventListener('beforeunload', function (event) {
        if (!active || !current(active) || !active.session || Date.parse(active.session.expiresAt) <= Date.now()) return;
        const draft = clientDraft(active);
        if (!draft?.dirty && !draft?.pending) return;
        event.preventDefault();
        event.returnValue = '';
    });
    window.addEventListener('pagehide', function () {
        if (active) { active.clientDraft = clientDraft(active); active.captureClientDraft = null; }
        dispose(active);
        clearContent();
    });
    start();
}());
