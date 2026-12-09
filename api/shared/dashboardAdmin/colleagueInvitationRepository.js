'use strict';

// #1397: staff add a colleague to a company, cancel an invitation not yet used, or
// remove a colleague who has joined (their membership ends first, as the runtime).
// Runs inside the guarded staff transaction (accountActionsRepository), which holds
// the native operator-session fences and rechecks staff authority before each write
// and COMMIT. Reads run as the runtime (no staff columns); the write runs only after
// SET LOCAL ROLE nofries_colleague_inviter (migration 0057, bound SET-only).
const { isDeepStrictEqual } = require('node:util');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { createPostgresDashboardRepository } = require('../appLifecycle/postgresDashboardRepository');
const { revisionsOf } = require('../consultantAssignments/assignmentActivation');
const { DashboardAdminError } = require('./service');
const { colleagueIds, LIMIT } = require('../colleagueInvitations/colleagueIds');

const refuse = () => { throw new DashboardAdminError(409, 'dashboard_admin_conflict'); };
const LIVE_SQL = `SELECT colleague_id, email, role, membership_id, subject_key IS NOT NULL AS joined,
        expires_at > transaction_timestamp() AS current
    FROM nofries.dashboard_colleague_invitations
    WHERE tenant_id = $1 AND organisation_id = $2 AND revoked_at IS NULL ORDER BY created_at, colleague_id`;
const INSERT_SQL = `INSERT INTO nofries.dashboard_colleague_invitations
    (colleague_id, tenant_id, organisation_id, email, role, staff_subject, reason_code, operation_id,
     authority_id, binding_id, membership_id, invitation_id, created_at, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, date_trunc('milliseconds', transaction_timestamp()),
        date_trunc('milliseconds', transaction_timestamp()) + interval '14 days')
    RETURNING expires_at`;
const CANCEL_SQL = `UPDATE nofries.dashboard_colleague_invitations
    SET revoked_at = date_trunc('milliseconds', transaction_timestamp()), revoked_by = $2
    WHERE colleague_id = $1 AND revoked_at IS NULL AND subject_key IS NULL RETURNING colleague_id`;
const REMOVE_SQL = `UPDATE nofries.dashboard_colleague_invitations
    SET revoked_at = date_trunc('milliseconds', transaction_timestamp()), revoked_by = $2
    WHERE colleague_id = $1 AND revoked_at IS NULL AND subject_key IS NOT NULL RETURNING colleague_id`;
const CLOCK_SQL = `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at`;
const CAPABILITY_SQL = `SELECT pg_has_role(session_user, 'nofries_colleague_inviter', 'SET')
    AND NOT pg_has_role(session_user, 'nofries_colleague_inviter', 'USAGE') AS available`;

// End a joined colleague's access: remove their membership through the validated domain
// command, as the runtime, so every later request is denied. Already removed: nothing to do.
async function endAccess(tx, scope, membershipId, actorSubjectKey, clock) {
    const snapshot = await dataStorage.loadSnapshotForUpdate(tx, scope);
    const member = snapshot.membershipState.memberships.find(row => row.membershipId === membershipId);
    if (!member || member.status === 'removed') return;
    const database = (await tx.query(CLOCK_SQL)).rows[0], app = clock();
    if (!database || typeof database.at !== 'string') refuse();
    const at = database.at > app ? database.at : app;
    const command = { ...scope, operationId: `colleague:${membershipId}:remove`, actorSubjectKey, type: 'membership.command',
        expectedRevisions: revisionsOf(snapshot), payload: { action: 'remove', payload: { membershipId } } };
    const data = createPostgresDashboardRepository({
        database: { async withTenantTransaction(tenantId, callback) { if (tenantId !== scope.tenantId) refuse(); return callback(tx); } },
        clock: () => at, authoriseAdministration: candidate => isDeepStrictEqual(candidate, command) });
    await data.executeAuthorityCommand(command);
}

// approved null: return the witness only. Otherwise apply exactly what was approved.
async function colleagueInvitation(tx, command, approved, clock = () => new Date().toISOString()) {
    const { selector, actorSubjectKey, operationId, action, reasonCode, colleague } = command;
    const scope = { tenantId: selector.tenantId, organisationId: selector.organisationId };
    const snapshot = await dataStorage.loadSnapshotForUpdate(tx, scope);
    if (snapshot.tenantAggregate.tenant.recordStatus !== 'active' || snapshot.tenantAggregate.organisations[0].recordStatus !== 'active' ||
        !snapshot.membershipState.memberships.some(row => row.subjectKey === selector.subjectKey && row.status === 'active') ||
        snapshot.membershipState.revision !== command.expectedMembershipRevision) refuse();
    await tx.query("SELECT set_config('nofries.organisation_id',$1,true),set_config('nofries.subject_key',$2,true)",
        [scope.organisationId, actorSubjectKey]);
    const rows = (await tx.query(LIVE_SQL, [scope.tenantId, scope.organisationId])).rows;
    const live = rows.filter(row => row.joined || row.current);
    const match = rows.find(row => row.email === colleague.email) || null;
    if (action === 'add' ? match !== null || live.length >= LIMIT : !match || match.joined !== (action === 'remove')) refuse();
    const witness = { membershipRevision: snapshot.membershipState.revision, live: live.length,
        target: match ? { colleagueId: match.colleague_id, role: match.role } : null };
    if (!approved) return witness;
    if (!isDeepStrictEqual(approved, witness)) refuse();
    // Checked before any write in this transaction; the caller audits it as not applied.
    const capability = await tx.query(CAPABILITY_SQL);
    if (capability.rows[0]?.available !== true) throw Object.assign(new DashboardAdminError(503, 'dashboard_admin_unavailable'),
        { notApplied: 'operator_capability_unbound' });
    if (action === 'remove') await endAccess(tx, scope, match.membership_id, actorSubjectKey, clock);
    await tx.query('SET LOCAL ROLE nofries_colleague_inviter');
    if (action === 'add') {
        const ids = colleagueIds(operationId);
        const inserted = await tx.query(INSERT_SQL, [ids.colleagueId, scope.tenantId, scope.organisationId, colleague.email, colleague.role,
            actorSubjectKey, reasonCode, operationId, ids.authorityId, ids.bindingId, ids.membershipId, ids.invitationId]);
        if (inserted.rowCount !== 1) refuse();
        return { colleagueId: ids.colleagueId, status: 'invited', expiresAt: new Date(inserted.rows[0].expires_at).toISOString() };
    }
    const ended = await tx.query(action === 'remove' ? REMOVE_SQL : CANCEL_SQL, [match.colleague_id, actorSubjectKey]);
    if (ended.rows.length !== 1) refuse();
    return { colleagueId: match.colleague_id, status: action === 'remove' ? 'removed' : 'cancelled' };
}
module.exports = { colleagueInvitation, LIVE_SQL, INSERT_SQL, CANCEL_SQL, REMOVE_SQL, CAPABILITY_SQL };
