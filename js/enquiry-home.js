(async function () {
    // #151 F4: one anonymous home page visit count, sent only when the server
    // marked the availability response (funnel counts on). No cookies,
    // referrer or identifiers; failures are ignored.
    // #784: with campaign counts on, the visit carries the ad label kept in this
    // tab (source/medium/campaign only; never a click ID).
    function homeVisit(labelled) {
        if (typeof window.fetch !== 'function') return;
        let campaign = null;
        try {
            const tag = labelled && typeof window.enquiryCampaign === 'function' ? window.enquiryCampaign() : '';
            if (/^[a-z0-9._-]{1,40}\/[a-z0-9._-]{0,40}\/[a-z0-9._-]{0,40}$/.test(tag)) campaign = tag;
        } catch (_) { campaign = null; }
        // Owner decision: Global Privacy Control or Do Not Track means no count.
        try {
            const nav = window.navigator;
            if (nav && (nav.globalPrivacyControl === true || nav.doNotTrack === '1') || window.doNotTrack === '1') return;
        } catch (_) { return; }
        try {
            window.fetch('/api/telemetry', { method: 'POST', keepalive: true, credentials: 'omit', mode: 'same-origin',
                cache: 'no-store', redirect: 'error', referrerPolicy: 'strict-origin',
                headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(campaign ? { event: 'visit', campaign: campaign } : { event: 'visit' }) }).catch(function () {});
        } catch (_) { /* best-effort */ }
    }
    if (!document.body || document.body.dataset.page !== 'dashboard-home') return;
    const enquiry = document.getElementById('homepageEnquiry');
    // Enquiry availability says nothing about signup availability. Keep the
    // primary action stable and offer verified contact as a separate route.
    if (!enquiry) return;
    // The contact page itself remains usable when its form is unavailable.
    // Paid Meta arrivals get two fixed destinations, not a form-availability claim.
    const paidEmail = document.getElementById('homepagePaidEmail');
    if (paidEmail && window.location) {
        const params = new URLSearchParams(window.location.search);
        const source = (params.get('utm_source') || '').toLowerCase();
        const medium = (params.get('utm_medium') || '').toLowerCase();
        if (['facebook', 'meta', 'instagram', 'fb', 'ig'].includes(source) &&
            ['paid_social', 'paid-social', 'paidsocial', 'paid'].includes(medium)) {
            enquiry.querySelector('a').setAttribute('href', '/contact.html');
            paidEmail.hidden = false;
        }
    }
    try {
        const status = await window.enquiryAvailability();
        if (status.funnel === true) homeVisit(status.campaign === true);
        if (status.available !== true || status.promote !== true) return;
        const contact = enquiry.querySelector('a');
        if (contact) contact.setAttribute('href', '/contact.html');
    } catch (_) { /* Signup and the email fallback remain usable without this read. */ }
}());
