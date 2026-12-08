'use strict';

const { tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');

// This selector is an approval for the existing stored profiles, never a database key.
const paidPlan = Object.freeze({ moduleId: 'cyber_security', profileId: 'nf-paid-assessment-plan', version: '1' });
function decisionTargets(tuple) {
    return sameTuple(paidPlan, tuple) ? tuples : tuples.filter(row => sameTuple(row, tuple));
}
module.exports = { paidPlan, decisionTargets };
