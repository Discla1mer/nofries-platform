'use strict';
const { resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { tuples, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');
const { createObligationCatalogue } = require('../obligations/catalogue');
const applicability = require('../obligations/applicability');
const { supplierRule } = require('./supplierRequest');

const FEATURE = 'health_proof_pack';
const healthCatalogue = createObligationCatalogue({ editions: [supplierRule], controls: [], mappings: [] }, applicability.fields);
const BIND = `SELECT extract(epoch FROM s.updated_at)::text AS service_revision, set_config('nofries.health_service_id', s.record_id::text, true),
    set_config('nofries.health_document_kind','pack',true), set_config('nofries.health_revoke_document_id','',true)
    FROM nofries.dashboard_tool_records s
    WHERE s.tenant_id=$1 AND s.organisation_id=$2 AND s.record_id=$3
      AND s.module_key='supplier_review' AND s.record_kind='supplier_review' AND NOT s.archived
      AND current_setting('nofries.tenant_id',true)=$1 AND current_setting('nofries.organisation_id',true)=$2
      AND current_setting('nofries.subject_key',true)=$4 FOR SHARE OF s`;

class HealthProofError extends Error {
    constructor(code, statusCode) { super(code); this.code = code; this.statusCode = statusCode; }
}
const denied = () => new HealthProofError('health_proof_denied', 403);
function access(snapshot, context, at, permission) {
    try {
        if (snapshot.flags.enabled[FEATURE] === false) throw denied();
        return resolveAssessmentAccess(snapshot, context, permission, at,
            active => tuples.every(pin => active.some(row => sameTuple(pin, row)))).product.grantId;
    } catch { throw denied(); }
}
function applicableRule(row, catalogue, at) {
    if (!row || row.version === 'latest') throw denied();
    const pin = { id: row.id, version: row.version };
    const rule = catalogue.edition(pin);
    if (!rule || rule.id !== pin.id || rule.version !== pin.version) throw denied();
    const profile = Object.fromEntries(Object.keys(applicability.fields)
        .filter(key => row[key] != null).map(key => [key, row[key]]));
    if (applicability.evaluateObligation(rule, profile, at.slice(0,10)).status !== 'applies') throw denied();
    return rule;
}
module.exports = { FEATURE, healthCatalogue, BIND, HealthProofError, denied, access, applicableRule };
