'use strict';

// Staff assign and unassign a No Fries consultant for a company (#765 B).
// Runs inside the guarded staff transaction (accountActionsRepository), which
// holds the native operator-session fences and rechecks staff authority before
// each write and COMMIT. Writes to the assignment row run only after
// SET LOCAL ROLE nofries_consultant_assigner (migration 0038, bound SET-only);
// ending an activated consultant's access runs as the runtime, through the
// same validated domain commands a customer admin's removal uses (#841).
const { isDeepStrictEqual } = require('node:util');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { createPostgresDashboardRepository } = require('../appLifecycle/postgresDashboardRepository');
const assignmentActivation = require('../consultantAssignments/assignmentActivation');
const { DashboardAdminError } = require('./service');

const refuse = () => { throw new DashboardAdminError(409, 'dashboard_admin_conflict'); };
const COLUMNS = assignmentActivation.ROW_FIELDS.join(', ');
const LIVE_SQL = `SELECT ${COLUMNS} FROM nofries.dashboard_consultant_assignments
    WHERE tenant_id = $1 AND organisation_id = $2 AND revoked_at IS NULL FOR UPDATE`;
const INSERT_SQL = `INSERT INTO nofries.dashboard_consultant_assignments
    (assignment_id, tenant_id, organisation_id, consultant_account_id, account_type, subject_key, consultant_display_name,
     staff_subject, reason_code, operation_id, authority_id, binding_id, membership_id, invitation_id, grant_id, created_at)
    VALUES ($1, $2, $3, $4, 'consultant', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, date_trunc('milliseconds', transaction_timestamp()))`;
const REVOKE_SQL = `UPDATE nofries.dashboard_consultant_assignments
    SET revoked_at = date_trunc('milliseconds', transaction_timestamp()), revoked_by = $2
    WHERE assignment_id = $1 AND revoked_at IS NULL RETURNING assignment_id`;
const CLOCK_SQL = `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at`;
const CAPABILITY_SQL = `SELECT pg_has_role(session_user, 'nofries_consultant_assigner', 'SET')
    AND NOT pg_has_role(session_user, 'nofries_consultant_assigner', 'USAGE') AS available`;

// The IDs the consultant's own session will use when it activates the row.
function assignmentIds(operationId) {
    const assignmentId = assignmentActivation.derivedId(operationId, 'assignment');
    return Object.freeze({ assignmentId, authorityId: assignmentActivation.derivedId(assignmentId, 'authority'),
        bindingId: assignmentActivation.derivedId(assignmentId, 'binding'), membershipId: assignmentActivation.derivedId(assignmentId, 'membership'),
        invitationId: assignmentActivation.derivedId(assignmentId, 'invitation'), grantId: assignmentActivation.derivedId(assignmentId, 'grant') });
}

async function endAccess(tx, scope, assignment, actorSubjectKey, clock) {
    const snapshot = await dataStorage.loadSnapshotForUpdate(tx, scope);
    const database = (await tx.query(CLOCK_SQL)).rows[0], app = clock();
    if (!database || typeof database.at !== 'string') refuse();
    const at = database.at > app ? database.at : app;
    let commands;
    try { commands = assignmentActivation.assignmentRevokeCommands(assignment, snapshot, assignmentActivation.revisionsOf(snapshot), at, actorSubjectKey); }
    catch (_) { refuse(); }
    const data = createPostgresDashboardRepository({
        database: { async withTenantTransaction(tenantId, callback) { if (tenantId !== scope.tenantId) refuse(); return callback(tx); } },
        clock: () => at, authoriseAdministration: command => commands.some(allowed => isDeepStrictEqual(command, allowed)) });
    for (const command of commands) await data.executeAuthorityCommand(command);
}

// approved null: return the witness only. Otherwise apply exactly what was approved.
async function consultantAssignment(tx, command, approved, clock) {
    const { selector, action, consultant, reasonCode, operationId, actorSubjectKey } = command;
    const scope = { tenantId: selector.tenantId, organisationId: selector.organisationId };
    const snapshot = await dataStorage.loadSnapshotForUpdate(tx, scope);
    if (snapshot.tenantAggregate.tenant.recordStatus !== 'active' || snapshot.tenantAggregate.organisations[0].recordStatus !== 'active' ||
        !snapshot.membershipState.memberships.some(row => row.subjectKey === selector.subjectKey && row.status === 'active') ||
        snapshot.membershipState.revision !== command.expectedMembershipRevision) refuse();
    await tx.query("SELECT set_config('nofries.organisation_id', $1, true), set_config('nofries.subject_key', $2, true)",
        [scope.organisationId, actorSubjectKey]);
    const rows = (await tx.query(LIVE_SQL, [scope.tenantId, scope.organisationId])).rows;
    if (rows.length > 1) refuse();
    let live = null;
    if (rows.length === 1) { try { live = assignmentActivation.assignmentRecord(rows[0]); } catch (_) { refuse(); } }
    const witness = { membershipRevision: snapshot.membershipState.revision,
        live: live ? { assignmentId: live.assignmentId, consultantAccountId: live.accountId, activated: live.activation !== null } : null };
    if (action === 'assign') {
        // One consultant per organisation; the consultant is never already a member here.
        if (live || consultant.subjectKey === actorSubjectKey ||
            snapshot.membershipState.memberships.some(row => row.subjectKey === consultant.subjectKey && row.status !== 'removed')) refuse();
    } else if (!live || live.accountId !== consultant.accountId || live.subjectKey !== consultant.subjectKey) refuse();
    if (approved && !isDeepStrictEqual(approved, witness)) refuse();
    if (!approved) return witness;
    // Checked before any write in this transaction; the caller audits it as not applied.
    const capability = await tx.query(CAPABILITY_SQL);
    if (capability.rows[0]?.available !== true) throw Object.assign(new DashboardAdminError(503, 'dashboard_admin_unavailable'),
        { notApplied: 'operator_capability_unbound' });
    if (action === 'assign') {
        const ids = assignmentIds(operationId);
        await tx.query('SET LOCAL ROLE nofries_consultant_assigner');
        const inserted = await tx.query(INSERT_SQL, [ids.assignmentId, scope.tenantId, scope.organisationId, consultant.accountId,
            consultant.subjectKey, consultant.displayName, actorSubjectKey, reasonCode, operationId, ids.authorityId, ids.bindingId,
            ids.membershipId, ids.invitationId, ids.grantId]);
        if (inserted.rowCount !== 1) refuse();
        return { assignmentId: ids.assignmentId, status: 'pending' };
    }
    // Unassign: end access first (as the runtime), then mark the row revoked as the assigner.
    if (live.activation !== null) await endAccess(tx, scope, live, actorSubjectKey, clock);
    await tx.query('SET LOCAL ROLE nofries_consultant_assigner');
    const revoked = await tx.query(REVOKE_SQL, [live.assignmentId, actorSubjectKey]);
    if (revoked.rows.length !== 1) refuse();
    return { assignmentId: live.assignmentId, status: 'revoked' };
}

module.exports = { consultantAssignment, assignmentIds, LIVE_SQL, INSERT_SQL, REVOKE_SQL, CAPABILITY_SQL };
