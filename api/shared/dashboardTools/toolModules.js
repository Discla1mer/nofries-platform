'use strict';

// Storage and audit use the tool key. Readiness checks use the existing
// assessment permissions on the cyber module of the selected organisation.
const READINESS_MODULES = Object.freeze(['essential_eight_ml1', 'nz_privacy', 'au_privacy']);
const FLAGS = Object.freeze({ ai_governance: 'aiGovernanceEnabled', it_optimisation: 'itOptimisationEnabled' });
// Paid workflows (#1263, #1055, #1417) share the supplier review access rule: the
// organisation's NZ$9.90 plan with both paid profiles, revocable per organisation.
const PAID_WORKFLOW_MODULES = Object.freeze(['supplier_review', 'own_requirements', 'nz_privacy_register']);
const MODULES = Object.freeze([...Object.keys(FLAGS), ...READINESS_MODULES, ...PAID_WORKFLOW_MODULES, 'people']);
const ROUTES = new Map(MODULES.map(key => ['tools/' + key.replaceAll('_', '-'), key]));

function toolEnabled(key, options) {
    return key === 'people' || PAID_WORKFLOW_MODULES.includes(key) || READINESS_MODULES.includes(key) || Object.hasOwn(FLAGS, key) && options[FLAGS[key]] === true;
}
function moduleForRoute(route, options) {
    const key = ROUTES.get(route);
    return key && toolEnabled(key, options) ? key : null;
}

module.exports = { READINESS_MODULES, PAID_WORKFLOW_MODULES, MODULES, toolEnabled, moduleForRoute };
