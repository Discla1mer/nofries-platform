'use strict';

const PUBLIC_ROOT_FILES = Object.freeze([
    'index.html',
    'login.html',
    'report.html',
    'customer-report.css',
    'board-paper.css',
    'customer-review-report.css',
    'scope.html',
    'privacy.html',
    'contact.html',
    'account-help.html',
    'terms.html',
    'roadmap.html',
    'changelog.html',
    'changelog.css',
    'sample-result.html',
    'fictional-iso-example.html',
    'pricing.html',
    'law-firms.html',
    'accountants.html',
    'health.html',
    'insurance.html',
    'supplier-questionnaire.html',
    'health-profiles.html',
    'supplier-review.html',
    'supplier-review.css',
    'board.html',
    'offer.html',
    'about.html',
    'security.html',
    'faq.html',
    'help.html',
    'help.css',
    'health-records-review.html',
    'fictional-nist-example.html',
    'invoice-scams.html',
    'sitemap.xml',
    '404.html',
    'error.html',
    'favicon.svg',
    'favicon.ico',
    'apple-touch-icon.png',
    'style.css',
    'home.css',
    'guides.css',
    'managed-it.html',
    'managed-it.css',
    'robots.txt',
    '.well-known/security.txt'
]);

const PUBLIC_SCRIPT_FILES = Object.freeze([
    'home.js',
    'supplier-review.js',
    'customer-report.js',
    'organisation-setup.js',
    'managed-it.js',
    'operator-loader.js',
    'scope-access.js',
    'contact.js',
    'pricing.js',
    'pricing-estimate.js',
    'enquiry-availability.js',
    'enquiry-home.js',
    'error-page.js',
    'roadmap.js'
]);

const PRIVATE_WORKSPACE_STYLES = Object.freeze({
    '/assets/mssp.css': 'app/mssp.css',
    '/assets/support.css': 'app/support.css',
    '/assets/operator.css': 'app/operator.css',
    '/assets/portal.css': 'app/portal.css'
});

module.exports = {
    PRIVATE_WORKSPACE_STYLES,
    PUBLIC_ROOT_FILES,
    PUBLIC_SCRIPT_FILES
};
