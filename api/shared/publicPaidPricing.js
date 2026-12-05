'use strict';

const { apiSecurityHeaders } = require('./securityHeaders');

function readPublicPaidPricing(env = process.env) {
    return {
        status: 200,
        headers: apiSecurityHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }),
        body: env.NOFRIES_PAID_FRAMEWORKS_ENABLED === 'true'
            ? { price: 'NZ$9.90 + GST a month for each check, per organisation.' }
            : {}
    };
}

module.exports = { readPublicPaidPricing };
