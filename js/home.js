(function () {
    if (typeof document === 'undefined') return;

    function selectDetailTab(dialog, tab, focus) {
        const tabs = Array.from(dialog.querySelectorAll('[data-detail-tab]'));
        const panels = Array.from(dialog.querySelectorAll('[data-detail-panel]'));
        if (!tabs.includes(tab) || tab.disabled || !panels.some(panel => panel.dataset.detailPanel === tab.dataset.detailTab)) return;
        tabs.forEach(function (button, index) {
            const active = button === tab;
            button.id = button.id || dialog.id + '-tab-' + index;
            button.classList.toggle('is-active', active);
            button.setAttribute('aria-selected', String(active));
            button.tabIndex = active ? 0 : -1;
            const panel = panels.find(item => item.dataset.detailPanel === button.dataset.detailTab);
            if (panel) {
                panel.id = panel.id || dialog.id + '-panel-' + index;
                button.setAttribute('aria-controls', panel.id);
                panel.setAttribute('role', 'tabpanel');
                panel.setAttribute('aria-labelledby', button.id);
                panel.tabIndex = 0;
                panel.classList.toggle('is-active', active);
                panel.hidden = !active;
            }
        });
        if (focus) tab.focus();
    }

    document.addEventListener('keydown', function (event) {
        if (!event.target || typeof event.target.closest !== 'function' || event.altKey || event.ctrlKey || event.metaKey) return;
        const tab = event.target.closest('[data-detail-tab]');
        const dialog = tab && tab.closest('dialog');
        if (!dialog || !dialog.open) return;
        const tabs = Array.from(dialog.querySelectorAll('[data-detail-tab]')).filter(button => !button.disabled);
        const index = tabs.indexOf(tab);
        if (index < 0) return;
        let next;
        if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tabs.length - 1;
        else return;
        event.preventDefault();
        selectDetailTab(dialog, tabs[next], true);
    });
    document.addEventListener('click', function (event) {
        if (!event.target || typeof event.target.closest !== 'function') return;
        const opener = event.target.closest('[data-dialog]');
        if (opener) {
            const dialog = document.getElementById(opener.dataset.dialog);
            if (dialog && !dialog.open && typeof dialog.showModal === 'function') {
                // Configure only service-detail tabs; native dialog focus/close stays intact.
                if (typeof dialog.querySelectorAll === 'function') {
                    const tabs = Array.from(dialog.querySelectorAll('[data-detail-tab]'));
                    const selected = tabs.find(tab => !tab.disabled && tab.getAttribute('aria-selected') === 'true') || tabs.find(tab => !tab.disabled);
                    if (selected) selectDetailTab(dialog, selected, false);
                }
                dialog.showModal();
            }
            return;
        }

        const detailTab = event.target.closest('[data-detail-tab]');
        if (detailTab) {
            const dialog = detailTab.closest('dialog');
            if (dialog) selectDetailTab(dialog, detailTab, false);
            return;
        }

        const closer = event.target.closest('[data-close-dialog]');
        if (closer) {
            const dialog = closer.closest('dialog');
            if (dialog) dialog.close();
            return;
        }

        // Discovery input focus belongs to the service client once its async
        // initialisation enables the input; dialog opening alone is too early.
    });

    document.querySelectorAll('dialog.home-dialog').forEach(function (dialog) {
        let startedOnBackdrop = false;
        function outsideDialog(event) {
            if (event.target !== dialog || !dialog.open ||
                typeof dialog.getBoundingClientRect !== 'function') return false;
            const bounds = dialog.getBoundingClientRect();
            if (![event.clientX, event.clientY, bounds.left, bounds.right, bounds.top, bounds.bottom]
                .every(Number.isFinite) || bounds.right < bounds.left || bounds.bottom < bounds.top) return false;
            return event.clientX < bounds.left || event.clientX > bounds.right ||
                event.clientY < bounds.top || event.clientY > bounds.bottom;
        }
        dialog.addEventListener('pointerdown', function (event) {
            startedOnBackdrop = event.button === 0 && event.isPrimary !== false && outsideDialog(event);
        });
        function clearGesture() { startedOnBackdrop = false; }
        dialog.addEventListener('pointercancel', clearGesture);
        dialog.addEventListener('close', clearGesture);
        dialog.addEventListener('click', function (event) {
            // Text selection or dragging out of the dialog is not a backdrop
            // dismissal. Both ends of an intentional pointer click must be outside.
            const dismiss = startedOnBackdrop && event.detail !== 0 && outsideDialog(event);
            clearGesture();
            if (dismiss) dialog.close();
        });
    });
}());

// Keep this display hint separate from the enquiry label used by the funnel.
// Only starting account creation from a matching landing sets it in this tab.
(function () {
    if (typeof document === 'undefined') return;
    const page = document.body?.dataset.page;
    if (page !== 'dashboard-home' && page !== 'ad-landing') return;
    const key = 'nofries-check-reminder';
    const path = window.location.pathname;
    const tags = new URLSearchParams(window.location.search).getAll('utm_campaign');
    const campaign = page === 'dashboard-home' ? (tags.length === 1 ? tags[0].toLowerCase() : '')
        : ['/board', '/board.html'].includes(path) ? 'board'
        : ['/invoice-scams', '/invoice-scams.html'].includes(path) ? 'scam' : '';
    try { window.sessionStorage.removeItem(key); } catch (_) { /* Storage unavailable. */ }
    if (campaign !== 'board' && campaign !== 'scam') return;
    document.querySelectorAll('a[href="/login?intent=create"]').forEach(function (link) {
        link.addEventListener('click', function () {
            try { window.sessionStorage.setItem(key, campaign + ':' + Date.now()); } catch (_) { /* Keep the default copy. */ }
        });
    });
}());

// Carry campaign labels only on public ad pages. Reuse this script:
// no storage, click IDs, requests or changes to sign-in/service parameters.
(function () {
    if (typeof document === 'undefined' || !document.body || document.body.dataset.page !== 'ad-landing') return;
    const params = new URLSearchParams(window.location.search);
    const sector = document.body.dataset.sector;
    let campaign;
    if (sector) {
        // A sector ad selects only its own fixed headline and campaign label.
        if (!['law', 'accountants'].includes(sector) || params.getAll('utm_campaign').length !== 1 ||
            params.get('utm_campaign') !== sector) return;
        const headline = document.getElementById('landing-title');
        headline.textContent = headline.dataset.campaignHeadline;
        campaign = [...params].filter(([name, value]) =>
            ['utm_source', 'utm_medium', 'utm_campaign'].includes(name) && /^[a-z0-9._-]{1,40}$/i.test(value));
    } else {
        campaign = [...params].filter(([name]) => /^utm_[a-z0-9_]+$/i.test(name));
    }
    if (!campaign.length) return;
    document.querySelectorAll('a[href^="/"]').forEach(function (link) {
        const target = new URL(link.getAttribute('href'), window.location.href);
        if (target.origin !== window.location.origin) return;
        for (const name of new Set(campaign.map(([name]) => name))) target.searchParams.delete(name);
        for (const [name, value] of campaign) target.searchParams.append(name, value);
        link.setAttribute('href', target.pathname + target.search + target.hash);
    });
}());

(function () {
    const MESSAGES = {
        insurance: ['Get your cyber insurance answers right in about 15 minutes.',
            'List your key accounts, including email and online banking, and mark which ones have multi-factor authentication turned on. The free check covers New Zealand’s National Cyber Security Centre (NCSC) guidance.'],
        supplier: ['Answer your customer’s security questionnaire with confidence.',
            'Pick one question about who can see customer files. Check the access list for the folder where you keep them. The free check covers New Zealand’s National Cyber Security Centre (NCSC) guidance.'],
        board: ['Give your board a straight answer on cyber security.',
            'For your next board meeting, write down when your team last restored a file from backup. If nobody knows, record that as an open question. The free check covers New Zealand’s National Cyber Security Centre (NCSC) guidance.'],
        scam: ['Would your business stop a fake invoice? Find out in about 15 minutes.',
            'If bank details change, call your supplier on a number you already know to verify the change before paying. Do not use the number on the invoice. The free check covers New Zealand’s National Cyber Security Centre (NCSC) guidance.']
    };

    // Render only fixed copy before the first paint. The query value is used only to
    // pick a campaign and never goes into the document.
    function campaignMessage(search) {
        const campaign = new URLSearchParams(search).get('utm_campaign') || '';
        const key = campaign.toLowerCase().split(/[-_ ]/)[0];
        return Object.hasOwn(MESSAGES, key) ? MESSAGES[key] : null;
    }

    // #1446: the homepage is the same public page for everyone. For a signed-in
    // visitor the Log in button opens their dashboard instead. Display only: the
    // dashboard checks the session again and authorises every request itself.
    function showDashboardLinkWhenSignedIn() {
        if (typeof document.querySelector !== 'function' || typeof fetch !== 'function') return;
        const login = document.querySelector('a.homepage-login');
        if (!login || login.getAttribute('href') === '/dashboard') return;
        fetch('/api/dashboard/session', { credentials: 'same-origin', cache: 'no-store', redirect: 'error',
            headers: { Accept: 'application/json' } }).then(function (response) {
            if (!response || response.status !== 200 || response.redirected) return;
            login.textContent = 'Your dashboard';
            login.setAttribute('href', '/dashboard');
        }).catch(function () { /* Signed out or offline: keep Log in. */ });
    }

    function renderHomeCampaign(html, search) {
        const message = campaignMessage(search);
        if (!message) return html;
        const [headline, lead] = message;
        return html.replace(/(<h1 id="home-title" class="homepage-headline">)[^<]*/, (_, tag) => tag + headline)
            .replace(/<p class="homepage-lead" id="homepageLead">[^<]*/, '<p class="homepage-lead homepage-campaign-lead" id="homepageLead">' + lead);
    }

    if (typeof module === 'object' && module.exports) {
        module.exports = { renderHomeCampaign };
        return;
    }
    // The static site cannot render per request, so retain its browser fallback.
    if (document.body?.dataset.page !== 'dashboard-home') return;
    showDashboardLinkWhenSignedIn();
    const lead = document.getElementById('homepageLead');
    if (lead?.classList.contains('homepage-campaign-lead')) return;
    const message = campaignMessage(window.location.search);
    if (!message) return;
    const headline = document.getElementById('home-title');
    if (headline) headline.textContent = message[0];
    if (lead) {
        lead.textContent = message[1];
        lead.classList.add('homepage-campaign-lead');
    }
}());
