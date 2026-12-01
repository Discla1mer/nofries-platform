'use strict';

// Customer view and removal of a staff-assigned consultant (#765 B). Runs only
// inside the dashboard's locked, generation-bound tenant transaction
// (dashboardRequestDatabase), which has already checked the signed-in member:
// any member reads; removing needs organisation.manage (admins).
//
// Removing an assignment that the consultant has activated ends their advisor
// role, the advisory grant (and the service flag when no other advisory grant
// is active) and removes their membership, all as the admin, through the same
// validated domain commands as any other change. The 0038 guard then records
// who revoked the assignment. Access ends on the consultant's next request: the
// runtime re-checks the canonical membership every time.
const { isDeepStrictEqual } = require('node:util');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { createPostgresDashboardRepository } = require('../appLifecycle/postgresDashboardRepository');
const assignmentActivation = require('./assignmentActivation');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_LISTED = 10;

class ConsultantAssignmentError extends Error {
    constructor(code = 'consultant_unavailable', statusCode = 503) {
        super(code); this.code = code; this.statusCode = statusCode;
    }
}
const fail = (code, status) => { throw new ConsultantAssignmentError(code, status); };

// The browser sends {action:'remove', assignmentId}.
function normaliseConsultantCommand(input) {
    try {
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) throw new Error();
        if (Object.keys(input).sort().join(',') !== 'action,assignmentId' || input.action !== 'remove' ||
            typeof input.assignmentId !== 'string' || !UUID.test(input.assignmentId)) throw new Error();
        return Object.freeze({ action: 'remove', assignmentId: input.assignmentId });
    } catch (_) { return fail('consultant_invalid', 400); }
}

const iso = value => (value instanceof Date ? value : new Date(value)).toISOString();
const COLUMNS = assignmentActivation.ROW_FIELDS.join(', ');
const LIST_SQL = `SELECT assignment_id, consultant_display_name, created_at, activation IS NOT NULL AS active
    FROM nofries.dashboard_consultant_assignments WHERE tenant_id=$1 AND organisation_id=$2 AND revoked_at IS NULL
    ORDER BY created_at, assignment_id LIMIT ${MAX_LISTED}`;
const LOCK_SQL = `SELECT ${COLUMNS} FROM nofries.dashboard_consultant_assignments
    WHERE assignment_id=$1 AND tenant_id=$2 AND organisation_id=$3 AND revoked_at IS NULL FOR UPDATE`;
const REVOKE_SQL = `UPDATE nofries.dashboard_consultant_assignments
    SET revoked_at = date_trunc('milliseconds', transaction_timestamp()), revoked_by = $2
    WHERE assignment_id=$1 AND revoked_at IS NULL RETURNING assignment_id`;
const REVOKED_SQL = `SELECT revoked_by FROM nofries.dashboard_consultant_assignments
    WHERE assignment_id=$1 AND tenant_id=$2 AND organisation_id=$3 AND revoked_at IS NOT NULL`;
// The later of the app and database clocks: activation stamps the advisor row with
// database time, and a change may not be dated before the record it replaces.
const CLOCK_SQL = `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at`;

function consultantFromRow(row) {
    if (!row || typeof row.assignment_id !== 'string' || !UUID.test(row.assignment_id) ||
        typeof row.consultant_display_name !== 'string' || typeof row.active !== 'boolean') fail();
    return Object.freeze({ assignmentId: row.assignment_id, displayName: row.consultant_display_name,
        assignedAt: iso(row.created_at), status: row.active ? 'active' : 'pending' });
}
async function listConsultants(tx, scope) {
    const { rows } = await tx.query(LIST_SQL, [scope.tenantId, scope.organisationId]);
    return Object.freeze(rows.map(consultantFromRow));
}

// Ends the consultant's canonical access as the removing admin. Each command
// is checked again by the domain and runs only if it is one of these exact ones.
async function endAccess(tx, scope, assignment, subjectKey, clock) {
    const snapshot = await dataStorage.loadSnapshotForUpdate(tx, scope);
    const database = (await tx.query(CLOCK_SQL)).rows[0], app = clock();
    if (!database || typeof database.at !== 'string') fail();
    const at = database.at > app ? database.at : app;
    let commands;
    try { commands = assignmentActivation.assignmentRevokeCommands(assignment, snapshot, assignmentActivation.revisionsOf(snapshot), at, subjectKey); }
    catch (_) { fail('consultant_conflict', 409); }
    const data = createPostgresDashboardRepository({
        database: { async withTenantTransaction(tenantId, callback) { if (tenantId !== scope.tenantId) fail(); return callback(tx); } },
        clock: () => at, authoriseAdministration: command => commands.some(allowed => isDeepStrictEqual(command, allowed)) });
    try { for (const command of commands) await data.executeAuthorityCommand(command); }
    catch (error) { if (error && error.statusCode === 409) fail('consultant_conflict', 409); throw error; }
}

// input undefined: list the organisation's live assignments. Otherwise remove one.
async function consultantAssignments({ database, context: contextInput, audit, clock }, input) {
    const context = requireTenantRequestContext(contextInput);
    const command = input === undefined ? null : normaliseConsultantCommand(input);
    const scope = context.scope, subjectKey = context.identity.subjectKey;
    return database.withTenantTransaction(scope.tenantId, async tx => {
        if (!command) return Object.freeze({ schemaVersion: 1, consultants: await listConsultants(tx, scope) });
        const found = (await tx.query(LOCK_SQL, [command.assignmentId, scope.tenantId, scope.organisationId])).rows;
        if (found.length !== 1) {
            // A retry after a lost response: the same admin already removed it.
            const done = (await tx.query(REVOKED_SQL, [command.assignmentId, scope.tenantId, scope.organisationId])).rows;
            if (done.length === 1 && done[0].revoked_by === subjectKey) {
                return Object.freeze({ removed: command.assignmentId, consultants: await listConsultants(tx, scope) });
            }
            fail('consultant_not_found', 404);
        }
        let assignment;
        try { assignment = assignmentActivation.assignmentRecord(found[0]); } catch (_) { fail(); }
        if (assignment.activation !== null) await endAccess(tx, scope, assignment, subjectKey, clock);
        const revoked = await tx.query(REVOKE_SQL, [assignment.assignmentId, subjectKey]);
        if (revoked.rows.length !== 1) fail();
        await audit.writeEvent(audit.createEvent(context, { action: 'organisation.manage', module: 'overview', result: 'succeeded' }));
        return Object.freeze({ removed: assignment.assignmentId, consultants: await listConsultants(tx, scope) });
    });
}

module.exports = { ConsultantAssignmentError, MAX_LISTED, consultantAssignments, normaliseConsultantCommand, LIST_SQL, LOCK_SQL, REVOKE_SQL, REVOKED_SQL };
