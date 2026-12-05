'use strict';

// Current template version per lifecycle email type, shared by the outbox
// writer (enqueue) and the sender (render). Keep both sides on these keys.
const TEMPLATE_VERSIONS = Object.freeze({ welcome: 'welcome-v1', result_summary: 'result-summary-v2',
    nudge_unfinished: 'nudge-unfinished-v2', reassess_reminder: 'reassess-reminder-v2',
    monthly_status: 'monthly-status-v1' });

module.exports = { TEMPLATE_VERSIONS };
