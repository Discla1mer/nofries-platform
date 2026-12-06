'use strict';
const { buildDashboardDocument } = require('./dashboardDocument');
const SCRIPTS = ['/js/organisation-setup.js', '/js/home.js', '/js/enquiry-availability.js', '/js/enquiry-home.js'];
function buildGatewayDocument(options) {
    if (typeof options?.template !== 'string') throw new Error('gateway_template_invalid');
    const scripts = [...options.template.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi)];
    if (scripts.length !== SCRIPTS.length || scripts.some((match, i) => match[0] !== '<script src="' + SCRIPTS[i] + '" defer></script>')) throw new Error('gateway_scripts_invalid');
    const template = options.template.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const result = buildDashboardDocument({ ...options, template });
    const html = result.html.replace('</head>', scripts.map(x => x[0]).join('\n') + '\n</head>');
    const publicHtml = html
        .replace(/<script id="dashboardRuntime">[\s\S]*?<\/script>/, '')
        .replace(/<meta id="dashboard(?:Application|Style)Integrity"[^>]+>\s*/g, '')
        .replace(/<section id="dashboardStatusPanel"[\s\S]*?(?=<div id="gatewayPublic">)/, '');
    return { ...result, html, publicHtml };
}
module.exports = { buildGatewayDocument };
