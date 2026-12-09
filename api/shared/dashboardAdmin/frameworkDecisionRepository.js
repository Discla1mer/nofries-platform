'use strict';

const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { currentProductGrant } = require('../appLifecycle/entitlementDomain');
const { table, latestDecisions, sameTuple } = require('../appLifecycle/paidFrameworkDecisions');
const { decisionTargets } = require('./frameworkPlan');
const { equal, hash } = require('../appLifecycle/dashboardRuntimeRecords');
const { DashboardAdminError } = require('./service');
const refuse = (code = 'conflict') => { throw new DashboardAdminError(409, 'dashboard_admin_' + code); };

// The guarded repository holds the native operator-session fences for this entire
// transaction, and rechecks staff authority immediately before INSERT and COMMIT.
async function frameworkDecision(tx, command, approved, clock) {
    const { selector, tuple, actorSubjectKey, operationId, reason, action } = command;
    const targets = decisionTargets(tuple);
    const plan = targets.length > 1;
    if (!targets.length) refuse();
    const scope = { tenantId: selector.tenantId, organisationId: selector.organisationId };
    const snapshot = await dataStorage.loadSnapshotForUpdate(tx, scope);
    const product = currentProductGrant(snapshot.entitlementState.grants, clock());
    // Named refusals tell staff what to change; every other mismatch stays a plain conflict.
    if (!product || !product.modules.includes(tuple.moduleId)) refuse('framework_no_plan');
    if (snapshot.tenantAggregate.tenant.recordStatus !== 'active' ||
        snapshot.tenantAggregate.organisations[0].recordStatus !== 'active' ||
        !snapshot.membershipState.memberships.some(row => row.subjectKey === selector.subjectKey && row.status === 'active') ||
        snapshot.membershipState.revision !== command.expectedMembershipRevision) refuse();
    await tx.query("SELECT set_config('nofries.organisation_id',$1,true),set_config('nofries.subject_key',$2,true)",
        [scope.organisationId, actorSubjectKey]);
    const decisions = await latestDecisions(tx, scope, product.grantId);
    const states = targets.map(target => {
        const previous = decisions.find(row => sameTuple(row, target));
        return { tuple: target, revision: previous?.revision ?? 0,
            granted: previous?.granted ?? product.frameworks.some(row => sameTuple(row, target)),
            frameworkEnabled: snapshot.flags.frameworks.some(row => sameTuple(row, target)) };
    });
    const changes = states.filter(state => action === 'grant' ? !state.granted || !state.frameworkEnabled : state.granted);
    const { revision, granted, frameworkEnabled } = states[0];
    const witness = { productGrantId: product.grantId, agreementRef: product.agreementRef,
        entitlementRevision: snapshot.entitlementState.revision, flagRevision: snapshot.flags.revision,
        ...(plan ? { states } : { revision, frameworkEnabled, granted }) };
    if (!changes.length) refuse(action === 'grant' ? 'framework_already_granted' : 'framework_not_granted');
    if (approved && !equal(approved, witness)) refuse();
    if (!approved) return witness;
    const capability = await tx.query("SELECT pg_has_role(session_user,'nofries_framework_operator','SET') AND NOT pg_has_role(session_user,'nofries_framework_operator','USAGE') AS available");
    // Checked before any write in this transaction; the caller audits it as not applied.
    if (capability.rows[0]?.available !== true) throw Object.assign(new DashboardAdminError(503, 'dashboard_admin_unavailable'),
        { notApplied: 'operator_capability_unbound' });
    const enable = changes.filter(state => action === 'grant' && !state.frameworkEnabled).map(state => state.tuple);
    if (enable.length) {
        const nextRevision = snapshot.flags.revision + 1;
        if (!Number.isSafeInteger(nextRevision)) refuse();
        await dataStorage.updateFlags(tx, { ...snapshot.flags, revision: nextRevision, frameworks: [...snapshot.flags.frameworks, ...enable] });
    }
    await tx.query('SET LOCAL ROLE nofries_framework_operator');
    const receipts = [];
    for (const state of changes) {
        // Keep the approval ID on the first row. Derive a stable UUID for its companion
        // so an uncertain commit can be reconciled from the original staff record.
        const digest = hash({ operationId, tuple: state.tuple });
        const rowId = receipts.length === 0 ? operationId :
            [digest.slice(0, 8), digest.slice(8, 12), '8' + digest.slice(13, 16), 'a' + digest.slice(17, 20), digest.slice(20, 32)].join('-');
        await tx.query(`INSERT INTO ${table}
            (tenant_id,organisation_id,product_grant_id,module_id,profile_id,version,revision,granted,operation_id,operator_subject,reason_sha256)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [scope.tenantId, scope.organisationId, product.grantId,
            state.tuple.moduleId, state.tuple.profileId, state.tuple.version, state.revision + 1, action === 'grant', rowId, actorSubjectKey, hash(reason)]);
        receipts.push({ tuple: state.tuple, operationId: rowId, revision: state.revision + 1 });
    }
    return { ...(plan ? { decisions: receipts } : { revision: revision + 1 }), granted: action === 'grant' };
}
module.exports = { frameworkDecision };
