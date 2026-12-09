'use strict';

// "Your requirements" (#1055): an organisation's own list of requirements, such as
// a customer contract's security clauses, kept in the migration 0046 table. The
// generation-bound tenant transaction owns authority, RLS scope and audit. Rows
// are never deleted here; the runtime role has no DELETE grant. Statuses are
// recorded by the organisation and are never scored or mixed with NCSC results.
const { randomUUID } = require('node:crypto');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { ToolRecordsError } = require('../dashboardTools/toolRecordsService');

const MODULE = 'own_requirements';
const STATUSES = Object.freeze(['not_started', 'in_progress', 'met']);
const MAX_ROWS = 200;
const MAX_NAME = 2000;
const MAX_SOURCE = 512;
const MAX_OWNER = 200;
const MAX_BATCH_TEXT = 40000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// No control characters other than tab; one line per stored field.
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f\u2028\u2029]/;

const fail = (code = 'tool_records_unavailable', status = 503) => { throw new ToolRecordsError(code, status); };
const invalid = () => fail('tool_records_invalid', 400);

const READ_SQL = `SELECT requirement_id::text AS requirement_id, display_order, name, source, owner_label, status
    FROM nofries.dashboard_own_requirements WHERE tenant_id=$1 AND organisation_id=$2
    ORDER BY display_order LIMIT ${MAX_ROWS + 1}`;
// created_by must equal the transaction's subject under the 0046 insert policy.
const INSERT_SQL = `INSERT INTO nofries.dashboard_own_requirements
    (tenant_id, organisation_id, requirement_id, display_order, name, source, owner_label, status, created_by)
    SELECT $1, $2, row.requirement_id, row.display_order, row.name, $3, $4, 'not_started', $5
    FROM unnest($6::uuid[], $7::bigint[], $8::text[]) AS row(requirement_id, display_order, name)`;
// Every editable field must still hold the value the person last saw.
const UPDATE_SQL = `UPDATE nofries.dashboard_own_requirements SET name=$4, source=$5, owner_label=$6, status=$7
    WHERE tenant_id=$1 AND organisation_id=$2 AND requirement_id=$3::uuid
    AND name=$8 AND source=$9 AND owner_label=$10 AND status=$11`;

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
function line(value, max, { optional = false } = {}) {
    if (typeof value !== 'string' || CONTROL.test(value)) invalid();
    const out = value.replace(/[ \t]+/gu, ' ').trim();
    if (out.length > max || !optional && !out) invalid();
    return out;
}
function values(input) {
    if (!exact(input, ['name', 'source', 'owner', 'status']) || !STATUSES.includes(input.status)) invalid();
    return Object.freeze({ name: line(input.name, MAX_NAME), source: line(input.source, MAX_SOURCE),
        owner: line(input.owner, MAX_OWNER, { optional: true }), status: input.status });
}

// input undefined: read. Otherwise exactly one of:
// { action: 'import', source, owner, names: [text, ...], expectedCount }
// { action: 'update', requirementId, expected: {name, source, owner, status}, next: {...} }
function normaliseOwnRequirementsCommand(input) {
    if (input === undefined) return null;
    if (!plain(input)) invalid();
    if (input.action === 'import' && exact(input, ['action', 'source', 'owner', 'names', 'expectedCount'])) {
        if (!Array.isArray(input.names) || input.names.length < 1 || input.names.length > MAX_ROWS ||
            !Number.isSafeInteger(input.expectedCount) || input.expectedCount < 0 || input.expectedCount > MAX_ROWS) invalid();
        const names = Object.freeze(input.names.map(name => line(name, MAX_NAME)));
        if (names.reduce((size, name) => size + name.length, 0) > MAX_BATCH_TEXT) invalid();
        return Object.freeze({ action: 'import', source: line(input.source, MAX_SOURCE),
            owner: line(input.owner, MAX_OWNER, { optional: true }), names, expectedCount: input.expectedCount });
    }
    if (input.action === 'update' && exact(input, ['action', 'requirementId', 'expected', 'next'])) {
        if (typeof input.requirementId !== 'string' || !UUID.test(input.requirementId)) invalid();
        return Object.freeze({ action: 'update', requirementId: input.requirementId, expected: values(input.expected), next: values(input.next) });
    }
    return invalid();
}

function rowOut(row) {
    try {
        const order = Number(row.display_order);
        if (!UUID.test(row.requirement_id) || !Number.isSafeInteger(order) || order < 0 || !STATUSES.includes(row.status) ||
            [row.name, row.source, row.owner_label].some(value => typeof value !== 'string')) throw new Error();
        return Object.freeze({ requirementId: row.requirement_id, displayOrder: order, name: row.name, source: row.source,
            owner: row.owner_label, status: row.status });
    } catch (_) { return fail(); }
}
async function readAll(tx, scope) {
    const { rows } = await tx.query(READ_SQL, [scope.tenantId, scope.organisationId]);
    if (rows.length > MAX_ROWS) fail();
    return Object.freeze({ schemaVersion: 1, module: MODULE, statuses: STATUSES, maxRecords: MAX_ROWS,
        requirements: Object.freeze(rows.map(rowOut)) });
}
const same = (row, value) => row.name === value.name && row.source === value.source && row.owner === value.owner && row.status === value.status;

async function ownRequirements({ database, context: contextInput, audit, newId = randomUUID }, input) {
    const context = requireTenantRequestContext(contextInput);
    const command = normaliseOwnRequirementsCommand(input);
    const scope = context.scope;
    return database.withTenantTransaction(scope.tenantId, async tx => {
        const current = await readAll(tx, scope);
        if (!command) return current;
        const base = [scope.tenantId, scope.organisationId];
        if (command.action === 'import') {
            // The count the person saw makes a retried import after a lost response a visible conflict, not a duplicate.
            if (current.requirements.length !== command.expectedCount) return Object.freeze({ conflict: current });
            if (current.requirements.length + command.names.length > MAX_ROWS) fail('tool_records_full', 409);
            const start = current.requirements.reduce((max, row) => Math.max(max, row.displayOrder), 0) + 1;
            const ids = command.names.map(() => newId());
            if (ids.some(id => !UUID.test(id)) || new Set(ids).size !== ids.length) fail();
            const result = await tx.query(INSERT_SQL, [...base, command.source, command.owner, context.identity.subjectKey,
                ids, command.names.map((_, index) => start + index), command.names]);
            if (result.rowCount !== command.names.length) fail();
        } else {
            const existing = current.requirements.find(row => row.requirementId === command.requirementId);
            if (!existing) fail('tool_records_not_found', 404);
            if (!same(existing, command.expected)) return Object.freeze({ conflict: current });
            if (same(existing, command.next)) return current;
            const { expected, next } = command;
            const result = await tx.query(UPDATE_SQL, [...base, existing.requirementId, next.name, next.source, next.owner, next.status,
                expected.name, expected.source, expected.owner, expected.status]);
            if (result.rowCount !== 1) return Object.freeze({ conflict: await readAll(tx, scope) });
        }
        const saved = await readAll(tx, scope);
        if (command.action === 'import' && (saved.requirements.length !== current.requirements.length + command.names.length ||
            !command.names.every((name, index) => saved.requirements[current.requirements.length + index].name === name))) fail();
        await audit.writeEvent(audit.createEvent(context, { action: 'assessment.write', module: MODULE, result: 'succeeded' }));
        return saved;
    });
}

module.exports = { MODULE, STATUSES, MAX_ROWS, normaliseOwnRequirementsCommand, ownRequirements, READ_SQL, INSERT_SQL, UPDATE_SQL };
