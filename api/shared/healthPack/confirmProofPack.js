'use strict';

const { randomUUID } = require('node:crypto');
const { copy, fields, uuid, digest, hash, equal } = require('../appLifecycle/dashboardRuntimeRecords');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { paidSnapshot } = require('../appLifecycle/paidFrameworkDecisions');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { BIND, access, applicableRule, denied, HealthProofError, healthCatalogue } = require('./proofPackAccess');
const { createPack, reviewPack, topics, durations } = require('./proofPack');

const keys = Object.keys(topics);
const conflict = () => new HealthProofError('health_proof_review_changed', 409);
const sourceLink = `SELECT l.obligation_id AS id,l.edition AS version,p.revision,p.sector,p.activities,
    p.data_kinds AS "dataKinds",p.hosting,p.support,p.au_presence AS "auPresence",p.turnover
    FROM nofries.dashboard_obligation_links l JOIN nofries.dashboard_obligation_profiles p USING (tenant_id,organisation_id)
    WHERE l.tenant_id=$1 AND l.organisation_id=$2 AND l.requirement_id=$3 AND l.obligation_id=$4 AND l.edition=$5 FOR SHARE OF p`;
const stored = `SELECT approved_at,approved_by,lifetime_days,requirement_id,obligation_id,edition,${keys.join(',')}
    FROM nofries.dashboard_health_documents WHERE tenant_id=$1 AND organisation_id=$2 AND service_id=$3 AND document_id=$4
    AND kind='pack' AND revoked_at IS NULL AND approved_at <= clock_timestamp()
    AND clock_timestamp()-approved_at < lifetime_days * interval '24 hours'`;
const insert = `INSERT INTO nofries.dashboard_health_documents (tenant_id,organisation_id,service_id,document_id,kind,
    requirement_id,obligation_id,edition,lifetime_days,${keys.join(',')})
    VALUES ($1,$2,$3,$4,'pack',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT DO NOTHING`;

function command(input, confirm) {
    try {
        const op = copy(input, 2048);
        fields(op, ['serviceId','requirementId','id','version','days','topics', ...(confirm ? ['confirmed','review'] : [])]);
        uuid(op.serviceId); uuid(op.requirementId);
        if (typeof op.id !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(op.id) ||
            typeof op.version !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,39}$/.test(op.version) || op.version === 'latest' ||
            !durations.includes(op.days) || !Array.isArray(op.topics) || !op.topics.length || op.topics.length > keys.length ||
            !op.topics.every(k => typeof k === 'string' && Object.hasOwn(topics,k)) ||
            new Set(op.topics).size !== op.topics.length) throw new Error();
        op.topics = keys.filter(k => op.topics.includes(k));
        if (confirm) {
            if (op.confirmed !== true) throw new Error();
            fields(op.review, ['nonce','stamp','documentId']);
            uuid(op.review.nonce); digest(op.review.stamp); uuid(op.review.documentId);
        }
        return op;
    } catch { throw new HealthProofError('health_proof_selection_invalid', 400); }
}

// The immutable 0052 document UUID commits to the entire reviewed intent, including
// its source stamp. An exact retry can be verified even after the evidence changes.
function documentId(binding, nonce, stamp, scope, subject, grant, op, rows) {
    const hex = hash({ purpose: 'health-proof-confirm-v1', binding, nonce, stamp, scope, subject, grant,
        requirementId: op.requirementId, id: op.id, version: op.version, days: op.days, rows });
    return [hex.slice(0,8),hex.slice(8,12),'8'+hex.slice(13,16),'a'+hex.slice(17,20),hex.slice(20,32)].join('-');
}
function editorGrant(snapshot, context, at) {
    access(snapshot, context, at, 'assessment.read');
    return access(snapshot, context, at, 'assessment.write');
}
async function selectedEvidence(tx, loadEvidence, scope, op) {
    const pin = { requirementId: op.requirementId, id: op.id, version: op.version };
    const evidence = await loadEvidence(tx, { ...scope }, { ...pin }, [...op.topics]);
    if (!evidence) throw denied();
    fields(evidence, ['scope', 'pin', 'revision', 'statuses']);
    digest(evidence.revision);
    fields(evidence.scope, ['tenantId', 'organisationId', 'serviceId']);
    fields(evidence.pin, ['requirementId', 'id', 'version']);
    if (!equal(scope, evidence.scope) || !equal(pin, evidence.pin)) throw denied();
    fields(evidence.statuses, op.topics);
    return evidence;
}
function confirmedReceipt(row, binding, scope, subject, grant, op, at) {
    if (!row) throw denied();
    const rows = keys.filter(k => row[k] !== null).map(topic => ({ topic, status: row[topic] }));
    if (row.approved_by !== subject || row.requirement_id !== op.requirementId || row.obligation_id !== op.id ||
        row.edition !== op.version || row.lifetime_days !== op.days || rows.length !== op.topics.length ||
        rows.some((r,i) => r.topic !== op.topics[i]) ||
        documentId(binding,op.review.nonce,op.review.stamp,scope,subject,grant,op,rows) !== op.review.documentId) throw conflict();
    const createdAt = row.approved_at.getTime();
    const safe = reviewPack(scope, { version: 1, scope, rows, createdAt, revokedAt: null,
        expiresAt: createdAt + row.lifetime_days * 86400000 }, Date.parse(at));
    if (!safe) throw denied();
    return { documentId: op.review.documentId, ...safe };
}

async function run({ database, audit, clock, loadEvidence, catalogue = healthCatalogue }, inputContext, input, confirm) {
    const context = requireTenantRequestContext(inputContext), op = command(input, confirm);
    const subject = context.identity.subjectKey, scope = { ...context.scope, serviceId: op.serviceId };
    const pair = [scope.tenantId,scope.organisationId], now = () => new Date(clock()).toISOString();
    try {
        return await database.withTenantTransaction(scope.tenantId, async (tx, binding) => {
            digest(binding); // Server's generation/session binding, as for confirmed admin imports.
            const load = confirm ? dataStorage.loadSnapshotForUpdate : dataStorage.loadSnapshotForShare;
            const raw = await load(tx, context.scope), at = now();
            const initial = await paidSnapshot(tx, context.scope, raw, at, true);
            const grant = editorGrant(initial, context, at);
            const service = (await tx.query(BIND, [...pair,scope.serviceId,subject])).rows[0];
            if (!service) throw denied();
            const link = (await tx.query(sourceLink, [...pair,op.requirementId,op.id,op.version])).rows[0];
            const rule = applicableRule(link, catalogue, at);
            const live = async () => (await tx.query(stored, [...pair,scope.serviceId,op.review.documentId])).rows[0];
            const prior = confirm && await live();
            let result;
            if (!prior) {
                const evidence = await selectedEvidence(tx, loadEvidence, scope, op);
                const pack = createPack(scope, evidence, op.topics, op.days, Date.parse(at));
                const nonce = confirm ? op.review.nonce : randomUUID();
                const stamp = hash({ binding, nonce, scope, subject, grant, days: op.days, rows: pack.rows,
                    requirementId: op.requirementId, serviceRevision: service.service_revision, link, rule, revision: evidence.revision,
                    paid: initial.paidDecisionRevisions, flags: raw.flags.revision, membership: raw.membershipState.revision,
                    entitlement: raw.entitlementState.revision });
                const id = documentId(binding,nonce,stamp,scope,subject,grant,op,pack.rows);
                if (confirm) {
                    if (op.review.stamp !== stamp || op.review.documentId !== id) throw conflict();
                    const statuses = Object.fromEntries(pack.rows.map(r => [r.topic,r.status]));
                    const written = await tx.query(insert, [...pair,scope.serviceId,id,op.requirementId,op.id,op.version,
                        op.days,...keys.map(k => statuses[k] ?? null)]);
                    if (written.rowCount !== 1) throw conflict();
                } else {
                    result = { days: op.days, items: reviewPack(scope,pack,Date.parse(at)).items, review: { nonce, stamp, documentId: id } };
                }
            }
            await audit.writeEvent(audit.createEvent(context, { action: confirm && !prior ? 'assessment.write' : 'assessment.read',
                module: 'cyber_security', result: 'succeeded' }));
            const current = await paidSnapshot(tx, context.scope, raw, now(), true);
            const row = confirm && await live(), end = now();
            if (end < at || editorGrant(current, context, end) !== grant ||
                !equal(initial.paidDecisionRevisions,current.paidDecisionRevisions)) throw denied();
            applicableRule(link, catalogue, end);
            if (!confirm) return result;
            return confirmedReceipt(row, binding, scope, subject, grant, op, end);
        });
    } catch (error) {
        if (error instanceof HealthProofError) throw error;
        throw new HealthProofError('health_proof_unavailable', 503);
    }
}
const prepareHealthProofPack = (deps, context, selection) => run(deps, context, selection, false);
const confirmHealthProofPack = (deps, context, confirmation) => run(deps, context, confirmation, true);
module.exports = { prepareHealthProofPack, confirmHealthProofPack };
