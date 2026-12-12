'use strict';

// Generation-bound tenant transactions own authority and audit. Migration 0047
// stores one answers row and optional register rows per tool and organisation.
// Readiness answers need 0048. Every save compares the caller's updated_at.
const { randomUUID } = require('node:crypto');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { MODULES, READINESS_MODULES, PAID_WORKFLOW_MODULES } = require('./toolModules');
const { createEssentialEightFrameworkProfile } = require('../assessmentEngine/essentialEightFrameworkProfile');
const profile = createEssentialEightFrameworkProfile();
const numbered = prefix => Array.from({ length: 13 }, (_, index) => prefix + (index + 1));
const answerKeys = {
    essential_eight_ml1: profile.questions.map(question => question.id),
    nz_privacy: [...numbered('ipp'), 'ipp3a', 'breach', 'breach_notify', 'officer'],
    au_privacy: [...numbered('app'), 'ndb', 'tfn', 'scope']
};
const e8Options = profile.responseOptions.map(option => option.id);
const privacyOptions = ['yes', 'partly', 'no', 'unknown'];
const scopeOptions = ['covered', 'potentially_exempt', 'unsure'];

const KINDS = Object.freeze({
    ...Object.fromEntries(READINESS_MODULES.map(key => [key, Object.freeze([])])),
    people: Object.freeze(['staff_check']),
    supplier_review: Object.freeze(['supplier_review']),
    nz_privacy_register: Object.freeze(['privacy_system', 'privacy_request']),
    ai_governance: Object.freeze(['ai_tool']),
    it_optimisation: Object.freeze(['device_group', 'licence', 'subscription'])
});
const MAX_RECORDS = 200;
const MAX_KEYS = 60;
const MAX_TEXT = 1000;
const MAX_DEPTH = 3;
const MAX_NODES = 600;
const MAX_PAYLOAD_BYTES = 16384;
// Keys are page-chosen names or finding ids such as seats:<uuid>.
const KEY = /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,79}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Strings: no control characters other than tab and line breaks.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

class ToolRecordsError extends Error {
    constructor(code = 'tool_records_unavailable', statusCode = 503) {
        super(code); this.code = code; this.statusCode = statusCode;
    }
}
const fail = (code, status) => { throw new ToolRecordsError(code, status); };
const invalid = () => fail('tool_records_invalid', 400);

const READ_SQL = `SELECT record_kind, record_id::text AS record_id, display_order, payload, archived, updated_at
    FROM nofries.dashboard_tool_records WHERE tenant_id=$1 AND organisation_id=$2 AND module_key=$3
    ORDER BY display_order LIMIT ${MAX_RECORDS + 2}`;
// The answers row always sits at display_order 0; register rows start at 1.
const INSERT_ANSWERS_SQL = `INSERT INTO nofries.dashboard_tool_records
    (tenant_id, organisation_id, module_key, record_kind, record_id, display_order, payload, archived, updated_at, updated_by)
    VALUES ($1,$2,$3,'answers',$4::uuid,0,$5::jsonb,false,$6,$7) ON CONFLICT DO NOTHING`;
const INSERT_RECORD_SQL = `INSERT INTO nofries.dashboard_tool_records
    (tenant_id, organisation_id, module_key, record_kind, record_id, display_order, payload, archived, updated_at, updated_by)
    VALUES ($1,$2,$3,$4,$5::uuid,$6,$7::jsonb,false,$8,$9) ON CONFLICT DO NOTHING`;
const UPDATE_SQL = `UPDATE nofries.dashboard_tool_records SET payload=$5::jsonb, archived=$6, updated_at=$7, updated_by=$8
    WHERE tenant_id=$1 AND organisation_id=$2 AND module_key=$3 AND record_id=$4::uuid AND updated_at=$9`;

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

// Plain objects nested at most three deep, holding short text, finite numbers,
// true/false, null or lists of those. The page components own the meaning.
function normalisePayload(value) {
    let nodes = 0;
    function walk(item, depth) {
        if (++nodes > MAX_NODES) invalid();
        if (item === null || typeof item === 'boolean') return item;
        if (typeof item === 'number') { if (!Number.isFinite(item)) invalid(); return item; }
        if (typeof item === 'string') return text(item);
        if (Array.isArray(item)) {
            if (item.length > MAX_KEYS) invalid();
            return Object.freeze(item.map(entry => { if (entry !== null && typeof entry === 'object') invalid(); return walk(entry, depth); }));
        }
        if (!plain(item) || depth >= MAX_DEPTH) invalid();
        const keys = Object.keys(item);
        if (keys.length > MAX_KEYS) invalid();
        const out = {};
        for (const key of keys.sort()) { if (!KEY.test(key)) invalid(); out[key] = walk(item[key], depth + 1); }
        return Object.freeze(out);
    }
    if (!plain(value)) invalid();
    const out = walk(value, 0);
    if (Buffer.byteLength(JSON.stringify(out)) > MAX_PAYLOAD_BYTES) invalid();
    return out;
}
// NZ privacy registers (#1417) reuse the page's rules; migration 0059 checks them again.
// The key set names the kind: a map row and a request row share no field.
const PRIVACY_KEYS = Object.freeze({
    privacy_system: Object.freeze(['name', 'informationKinds', 'people', 'source', 'noticeOrException', 'storage', 'storageCountry',
        'overseasDisclosure', 'disclosureBasis', 'owner', 'reviewDate']),
    privacy_request: Object.freeze(['receivedOn', 'type', 'reference', 'extensionDays', 'extensionReason', 'status', 'closedOn'])
});
function privacyKind(value) {
    return Object.keys(PRIVACY_KEYS).find(kind => exact(value, PRIVACY_KEYS[kind])) || invalid();
}
function privacyPayload(value) {
    const kind = privacyKind(value);
    // The database refuses every control character, including tabs and line breaks.
    if (Object.values(value).some(item => typeof item === 'string' && /[\u0000-\u001f\u007f]/.test(item))) invalid();
    const registers = require('../protectedAssets/nzPrivacyRegisters');
    let record;
    try { record = kind === 'privacy_system' ? registers.normaliseSystem(value) : registers.normaliseRequest(value); }
    catch { return invalid(); }
    if (kind === 'privacy_request' && record.extensionDays > 365) invalid();
    return record;
}
function staffDate(value) {
    if (typeof value !== 'string' || !/^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function staffPayload(value) {
    if (!exact(value, ['staff', 'task', 'owner', 'due', 'version', 'completed'])) invalid();
    const { staff, task, owner, due, version, completed } = value;
    if (typeof staff !== 'string' || !/^Staff-[0-9]{1,6}$/.test(staff) ||
        !['confirm_access', 'set_up_mfa', 'training', 'acknowledgement', 'hand_over_files', 'remove_access', 'collect_equipment'].includes(task) ||
        !['Team lead', 'IT manager', 'Business owner', 'People lead'].includes(owner) ||
        !staffDate(due) || (completed !== null && !staffDate(completed))) invalid();
    if (task === 'acknowledgement') {
        if (typeof version !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,17}-[vV][0-9]{1,5}([.][0-9]{1,3})?$/.test(version)) invalid();
    } else if (version !== null) invalid();
    return normalisePayload(value);
}
function modulePayload(moduleKey, value) {
    if (moduleKey === 'people') return staffPayload(value);
    if (moduleKey === 'nz_privacy_register') return normalisePayload(privacyPayload(value));
    if (moduleKey === 'supplier_review') {
        try { return require('../supplierReview/record').normaliseRecord(value); }
        catch { return invalid(); }
    }
    if (READINESS_MODULES.includes(moduleKey)) {
        if (!exact(value, ['answers']) || !plain(value.answers)) invalid();
        for (const [key, response] of Object.entries(value.answers)) {
            if (!answerKeys[moduleKey].includes(key)) invalid();
            const options = moduleKey === 'essential_eight_ml1' ? e8Options : key === 'scope' ? scopeOptions : privacyOptions;
            if (!options.includes(response)) invalid();
        }
    }
    return normalisePayload(value);
}
function text(value) {
    if (typeof value !== 'string' || value.length > MAX_TEXT || CONTROL.test(value)) invalid();
    return value.trim();
}
const stamp = value => {
    if (value === null) return null;
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) invalid();
    return value;
};

// input undefined: read. Otherwise exactly one of:
// { action: 'answers', expectedUpdatedAt: iso|null, payload }
// { action: 'add', kind, payload }
// { action: 'update', recordId, expectedUpdatedAt: iso, payload, archived }
function normaliseToolCommand(moduleKey, input) {
    // Own requirements (#1055) use the 0046 table through ownRequirementsService.
    if (!MODULES.includes(moduleKey) || moduleKey === 'own_requirements') fail('tool_records_not_found', 404);
    if (input === undefined) return null;
    if (!plain(input)) invalid();
    const acknowledgement = moduleKey === 'people' && input.payload?.task === 'acknowledgement' && input.payload.completed !== null;
    if (acknowledgement && input.confirmed !== true) invalid();
    const confirmation = acknowledgement ? { confirmed: true } : {};
    if (moduleKey !== 'people' && !PAID_WORKFLOW_MODULES.includes(moduleKey) && input.action === 'answers' && exact(input, ['action', 'expectedUpdatedAt', 'payload'])) {
        return Object.freeze({ action: 'answers', expectedUpdatedAt: stamp(input.expectedUpdatedAt), payload: modulePayload(moduleKey, input.payload) });
    }
    if (READINESS_MODULES.includes(moduleKey)) invalid();
    if (input.action === 'add' && exact(input, ['action', 'kind', 'payload', ...Object.keys(confirmation)])) {
        if (!KINDS[moduleKey].includes(input.kind)) invalid();
        const payload = modulePayload(moduleKey, input.payload);
        if (moduleKey === 'nz_privacy_register' && privacyKind(payload) !== input.kind) invalid();
        return Object.freeze({ action: 'add', kind: input.kind, payload, ...confirmation });
    }
    if (input.action === 'update' && exact(input, ['action', 'recordId', 'expectedUpdatedAt', 'payload', 'archived', ...Object.keys(confirmation)])) {
        if (typeof input.recordId !== 'string' || !UUID.test(input.recordId) || typeof input.archived !== 'boolean') invalid();
        const expectedUpdatedAt = stamp(input.expectedUpdatedAt);
        if (expectedUpdatedAt === null) invalid();
        return Object.freeze({ action: 'update', recordId: input.recordId, expectedUpdatedAt, payload: modulePayload(moduleKey, input.payload), archived: input.archived, ...confirmation });
    }
    return invalid();
}

function rowOut(moduleKey, row) {
    try {
        const kind = row.record_kind, order = Number(row.display_order);
        if (moduleKey === 'people' && kind !== 'staff_check') throw new Error();
        if (kind !== 'answers' && !KINDS[moduleKey].includes(kind) || !UUID.test(row.record_id) ||
            !Number.isSafeInteger(order) || order < 0 || (kind === 'answers') !== (order === 0) || typeof row.archived !== 'boolean') throw new Error();
        const updatedAt = (row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at)).toISOString();
        const payload = modulePayload(moduleKey, row.payload);
        if (moduleKey === 'nz_privacy_register' && privacyKind(payload) !== kind) throw new Error();
        return Object.freeze({ recordId: row.record_id, kind, displayOrder: order, payload, archived: row.archived, updatedAt });
    } catch (_) { return fail(); }
}

async function readAll(tx, scope, moduleKey) {
    const { rows } = await tx.query(READ_SQL, [scope.tenantId, scope.organisationId, moduleKey]);
    const all = rows.map(row => rowOut(moduleKey, row));
    const answers = all.filter(row => row.kind === 'answers');
    const records = all.filter(row => row.kind !== 'answers');
    if (answers.length > 1 || records.length > MAX_RECORDS) fail();
    return Object.freeze({ schemaVersion: 1, module: moduleKey, kinds: KINDS[moduleKey], maxRecords: KINDS[moduleKey].length ? MAX_RECORDS : 0,
        answers: answers[0] || null, records: Object.freeze(records) });
}

async function toolRecords({ database, context: contextInput, clock, audit, newId = randomUUID }, moduleKey, input) {
    const context = requireTenantRequestContext(contextInput);
    const command = normaliseToolCommand(moduleKey, input);
    const scope = context.scope;
    return database.withTenantTransaction(scope.tenantId, async tx => {
        const current = await readAll(tx, scope, moduleKey);
        if (!command) return current;
        const conflict = async () => Object.freeze({ conflict: await readAll(tx, scope, moduleKey) });
        // The stamp is the concurrency token, so every change must move it strictly forward,
        // even when the clock repeats or steps back.
        const latest = [current.answers, ...current.records].reduce((max, row) => row ? Math.max(max, Date.parse(row.updatedAt)) : max, 0);
        const now = new Date(clock());
        if (moduleKey === 'people' && command.payload.completed &&
            command.payload.completed > now.toLocaleDateString('sv-SE', { timeZone: 'Pacific/Auckland' })) invalid();
        const at = new Date(Math.max(Date.parse(now.toISOString()), latest + 1)).toISOString();
        const subject = context.identity.subjectKey;
        const base = [scope.tenantId, scope.organisationId, moduleKey];
        let result, recordId;
        if (command.action === 'answers') {
            const existing = current.answers;
            if ((existing ? existing.updatedAt : null) !== command.expectedUpdatedAt) return Object.freeze({ conflict: current });
            if (existing && JSON.stringify(existing.payload) === JSON.stringify(command.payload)) return current;
            recordId = existing ? existing.recordId : newId();
            result = existing
                ? await tx.query(UPDATE_SQL, [...base, recordId, JSON.stringify(command.payload), false, at, subject, existing.updatedAt])
                : await tx.query(INSERT_ANSWERS_SQL, [...base, recordId, JSON.stringify(command.payload), at, subject]);
        } else if (command.action === 'add') {
            if (current.records.length >= MAX_RECORDS) fail('tool_records_full', 409);
            recordId = newId();
            const order = current.records.reduce((max, row) => Math.max(max, row.displayOrder), 0) + 1;
            result = await tx.query(INSERT_RECORD_SQL, [...base, command.kind, recordId, order, JSON.stringify(command.payload), at, subject]);
        } else {
            const existing = current.records.find(row => row.recordId === command.recordId);
            if (!existing) fail('tool_records_not_found', 404);
            if (existing.updatedAt !== command.expectedUpdatedAt) return Object.freeze({ conflict: current });
            if (moduleKey === 'people' && (existing.archived ||
                ['staff', 'task', 'due', 'version'].some(key => existing.payload[key] !== command.payload[key]) ||
                (existing.payload.completed && existing.payload.completed !== command.payload.completed))) invalid();
            // A privacy map row cannot become a request row, or the other way round.
            if (moduleKey === 'nz_privacy_register' && privacyKind(command.payload) !== existing.kind) invalid();
            if (moduleKey === 'supplier_review' && ['vendor', 'product', 'plan', 'instance', 'intendedUse']
                .some(key => existing.payload[key] !== command.payload[key])) invalid();
            if (existing.archived === command.archived && JSON.stringify(existing.payload) === JSON.stringify(command.payload)) return current;
            recordId = existing.recordId;
            result = await tx.query(UPDATE_SQL, [...base, recordId, JSON.stringify(command.payload), command.archived, at, subject, existing.updatedAt]);
        }
        if (result.rowCount !== 1) return conflict();
        const saved = await readAll(tx, scope, moduleKey);
        const row = saved.answers && saved.answers.recordId === recordId ? saved.answers : saved.records.find(item => item.recordId === recordId);
        if (!row || row.updatedAt !== at || JSON.stringify(row.payload) !== JSON.stringify(command.payload)) fail();
        await audit.writeEvent(audit.createEvent(context, { action: 'assessment.write', module: moduleKey, result: 'succeeded' }));
        return saved;
    });
}

module.exports = { ToolRecordsError, KINDS, MODULES, MAX_RECORDS, normaliseToolCommand, normalisePayload, toolRecords,
    READ_SQL, INSERT_ANSWERS_SQL, INSERT_RECORD_SQL, UPDATE_SQL };
