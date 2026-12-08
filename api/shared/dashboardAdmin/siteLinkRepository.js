'use strict';

// #1286: staff link a managed company to its Datto RMM site, or remove the link.
// Runs inside the guarded staff transaction (accountActionsRepository), which holds
// the native operator-session fences and rechecks staff authority before each write
// and COMMIT. The append runs only after SET LOCAL ROLE nofries_provider_binder
// (migration 0054, bound SET-only). Rows are never updated: each change is a revision.
const { isDeepStrictEqual } = require('node:util');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { DashboardAdminError } = require('./service');

const refuse = () => { throw new DashboardAdminError(409, 'dashboard_admin_conflict'); };
const LATEST_SQL = `SELECT revision, status, site_uid FROM nofries.dashboard_provider_site_bindings
    WHERE tenant_id = $1 AND organisation_id = $2 AND system = 'datto_rmm' ORDER BY revision DESC LIMIT 1`;
const INSERT_SQL = `INSERT INTO nofries.dashboard_provider_site_bindings
    (tenant_id, organisation_id, system, revision, status, site_uid, operation_id, staff_subject, reason_code)
    VALUES ($1, $2, 'datto_rmm', $3, $4, $5, $6, $7, $8)`;
const CAPABILITY_SQL = `SELECT pg_has_role(session_user, 'nofries_provider_binder', 'SET')
    AND NOT pg_has_role(session_user, 'nofries_provider_binder', 'USAGE') AS available`;

async function siteLink(tx, command, approved) {
    const { selector, actorSubjectKey, operationId, action, reasonCode, site } = command;
    const scope = { tenantId: selector.tenantId, organisationId: selector.organisationId };
    const snapshot = await dataStorage.loadSnapshotForUpdate(tx, scope);
    if (snapshot.tenantAggregate.tenant.recordStatus !== 'active' || snapshot.tenantAggregate.organisations[0].recordStatus !== 'active' ||
        !snapshot.membershipState.memberships.some(row => row.subjectKey === selector.subjectKey && row.status === 'active') ||
        snapshot.membershipState.revision !== command.expectedMembershipRevision) refuse();
    await tx.query("SELECT set_config('nofries.organisation_id',$1,true),set_config('nofries.subject_key',$2,true)",
        [scope.organisationId, actorSubjectKey]);
    const row = (await tx.query(LATEST_SQL, [scope.tenantId, scope.organisationId])).rows[0];
    const current = row ? { revision: row.revision, status: row.status, siteUid: row.site_uid } : { revision: 0, status: 'unlinked', siteUid: null };
    if (action === 'link' ? current.status === 'linked' && current.siteUid === site.siteUid : current.status !== 'linked') refuse();
    const witness = { membershipRevision: snapshot.membershipState.revision, current, site: action === 'link' ? site : null };
    if (!approved) return witness;
    if (!isDeepStrictEqual(approved, witness)) refuse();
    const capability = await tx.query(CAPABILITY_SQL);
    // Checked before any write in this transaction; the caller audits it as not applied.
    if (capability.rows[0]?.available !== true) throw Object.assign(new DashboardAdminError(503, 'dashboard_admin_unavailable'),
        { notApplied: 'operator_capability_unbound' });
    await tx.query('SET LOCAL ROLE nofries_provider_binder');
    const revision = current.revision + 1, status = action === 'link' ? 'linked' : 'unlinked';
    await tx.query(INSERT_SQL, [scope.tenantId, scope.organisationId, revision, status, action === 'link' ? site.siteUid : null,
        operationId, actorSubjectKey, reasonCode]);
    return { revision, status };
}
module.exports = { siteLink, CAPABILITY_SQL, INSERT_SQL, LATEST_SQL };
