'use strict';
const { resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { equal } = require('../appLifecycle/dashboardRuntimeRecords');
const { tuples, sameTuple, paidSnapshot } = require('../appLifecycle/paidFrameworkDecisions');
const { createObligationCatalogue } = require('../obligations/catalogue');
const applicability = require('../obligations/applicability');
const { supplierRule } = require('./supplierRequest');

const FEATURE = 'health_proof_pack';
const REQUEST_FEATURE = 'health_supplier_request';
const healthCatalogue = createObligationCatalogue({ editions: [supplierRule], controls: [], mappings: [] }, applicability.fields);
const BIND = `SELECT extract(epoch FROM s.updated_at)::text AS service_revision,
    CASE WHEN $5='request' THEN s.payload->>'decision' END AS supplier_decision,
    set_config('nofries.health_service_id', s.record_id::text, true),
    set_config('nofries.health_document_kind',$5,true), set_config('nofries.health_revoke_document_id','',true)
    FROM nofries.dashboard_tool_records s
    WHERE s.tenant_id=$1 AND s.organisation_id=$2 AND s.record_id=$3
      AND s.module_key='supplier_review' AND s.record_kind='supplier_review' AND NOT s.archived
      AND current_setting('nofries.tenant_id',true)=$1 AND current_setting('nofries.organisation_id',true)=$2
      AND current_setting('nofries.subject_key',true)=$4 FOR SHARE OF s`;

class HealthProofError extends Error {
    constructor(code, statusCode) { super(code); this.code = code; this.statusCode = statusCode; }
}
const denied = () => new HealthProofError('health_proof_denied', 403);
function access(snapshot, context, at, permission, feature = FEATURE) {
    try {
        if (snapshot.flags.enabled[feature] === false) throw denied();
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
const sourceLink = `SELECT l.obligation_id AS id,l.edition AS version,p.revision,p.sector,p.activities,
    p.data_kinds AS "dataKinds",p.hosting,p.support,p.au_presence AS "auPresence",p.turnover
    FROM nofries.dashboard_obligation_links l JOIN nofries.dashboard_obligation_profiles p USING (tenant_id,organisation_id)
    WHERE l.tenant_id=$1 AND l.organisation_id=$2 AND l.requirement_id=$3 AND l.obligation_id=$4 AND l.edition=$5 FOR SHARE OF p`;

function uuidFromDigest(hex) {
    return [hex.slice(0,8), hex.slice(8,12), '8'+hex.slice(13,16), 'a'+hex.slice(17,20), hex.slice(20,32)].join('-');
}

// These document kinds share the same authority and lock order. Their product decisions stay independent.
async function lockHealthReview(tx, context, op, kind, confirm, catalogue, now) {
    if (kind !== 'pack' && kind !== 'request') throw denied();
    const feature = kind === 'request' ? REQUEST_FEATURE : FEATURE;
    function editorGrant(snapshot, at) {
        access(snapshot, context, at, 'assessment.read', feature);
        return access(snapshot, context, at, 'assessment.write', feature);
    }
    const load = confirm ? dataStorage.loadSnapshotForUpdate : dataStorage.loadSnapshotForShare;
    const raw = await load(tx, context.scope), at = now();
    const initial = await paidSnapshot(tx, context.scope, raw, at, true);
    const grant = editorGrant(initial, at);
    const pair = [context.scope.tenantId, context.scope.organisationId];
    const service = (await tx.query(BIND, [...pair, op.serviceId, context.identity.subjectKey, kind])).rows[0];
    if (!service) throw denied();
    const link = (await tx.query(sourceLink, [...pair, op.requirementId, op.id, op.version])).rows[0];
    const rule = applicableRule(link, catalogue, at);
    const revisions = { paid: initial.paidDecisionRevisions, flags: raw.flags.revision,
        membership: raw.membershipState.revision, entitlement: raw.entitlementState.revision };
    async function recheck(readBack) {
        const current = await paidSnapshot(tx, context.scope, raw, now(), true);
        const row = await readBack();
        const end = now();
        if (end < at || editorGrant(current, end) !== grant ||
            !equal(initial.paidDecisionRevisions, current.paidDecisionRevisions)) throw denied();
        applicableRule(link, catalogue, end);
        return { row, end };
    }
    return { at, grant, service, link, rule, revisions, recheck };
}
module.exports = { FEATURE, healthCatalogue, BIND, HealthProofError, denied, access, applicableRule, lockHealthReview, uuidFromDigest };
