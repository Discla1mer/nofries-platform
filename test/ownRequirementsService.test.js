'use strict';

// "Your requirements" data service (#1055) against a scripted transaction. The
// 0046 row-level policy and grants are covered natively in accountWipePostgres.
const { MAX_ROWS, normaliseOwnRequirementsCommand, ownRequirements, READ_SQL, INSERT_SQL, UPDATE_SQL } =
    require('../api/shared/ownRequirements/ownRequirementsService');
const { normaliseToolCommand } = require('../api/shared/dashboardTools/toolRecordsService');

const SUBJECT = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const context = () => ({ requestId: '33333333-3333-4333-8333-333333333333', resolvedAt: '2026-12-09T08:00:00.000Z',
    scope: { tenantId: 'tenant-a', organisationId: 'org-a' }, identity: { authenticated: true, subjectKey: SUBJECT } });
jest.mock('../api/shared/appLifecycle/tenantRequestContext', () => ({ requireTenantRequestContext: value => value }));

const id = n => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const fields = { name: 'R01 Multi-factor authentication', source: 'Customer contract', owner: '', status: 'not_started' };

function harness(initial = []) {
    let rows = initial.map(row => ({ ...row }));
    let ids = 100;
    const calls = [], events = [];
    const tx = {
        async query(sql, p) {
            calls.push(sql);
            if (sql === READ_SQL) {
                expect(p).toEqual(['tenant-a', 'org-a']);
                return { rows: rows.slice().sort((a, b) => a.display_order - b.display_order).map(r => ({ ...r })) };
            }
            if (sql === INSERT_SQL) {
                const [tenant, org, source, owner, createdBy, newIds, orders, names] = p;
                expect([tenant, org, createdBy]).toEqual(['tenant-a', 'org-a', SUBJECT]);
                if (orders.some(order => rows.some(r => r.display_order === order))) throw new Error('unique violation');
                names.forEach((name, index) => rows.push({ requirement_id: newIds[index], display_order: orders[index], name, source,
                    owner_label: owner, status: 'not_started' }));
                return { rowCount: names.length };
            }
            if (sql === UPDATE_SQL) {
                const row = rows.find(r => r.requirement_id === p[2] && r.name === p[7] && r.source === p[8] && r.owner_label === p[9] && r.status === p[10]);
                if (!row) return { rowCount: 0 };
                Object.assign(row, { name: p[3], source: p[4], owner_label: p[5], status: p[6] });
                return { rowCount: 1 };
            }
            throw new Error('unexpected SQL');
        }
    };
    const database = { withTenantTransaction: jest.fn(async (tenantId, work) => { expect(tenantId).toBe('tenant-a'); return work(tx); }) };
    const audit = { createEvent: jest.fn((ctx, action) => action), writeEvent: jest.fn(async event => { events.push(event); }) };
    const run = input => ownRequirements({ database, context: context(), audit, newId: () => id(++ids) }, input);
    return { run, calls, events, rows: () => rows };
}
const stored = (n, values = {}) => ({ requirement_id: id(n), display_order: n, name: 'Requirement ' + n, source: 'Contract',
    owner_label: '', status: 'not_started', ...values });
const importing = (names, expectedCount = 0, extra = {}) => ({ action: 'import', source: 'Accenture contract', owner: '', names, expectedCount, ...extra });

test('an organisation with nothing saved reads an empty list and writes nothing', async () => {
    const h = harness();
    await expect(h.run()).resolves.toEqual({ schemaVersion: 1, module: 'own_requirements',
        statuses: ['not_started', 'in_progress', 'met'], maxRecords: MAX_ROWS, requirements: [] });
    expect(h.calls).toEqual([READ_SQL]);
    expect(h.events).toEqual([]);
});

test('a confirmed import saves every reviewed line in order, in one statement, with one audit event', async () => {
    const h = harness([stored(1)]);
    const result = await h.run(importing(['R01  Multi-factor\tauthentication', 'R02 Penetration test'], 1));
    expect(result.requirements.map(row => [row.displayOrder, row.name, row.source, row.status])).toEqual([
        [1, 'Requirement 1', 'Contract', 'not_started'],
        [2, 'R01 Multi-factor authentication', 'Accenture contract', 'not_started'],
        [3, 'R02 Penetration test', 'Accenture contract', 'not_started']]);
    expect(h.calls.filter(sql => sql === INSERT_SQL)).toHaveLength(1);
    expect(h.events).toEqual([{ action: 'assessment.write', module: 'own_requirements', result: 'succeeded' }]);
});

test('a retried import after a lost response is a conflict, not a duplicate', async () => {
    const h = harness();
    await h.run(importing(['R01 Multi-factor authentication']));
    const retry = await h.run(importing(['R01 Multi-factor authentication']));
    expect(retry.conflict.requirements).toHaveLength(1);
    expect(h.rows()).toHaveLength(1);
    expect(h.events).toHaveLength(1);
});

test('an import that would pass the row cap is refused before any write', async () => {
    const h = harness(Array.from({ length: MAX_ROWS - 1 }, (_, i) => stored(i + 1)));
    await expect(h.run(importing(['One', 'Two'], MAX_ROWS - 1))).rejects.toMatchObject({ code: 'tool_records_full', statusCode: 409 });
    expect(h.calls).not.toContain(INSERT_SQL);
});

test('an update changes only the requirement whose fields still match what the person saw', async () => {
    const h = harness([stored(1), stored(2)]);
    const expected = { name: 'Requirement 2', source: 'Contract', owner: '', status: 'not_started' };
    const result = await h.run({ action: 'update', requirementId: id(2), expected, next: { ...expected, owner: 'DC', status: 'in_progress' } });
    expect(result.requirements[1]).toMatchObject({ owner: 'DC', status: 'in_progress' });
    expect(result.requirements[0]).toMatchObject({ owner: '', status: 'not_started' });
    // Someone else's change since: the person gets the current list back, nothing is written.
    const stale = await h.run({ action: 'update', requirementId: id(2), expected, next: { ...expected, status: 'met' } });
    expect(stale.conflict.requirements[1]).toMatchObject({ status: 'in_progress' });
    expect(h.events).toHaveLength(1);
});

test('an unchanged update and an unknown requirement write nothing', async () => {
    const h = harness([stored(1)]);
    const expected = { name: 'Requirement 1', source: 'Contract', owner: '', status: 'not_started' };
    await h.run({ action: 'update', requirementId: id(1), expected, next: expected });
    await expect(h.run({ action: 'update', requirementId: id(9), expected, next: expected })).rejects.toMatchObject({ statusCode: 404 });
    expect(h.calls).not.toContain(UPDATE_SQL);
    expect(h.events).toEqual([]);
});

test.each([
    ['an unknown action', { action: 'delete', requirementId: id(1) }],
    ['an extra field', importing(['One'], 0, { tenantId: 'tenant-b' })],
    ['an empty batch', importing([])],
    ['a blank line', importing(['One', '  '])],
    ['a line break inside a name', importing(['One\nTwo'])],
    ['too many lines', importing(Array.from({ length: MAX_ROWS + 1 }, (_, i) => 'Line ' + i))],
    ['an over-long owner', importing(['One'], 0, { owner: 'x'.repeat(201) })],
    ['a missing source', importing(['One'], 0, { source: ' ' })],
    ['an unknown status', { action: 'update', requirementId: id(1), expected: fields, next: { ...fields, status: 'done' } }],
    ['a malformed id', { action: 'update', requirementId: 'r1', expected: fields, next: fields }]
])('%s is rejected as invalid input', (_, input) => {
    expect(() => normaliseOwnRequirementsCommand(input)).toThrow(expect.objectContaining({ code: 'tool_records_invalid', statusCode: 400 }));
});

test('own requirements never reach the shared tool records table', () => {
    expect(() => normaliseToolCommand('own_requirements', undefined)).toThrow(expect.objectContaining({ statusCode: 404 }));
});
