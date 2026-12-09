'use strict';

// Evidence adapter for Health proof packs (#1273). A pack topic's status comes from
// the organisation's own supplier review record (#1263), never from the browser.
// Vendor evidence and reviewed settings count; outside-in observations do not.
// Any current fail or partial result in the mapped category is a gap; otherwise a
// current pass is "reviewed"; unknown, stale or missing evidence stays unknown.
const { createHash } = require('node:crypto');
const { summariseRecord } = require('../supplierReview/record');
const { topics } = require('./proofPack');

const CATEGORY = Object.freeze({ mfa: 'identity', access: 'identity', logging: 'visibility', backup: 'recovery',
    restore: 'recovery', offshore: 'data', breach: 'visibility' });
const LAYERS = Object.freeze(['vendor', 'settings']);
// FOR SHARE holds the record unchanged until the confirming transaction commits.
const RECORD = `SELECT payload, updated_at::text AS stamp, to_char((now() AT TIME ZONE 'UTC')::date,'YYYY-MM-DD') AS today
    FROM nofries.dashboard_tool_records WHERE tenant_id=$1 AND organisation_id=$2 AND record_id=$3
    AND module_key='supplier_review' AND record_kind='supplier_review' AND NOT archived FOR SHARE`;

function statusFor(evidence, topic) {
    const seen = LAYERS.map(layer => evidence[layer].evidence[CATEGORY[topic]]);
    if (seen.some(value => value === 'fail' || value === 'partial')) return 'gap';
    return seen.includes('pass') ? 'reviewed' : 'unknown';
}

async function loadSupplierEvidence(tx, scope, pin, selected) {
    if (Object.keys(CATEGORY).sort().join() !== Object.keys(topics).sort().join()) throw new Error('health_topics_unmapped');
    const row = (await tx.query(RECORD, [scope.tenantId, scope.organisationId, scope.serviceId])).rows[0];
    if (!row) return null;
    const { scores } = summariseRecord(row.payload, row.today);
    const revision = createHash('sha256').update(JSON.stringify({ purpose: 'health-supplier-evidence-v1',
        payload: row.payload, stamp: row.stamp, today: row.today })).digest('hex');
    return { scope: { tenantId: scope.tenantId, organisationId: scope.organisationId, serviceId: scope.serviceId },
        pin: { requirementId: pin.requirementId, id: pin.id, version: pin.version }, revision,
        statuses: Object.fromEntries(selected.map(topic => [topic, statusFor(scores, topic)])) };
}

module.exports = { CATEGORY, loadSupplierEvidence, statusFor };
