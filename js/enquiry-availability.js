(function () {
    // Campaign tag for enquiries. On landing from an ad link, keep only the
    // utm_source, utm_medium and utm_campaign labels (or "meta" when Meta adds
    // fbclid without UTM tags) in this tab's sessionStorage. No cookie, no
    // click ID and nothing is sent until the visitor submits the contact form.
    window.enquiryCampaign = function () {
        try { return String(window.sessionStorage.getItem('nofries-enquiry-campaign') || ''); } catch (_) { return ''; }
    };
    // Called only after the server confirms an enquiry was sent; a failed send keeps the tag.
    window.clearEnquiryCampaign = function () {
        try { window.sessionStorage.removeItem('nofries-enquiry-campaign'); } catch (_) { /* nothing stored */ }
    };
    try {
        const params = new URLSearchParams(window.location.search);
        const label = function (value) {
            const text = String(value || '').trim().toLowerCase();
            return /^[a-z0-9._-]{1,40}$/.test(text) ? text : '';
        };
        let source = label(params.get('utm_source'));
        if (!source && params.has('fbclid')) source = 'meta';
        const formOnly = typeof document !== 'undefined' && document.currentScript?.dataset.enquiryForm === 'true';
        if (!formOnly && source && !window.enquiryCampaign()) {
            const tag = [source, label(params.get('utm_medium')), label(params.get('utm_campaign'))].join('/');
            window.sessionStorage.setItem('nofries-enquiry-campaign', tag);
        }
    } catch (_) { /* storage blocked: no tag */ }

    // Service named by a dashboard "Ask No Fries about this service" link.
    // Only a known key is accepted and only its fixed label is returned, so
    // nothing from the address bar is ever written into the form.
    const SERVICE_TOPICS = {
        // Retired 90-day offer (5 Dec 2026): old links land on Managed IT.
        managed_security_90: 'Managed IT',
        // General "Managed IT from NZ$39" links (dashboard offer, results, pricing
        // "Talk to us"): name both options so the form matches the price shown.
        managed_it: 'Managed IT (Self managed from NZ$39 or Fully managed NZ$99 + GST per user / month)',
        // Managed IT options on pricing.html (two options from 5 Dec 2026).
        managed_it_self: 'Managed IT Self managed (NZ$39 + GST per user / month)',
        managed_it_full: 'Managed IT Fully managed (NZ$99 + GST per user / month)',
        // Retired three-tier links (bookmarks, old emails) land on the general topic.
        managed_it_essentials: 'Managed IT',
        managed_it_managed: 'Managed IT',
        managed_it_secure: 'Managed IT',
        framework_readiness: 'the NIST, ISO and Health Level 2 assessment bundle',
        fractional_advisory: 'Fractional CIO, CTO and CISO',
        managed_endpoint: 'Patching and monitoring (RMM)',
        endpoint_security: 'MDR / endpoint security',
        tier1_support: 'Remote break-fix and support',
        managed_it_core: 'Managed IT',
        work_file_backup: 'Backups',
        microsoft_365_admin: 'Microsoft 365 administration',
        google_workspace_admin: 'Google Workspace administration',
        supplier_coordination: 'Supplier coordination',
        monthly_proof: 'Monthly service proof',
        customer_onboarding: 'Customer onboarding',
        ai_service_desk: 'AI-assisted service desk'
    };
    window.enquiryServiceKey = function () {
        try {
            const key = String(new URLSearchParams(window.location.search).get('service') || '');
            return Object.prototype.hasOwnProperty.call(SERVICE_TOPICS, key) ? key : '';
        } catch (_) { return ''; }
    };

    window.enquiryTopic = function () {
        return SERVICE_TOPICS[window.enquiryServiceKey()] || '';
    };

    // Read configuration only. Never submit an enquiry or consume a quota permit.
    window.enquiryAvailability = async function () {
        const controller = new AbortController();
        let timer;
        try {
            const deadline = new Promise(function (_, reject) {
                timer = setTimeout(function () { controller.abort(); reject(new Error('unavailable')); }, 5000);
            });
            const read = (async function () {
                const response = await fetch('/api/enquiry', {
                    credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
                    headers: { Accept: 'application/json' }
                });
                if (!response.ok) throw new Error('unavailable');
                const body = await response.json();
                // #151 F4: the server marks API responses only while funnel counts are on.
                const funnel = Boolean(response.headers && typeof response.headers.get === 'function' &&
                    response.headers.get('x-nofries-funnel') === 'on');
                // #784: a second marker says beacons may carry this tab's campaign label.
                const campaign = funnel && response.headers.get('x-nofries-funnel-campaign') === 'on';
                return { available: body.available === true, promote: body.available === true && body.promote === true,
                    ...(funnel ? { funnel: true } : {}), ...(campaign ? { campaign: true } : {}) };
            }());
            return await Promise.race([read, deadline]);
        } catch (_) {
            return { available: false, promote: false };
        } finally {
            clearTimeout(timer);
            controller.abort();
        }
    };
}());
