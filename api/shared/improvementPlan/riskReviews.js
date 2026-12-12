'use strict';

const { copy, fields, freeze, instant, revision, uuid, id } = require('../appLifecycle/dashboardRuntimeRecords');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { ImprovementPlanServiceError, normaliseImprovementSelector, requireImprovementContext } = require('./improvementPlanService');
const { normaliseOwnerLabel } = require('./improvementPlanDomain');
const { loadHistory } = require('./improvementPlanStore');

const fail = (code = 'improvement_input_invalid', status = 400) => { throw new ImprovementPlanServiceError(code, status); };
const conflict = () => fail('improvement_revision_conflict', 409);
const missing = () => fail('improvement_not_found', 404);
const review = ['operationId', 'riskId', 'owner', 'reviewer', 'likelihood', 'impact', 'treatment', 'reason', 'reviewedOn', 'nextReview'];
function label(value, max) {
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) fail();
    return value.trim();
}
function command(input) {
    try {
        const row = copy(input, 8192);
        if (row.action === 'list') {
            fields(row, ['action', 'after', 'links']);
            if (row.after !== null) uuid(row.after);
            if (typeof row.links !== 'boolean') fail();
        } else if (row.action === 'history') {
            fields(row, ['action', 'riskId', 'before']);
            uuid(row.riskId);
            if (row.before !== null && (!revision(row.before) || row.before > 2147483647)) fail();
        } else {
            if (row.action === 'create') {
                fields(row, ['action', ...review, 'description', 'planId', 'planRevision', 'actionId', 'parentId', 'obligation']);
                normaliseImprovementSelector({ planId: row.planId });
                if (revision(row.planRevision) > 1024 || !/^action:[a-f0-9]{64}$/.test(id(row.actionId))) fail();
                row.description = label(row.description, 240);
                if (row.parentId !== null && uuid(row.parentId) === row.riskId) fail();
                if (row.obligation !== null) {
                    const ref = fields(row.obligation, ['id', 'version', 'requirementId']);
                    uuid(ref.requirementId); id(ref.id); id(ref.version);
                }
            } else if (row.action === 'review') {
                fields(row, ['action', ...review, 'expectedRevision']);
                if (!revision(row.expectedRevision) || row.expectedRevision >= 2147483647) fail();
            } else fail();
            uuid(row.riskId); uuid(row.operationId);
            row.owner = normaliseOwnerLabel(row.owner);
            row.reviewer = normaliseOwnerLabel(row.reviewer);
            for (const name of ['likelihood', 'impact']) if (row[name] !== null) row[name] = label(row[name], 80);
            for (const name of ['treatment', 'reason']) row[name] = label(row[name], 240);
            for (const name of ['reviewedOn', 'nextReview']) {
                if (typeof row[name] !== 'string') fail();
                instant(row[name] + 'T00:00:00.000Z');
            }
            if (row.nextReview < row.reviewedOn) fail();
        }
        return freeze(row);
    } catch { fail(); }
}

const table = 'nofries.dashboard_risk_reviews';
const decision = `r.revision, r.owner_label AS owner, r.reviewer_label AS reviewer, r.likelihood, r.impact,
    r.treatment, r.reason, r.reviewed_on::text AS "reviewedOn", r.next_review::text AS "nextReview",
    r.recorded_at AS "recordedAt"`;
async function page(tx, scope, input) {
    const history = input.action === 'history';
    const links = input.links ? `, CASE WHEN root.requirement_id IS NOT NULL THEN json_build_object(
        'requirementId', root.requirement_id, 'id', root.obligation_id, 'version', root.edition) END AS obligation` : '';
    const { rows } = history ? await tx.query(`SELECT ${decision} FROM ${table} r WHERE tenant_id=$1 AND organisation_id=$2
        AND risk_id=$3 AND ($4::integer IS NULL OR revision<$4) ORDER BY revision DESC LIMIT 21`, [...scope, input.riskId, input.before])
        : await tx.query(`SELECT root.risk_id AS "riskId", root.parent_id AS "parentId", root.description,
        (SELECT p.description FROM ${table} p WHERE p.tenant_id=root.tenant_id AND p.organisation_id=root.organisation_id
            AND p.risk_id=root.parent_id AND p.revision=1) AS parent,
        root.plan_id AS "planId", root.plan_revision AS "planRevision", root.action_id AS "actionId", ${decision}${links}
        FROM ${table} root JOIN LATERAL (SELECT * FROM ${table} h WHERE h.tenant_id=root.tenant_id
            AND h.organisation_id=root.organisation_id AND h.risk_id=root.risk_id ORDER BY revision DESC LIMIT 1) r ON true
        WHERE root.tenant_id=$1 AND root.organisation_id=$2 AND root.revision=1 AND ($3::uuid IS NULL OR root.risk_id>$3)
        ORDER BY root.risk_id LIMIT 21`, [...scope, input.after]);
    return { items: rows.slice(0, 20), next: rows.length > 20 ? rows[19][history ? 'revision' : 'riskId'] : null };
}

// The request database holds the tenant lock and checks current plan access.
// Only a linked create or an explicit linked read also requires obligation access.
async function append(tx, context, scope, row, at) {
    const create = row.action === 'create';
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Pacific/Auckland' }).format(new Date(at));
    if (row.reviewedOn > today) fail();
    const previous = await tx.query(`SELECT revision, reviewed_on::text AS day FROM ${table} WHERE tenant_id=$1
        AND organisation_id=$2 AND risk_id=$3 ORDER BY revision DESC LIMIT 1`, [...scope, row.riskId]);
    const last = previous.rows[0];
    let sha = null;
    if (create) {
        if (last) conflict();
        const snapshot = await dataStorage.loadSnapshotForUpdate(tx, context.scope);
        const plan = await loadHistory(tx, { ...context.scope, planId: row.planId }, snapshot.tenantAggregate);
        if (!plan) missing();
        if (plan.revision !== row.planRevision || plan.result.plan.updatedAt > at) conflict();
        if (!plan.result.plan.actions.some(action => action.actionId === row.actionId)) missing();
        sha = plan.payloadSha256;
        if (row.parentId && !(await tx.query(`SELECT 1 FROM ${table} WHERE tenant_id=$1 AND organisation_id=$2
            AND risk_id=$3 AND revision=1`, [...scope, row.parentId])).rows.length) missing();
        if (row.obligation && !(await tx.query(`SELECT 1 FROM nofries.dashboard_obligation_links
            WHERE tenant_id=$1 AND organisation_id=$2 AND requirement_id=$3 AND obligation_id=$4 AND edition=$5`,
        [...scope, row.obligation.requirementId, row.obligation.id, row.obligation.version])).rows.length) missing();
    } else {
        if (!last) missing();
        if (last.revision !== row.expectedRevision) conflict();
        if (last.day > row.reviewedOn) fail();
    }
    const number = create ? 1 : last.revision + 1;
    const inserted = await tx.query(`INSERT INTO ${table} (tenant_id, organisation_id, revision, operation_id, risk_id,
        owner_label, reviewer_label, likelihood, impact, treatment, reason, reviewed_on, next_review, description,
        parent_id, plan_id, plan_revision, plan_sha256, action_id, requirement_id, obligation_id, edition)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
        ON CONFLICT DO NOTHING RETURNING revision`, [...scope, number, ...review.map(key => row[key]), row.description ?? null,
        row.parentId ?? null, row.planId ?? null, row.planRevision ?? null, sha, row.actionId ?? null,
        row.obligation?.requirementId ?? null, row.obligation?.id ?? null, row.obligation?.version ?? null]);
    if (!inserted.rows.length) fail('improvement_operation_conflict', 409);
    return { riskId: row.riskId, revision: number };
}

async function run(binding, context, input, disclose) {
    requireImprovementContext(context);
    const row = command(input);
    const write = ['create', 'review'].includes(row.action);
    const name = (row.links || row.obligation ? 'risk.link.' : 'risk.') + (write ? 'write' : 'read');
    const pair = binding.createOperation(name, context);
    try {
        const scope = [context.scope.tenantId, context.scope.organisationId];
        const result = await pair.database.withTenantTransaction(scope[0], async tx => {
            const value = write ? await append(tx, context, scope, row, pair.clock()) : await page(tx, scope, row);
            await pair.audit.writeEvent(pair.audit.createEvent(context, {
                action: write ? 'improvement.write' : 'improvement.read', module: 'improvement_plan', result: 'succeeded'
            }));
            return value;
        });
        pair.assertRiskDisclosure();
        disclose(pair.assertRiskDisclosure);
        return result;
    } finally { pair.finish(); }
}
module.exports = { command, run };
