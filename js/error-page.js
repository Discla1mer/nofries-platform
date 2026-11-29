// #694: the 404 and error pages are public static pages. For someone who is
// still signed in, hide "Log in" and lead with "Back to your dashboard", so the
// page does not look like they have been signed out. Display only: one read of
// the existing session state, no change to the session, nothing else shown.
(function () {
    'use strict';
    if (!document.body || document.body.dataset.page !== 'public-error' || typeof fetch !== 'function') return;
    fetch('/api/dashboard/session', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
        .then(function (response) { return response && response.ok ? response.json() : null; })
        .then(function (value) {
            if (!value || value.schemaVersion !== 1 || value.authenticated !== true) return;
            document.querySelectorAll('a[href^="/login"]').forEach(function (link) {
                link.hidden = true;
                const before = link.previousSibling;
                if (before && before.nodeType === 3 && before.nodeValue.trim() === '·') before.nodeValue = '';
            });
            const back = document.getElementById('errorBackToDashboard');
            if (back) back.className = 'button';
            const note = document.getElementById('errorSignedIn');
            if (note) note.hidden = false;
        })
        .catch(function () { /* Signed-out pages stay as they are. */ });
}());
