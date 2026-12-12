'use strict';

const { randomUUID } = require('node:crypto');
const { fields, freeze, hash, uuid } = require('./appLifecycle/dashboardRuntimeRecords');
const { resolveEvidenceAccess } = require('./appLifecycle/dashboardResourceAuthority');
const { resolvePortalPermission } = require('./appLifecycle/portalPermissions');
const { EvidenceMetadataError } = require('./evidenceMetadataService');
const { createNcscQuestionnaireMetadata } = require('./ncscQuestionnaireMetadata');

const table = 'nofries.dashboard_policy_versions';
const catalogue = createNcscQuestionnaireMetadata();
const invalid = () => { throw new EvidenceMetadataError('evidence_input_invalid', 400); };
const conflict = () => { throw new EvidenceMetadataError('evidence_import_conflict', 409); };
const valid = new WeakSet();

function command(input) {
    const { action, id, version, revision } = input;
    const keys = ['action'];
    if (action !== 'list') {
        keys.push('id');
        uuid(id);
    }
    if (['save','publish'].includes(action)) {
        keys.push('version','revision');
        if (!Number.isSafeInteger(version) || version < 1 || version > 1000000 ||
            !Number.isSafeInteger(revision) || revision < 0 || revision > 2147483647) invalid();
    }
    if (action === 'save') {
        const { title, body, owner, approver, due, controls } = input;
        keys.push('title','body','owner','approver','due','controls');
        const check = (text, limit, multiline) => {
            if (typeof text !== 'string' || !text.trim() || text.length > limit || !text.isWellFormed() ||
                /[\x00-\x1f\x7f-\x9f]/.test(multiline ? text.replace(/[\n\r\t]/g, '') : text)) invalid();
        };
        check(title, 120); check(owner, 100); check(approver, 100); check(body, 20000, true);
        if (typeof due !== 'string' || !/^(?!0000)\d{4}-\d\d-\d\d$/.test(due) ||
            !Number.isFinite(Date.parse(due)) || new Date(due).toISOString().slice(0,10) !== due ||
            !Array.isArray(controls) || controls.length > catalogue.controls.length || new Set(controls).size !== controls.length ||
            controls.some(key => !catalogue.controls.some(c => c.id === key))) invalid();
    } else if (action === 'publish') {
        keys.push('confirmed','review');
        if (!revision || input.confirmed !== true || typeof input.review !== 'string' || !/^[a-f0-9]{64}$/.test(input.review)) invalid();
    } else if (!['list','draft','published'].includes(action)) invalid();
    fields(input, keys);
    const result = freeze({ ...input });
    valid.add(result);
    return result;
}

// Called at transaction entry, final checks and disclosure. Role labels in the document confer no authority.
function reviewScope(authority, context, target, gate, at) {
    const { account, action } = target;
    const { tenantId, organisationId } = context.scope;
    if (gate.kind !== 'customer' || account.accountType !== 'company' || account.bindingId !== gate.selectedBindingId ||
        account.scope.tenantId !== tenantId || account.scope.organisationId !== organisationId) throw new Error();
    const subjectKey = context.identity.subjectKey;
    const permission = action === 'published' ? 'evidence.read' : 'evidence.link';
    const grant = resolvePortalPermission(authority.membershipState, authority.tenantAggregate,
        { tenantId, organisationId, subjectKey, permission, module: 'evidence' }, null, at);
    if (action === 'publish' && grant.role !== 'admin') throw new Error();
    const { product } = resolveEvidenceAccess(authority, context, at, permission);
    const digest = hash({ tenantId, organisationId, subjectKey, role: grant.role, membership: grant.membershipId,
        revision: grant.membershipRevision, generation: gate.generationToken, session: gate.sessionSha256,
        product: product.grantId, entitlement: authority.entitlementState.revision, flags: authority.flags.revision });
    return grant.role + '.' + digest;
}

const projection = `policy_id AS id, version, revision, title, body, owner_role AS owner, approver_role AS approver,
    review_due::text AS due, control_ids AS controls, profile_version AS profile, approved_at AS "approvedAt"`;
const where = 'tenant_id=$1 AND organisation_id=$2 AND policy_id=$3';
async function execute(pair, context, input) {
    if (!valid.has(input)) invalid();
    const { tenantId, organisationId } = context.scope;
    const { action, id, version, revision } = input;
    const write = action === 'save' || action === 'publish';
    const mode = action === 'published' ? 'read' : action === 'publish' ? 'approve' : 'edit';
    return pair.database.withTenantTransaction(tenantId, async (db, digest) => {
        const key = [tenantId, organisationId, id];
        await db.query(`SELECT set_config('nofries.policy_mode',$1,true),set_config('nofries.policy_id',$2,true),
            set_config('nofries.policy_version',$3,true),set_config('nofries.policy_revision',$4,true)`,
        [mode, id || '', String(version || ''), String(revision || '')]);
        let result;
        if (action === 'list') {
            const rows = (await db.query(`SELECT DISTINCT ON (policy_id) policy_id AS id, version, title, review_due::text AS due,
                published FROM ${table} WHERE tenant_id=$1 AND organisation_id=$2 ORDER BY policy_id, version DESC LIMIT 101`,
            [tenantId,organisationId])).rows;
            result = { policies: rows.slice(0,100), full: rows.length >= 100, controls: catalogue.controls.map(({ id, title }) => ({ id, title })) };
        } else if (action === 'save') {
            const values = [...key, version, input.title, input.body, input.owner, input.approver, input.due,
                catalogue.profileRef.profileVersion, input.controls];
            if (!revision && version === 1 && (await db.query(`SELECT 1 FROM ${table} WHERE tenant_id=$1 AND organisation_id=$2
                AND version=1 OFFSET 99 LIMIT 1`, [tenantId, organisationId])).rowCount) conflict();
            const saved = revision ? await db.query(`UPDATE ${table} SET title=$5,body=$6,owner_role=$7,approver_role=$8,
                review_due=$9,profile_version=$10,control_ids=$11 WHERE ${where} AND version=$4 AND revision=$12 AND NOT published`,
            [...values, revision]) : await db.query(`INSERT INTO ${table} (tenant_id,organisation_id,policy_id,version,title,body,
                owner_role,approver_role,review_due,profile_version,control_ids) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
                WHERE $4::integer=1 OR EXISTS (SELECT FROM ${table} WHERE ${where} AND version=$4::integer-1 AND published)
                ON CONFLICT DO NOTHING`, values);
            if (saved.rowCount !== 1) conflict();
            result = { saved: true };
        } else {
            const row = (await db.query(`SELECT ${projection} FROM ${table} WHERE ${where} AND
                ${mode === 'read' ? 'published' : 'NOT published'} ORDER BY version DESC LIMIT 1`, key)).rows[0];
            if (!row) conflict();
            if (row.approvedAt) row.approvedAt = row.approvedAt.toISOString();
            const review = hash({ digest, row });
            if (action === 'publish') {
                if (row.version !== version || row.revision !== revision || review !== input.review) conflict();
                if ((await db.query(`UPDATE ${table} SET published=true WHERE ${where} AND version=$4 AND revision=$5
                    AND NOT published`, [...key,version,revision])).rowCount !== 1) conflict();
                result = { published: true };
            } else result = { policy: row, ...(action === 'draft' && digest.startsWith('admin.') ? { review } : {}) };
        }
        await pair.audit.writeEvent(pair.audit.createEvent(context, {
            action: write ? 'evidence.link' : 'evidence.read', module: 'evidence', result: 'succeeded'
        }));
        return result;
    });
}
module.exports = { command, execute, reviewScope, auditEventId: () => randomUUID() };
