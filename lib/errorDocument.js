'use strict';

const { randomBytes } = require('node:crypto');

// Only public metadata belongs here. The browser still has to verify the
// session, read the selected projection and check the session again.
function errorDocument(html, dashboard, status) {
    let metadata = '<meta id="dashboardApplicationIntegrity" content="' + dashboard.appIntegrity + '">' +
        '<meta id="dashboardStyleIntegrity" content="' + dashboard.styleIntegrity + '">';
    if (status === 404 || status === 500) {
        try {
            const reference = 'NF-' + randomBytes(8).toString('hex').toUpperCase();
            console.warn('Website support: ' + JSON.stringify({ reference, status }));
            metadata += '<meta id="errorSupportReference" content="' + reference + '">';
        } catch (_) { /* A static report reference is still available. */ }
    }
    return html.replace('</head>', metadata + '</head>');
}

module.exports = { errorDocument };
