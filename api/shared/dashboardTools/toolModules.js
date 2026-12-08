'use strict';

// Storage and audit use the tool key. Readiness checks use the existing
// assessment permissions on the cyber module of the selected organisation.
const READINESS_MODULES = Object.freeze(['essential_eight_ml1', 'nz_privacy', 'au_privacy']);
const FLAGS = Object.freeze({ ai_governance: 'aiGovernanceEnabled', it_optimisation: 'itOptimisationEnabled' });
const MODULES = Object.freeze([...Object.keys(FLAGS), ...READINESS_MODULES, 'supplier_review']);
const ROUTES = new Map(MODULES.map(key => ['tools/' + key.replaceAll('_', '-'), key]));

function toolEnabled(key, options) {
    return key === 'supplier_review' || READINESS_MODULES.includes(key) || Object.hasOwn(FLAGS, key) && options[FLAGS[key]] === true;
}
function moduleForRoute(route, options) {
    const key = ROUTES.get(route);
    return key && toolEnabled(key, options) ? key : null;
}

module.exports = { READINESS_MODULES, MODULES, toolEnabled, moduleForRoute };
