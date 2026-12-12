'use strict';

// AI use check and IT review data service (#1082, #1083) against a scripted
// transaction. The 0047 row-level policy and grants are covered natively in
// test/integration/accountWipePostgres.js and the routes change that follows.
const { ToolRecordsError, MAX_RECORDS, normaliseToolCommand, toolRecords, READ_SQL, INSERT_ANSWERS_SQL, INSERT_RECORD_SQL, UPDATE_SQL } =
    require('../api/shared/dashboardTools/toolRecordsService');

const SUBJECT = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const context = () => ({ requestId: '33333333-3333-4333-8333-333333333333', resolvedAt: '2026-12-06T08:00:00.000Z',
    scope: { tenantId: 'tenant-a', organisationId: 'org-a' }, identity: { authenticated: true, subjectKey: SUBJECT } });
jest.mock('../api/shared/appLifecycle/tenantRequestContext', () => ({ requireTenantRequestContext: value => value }));

const id = n => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;

function harness(initial = []) {
    let rows = initial.map(row => ({ ...row }));
    let ids = 100, now = Date.parse('2026-12-06T08:00:01.000Z');
    const calls = [], events = [];
    const tx = {
        async query(sql, p) {
            calls.push(sql);
            if (sql === READ_SQL) {
                expect(p).toEqual(['tenant-a', 'org-a', expect.any(String)]);
                return { rows: rows.filter(r => r.module === p[2]).sort((a, b) => a.display_order - b.display_order).map(r => ({ ...r })) };
            }
            if (sql === INSERT_ANSWERS_SQL) {
                if (rows.some(r => r.module === p[2] && r.record_kind === 'answers')) return { rowCount: 0 };
                rows.push({ module: p[2], record_kind: 'answers', record_id: p[3], display_order: 0, payload: JSON.parse(p[4]), archived: false, updated_at: new Date(p[5]) });
                return { rowCount: 1 };
            }
            if (sql === INSERT_RECORD_SQL) {
                if (rows.some(r => r.module === p[2] && r.display_order === p[5])) return { rowCount: 0 };
                rows.push({ module: p[2], record_kind: p[3], record_id: p[4], display_order: p[5], payload: JSON.parse(p[6]), archived: false, updated_at: new Date(p[7]) });
                return { rowCount: 1 };
            }
            if (sql === UPDATE_SQL) {
                const row = rows.find(r => r.module === p[2] && r.record_id === p[3] && r.updated_at.toISOString() === p[8]);
                if (!row) return { rowCount: 0 };
                expect(p[7]).toBe(SUBJECT);
                Object.assign(row, { payload: JSON.parse(p[4]), archived: p[5], updated_at: new Date(p[6]) });
                return { rowCount: 1 };
            }
            throw new Error('unexpected SQL');
        }
    };
    const database = { withTenantTransaction: jest.fn(async (tenantId, work) => { expect(tenantId).toBe('tenant-a'); return work(tx); }) };
    const audit = { createEvent: jest.fn((ctx, action) => action), writeEvent: jest.fn(async event => { events.push(event); }) };
    const run = (moduleKey, input) => toolRecords({ database, context: context(), audit,
        clock: () => { now += 1000; return new Date(now).toISOString(); }, newId: () => id(++ids) }, moduleKey, input);
    return { run, calls, events, rows: () => rows, database };
}
const row = (n, values) => ({ module: 'it_optimisation', record_kind: 'licence', record_id: id(n), display_order: n,
    payload: { name: 'Licence ' + n }, archived: false, updated_at: new Date('2026-12-01T00:00:00.000Z'), ...values });

test('an organisation with nothing saved reads as no answers and no records', async () => {
    const h = harness();
    await expect(h.run('ai_governance')).resolves.toEqual({ schemaVersion: 1, module: 'ai_governance', kinds: ['ai_tool'],
        maxRecords: MAX_RECORDS, answers: null, records: [] });
    expect(h.events).toEqual([]);
});

test('a dashboard module with no tool records is refused', async () => {
    const h = harness();
    await expect(h.run('cyber_security')).rejects.toMatchObject({ code: 'tool_records_not_found', statusCode: 404 });
    expect(h.database.withTenantTransaction).not.toHaveBeenCalled();
});

test('saving answers inserts once, then updates only with the current stamp', async () => {
    const h = harness();
    const first = await h.run('ai_governance', { action: 'answers', expectedUpdatedAt: null, payload: { q1: 'yes', notes: ' Drafts only ' } });
    expect(first.answers).toEqual({ recordId: id(101), kind: 'answers', displayOrder: 0, payload: { notes: 'Drafts only', q1: 'yes' },
        archived: false, updatedAt: '2026-12-06T08:00:02.000Z' });
    expect(h.events).toEqual([{ action: 'assessment.write', module: 'ai_governance', result: 'succeeded' }]);
    const stale = await h.run('ai_governance', { action: 'answers', expectedUpdatedAt: null, payload: { q1: 'no' } });
    expect(stale.conflict.answers.payload.q1).toBe('yes');
    const second = await h.run('ai_governance', { action: 'answers', expectedUpdatedAt: first.answers.updatedAt, payload: { q1: 'no' } });
    expect(second.answers).toMatchObject({ recordId: id(101), payload: { q1: 'no' } });
    expect(h.events).toHaveLength(2);
});

test('saving the same answers again writes nothing', async () => {
    const h = harness();
    const first = await h.run('it_optimisation', { action: 'answers', expectedUpdatedAt: null, payload: { a: 1 } });
    const again = await h.run('it_optimisation', { action: 'answers', expectedUpdatedAt: first.answers.updatedAt, payload: { a: 1 } });
    expect(again).toEqual(first);
    expect(h.calls.filter(sql => sql === UPDATE_SQL)).toHaveLength(0);
    expect(h.events).toHaveLength(1);
});

test('adding register rows appends after the highest order and checks the kind for the module', async () => {
    const h = harness([row(1), row(4, { record_kind: 'subscription' })]);
    const added = await h.run('it_optimisation', { action: 'add', kind: 'device_group', payload: { name: 'Laptops', count: 12 } });
    expect(added.records.map(r => [r.displayOrder, r.kind])).toEqual([[1, 'licence'], [4, 'subscription'], [5, 'device_group']]);
    await expect(h.run('it_optimisation', { action: 'add', kind: 'ai_tool', payload: {} })).rejects.toMatchObject({ code: 'tool_records_invalid' });
    await expect(h.run('ai_governance', { action: 'add', kind: 'licence', payload: {} })).rejects.toMatchObject({ code: 'tool_records_invalid' });
});

test('a full register refuses another row', async () => {
    const h = harness(Array.from({ length: MAX_RECORDS }, (_, i) => row(i + 1)));
    await expect(h.run('it_optimisation', { action: 'add', kind: 'licence', payload: {} })).rejects.toMatchObject({ code: 'tool_records_full', statusCode: 409 });
});

test('updating a row needs its current stamp and can archive it', async () => {
    const h = harness([row(1)]);
    const stale = await h.run('it_optimisation', { action: 'update', recordId: id(1), expectedUpdatedAt: '2026-11-01T00:00:00.000Z', payload: { name: 'X' }, archived: false });
    expect(stale.conflict.records[0].payload.name).toBe('Licence 1');
    const done = await h.run('it_optimisation', { action: 'update', recordId: id(1), expectedUpdatedAt: '2026-12-01T00:00:00.000Z', payload: { name: 'X' }, archived: true });
    expect(done.records[0]).toMatchObject({ payload: { name: 'X' }, archived: true });
    await expect(h.run('it_optimisation', { action: 'update', recordId: id(9), expectedUpdatedAt: '2026-12-01T00:00:00.000Z', payload: {}, archived: false }))
        .rejects.toMatchObject({ code: 'tool_records_not_found', statusCode: 404 });
    expect(h.events).toHaveLength(1);
});

test('a repeated clock still moves the stamp forward, so an old stamp then conflicts', async () => {
    const h = harness([row(1, { updated_at: new Date('2026-12-06T08:00:05.000Z') })]);
    // The harness clock returns 08:00:02, earlier than the stored stamp.
    const first = await h.run('it_optimisation', { action: 'update', recordId: id(1), expectedUpdatedAt: '2026-12-06T08:00:05.000Z', payload: { name: 'A' }, archived: false });
    expect(first.records[0].updatedAt).toBe('2026-12-06T08:00:05.001Z');
    const second = await h.run('it_optimisation', { action: 'update', recordId: id(1), expectedUpdatedAt: '2026-12-06T08:00:05.000Z', payload: { name: 'B' }, archived: false });
    expect(second.conflict.records[0].payload.name).toBe('A');
    expect(h.events).toHaveLength(1);
});

test('a lost race resolves to a conflict with the current data', async () => {
    const h = harness();
    h.rows().push(row(1, { module: 'ai_governance', record_kind: 'ai_tool', display_order: 1 }));
    // Another save takes order 2 between this read and this insert.
    const sneak = { module: 'ai_governance', record_kind: 'ai_tool', record_id: id(99), display_order: 2, payload: {}, archived: false, updated_at: new Date() };
    const result = h.run('ai_governance', { action: 'add', kind: 'ai_tool', payload: {} });
    h.rows().push(sneak);
    expect((await result).conflict.records).toHaveLength(2);
    expect(h.events).toEqual([]);
});

test.each([
    ['unknown action', { action: 'delete' }],
    ['extra key', { action: 'add', kind: 'ai_tool', payload: {}, extra: 1 }],
    ['four levels deep', { action: 'add', kind: 'ai_tool', payload: { a: { b: { c: { d: 1 } } } } }],
    ['an object in a list', { action: 'add', kind: 'ai_tool', payload: { a: [{ b: 1 }] } }],
    ['bad key', { action: 'add', kind: 'ai_tool', payload: { 'a b': 1 } }],
    ['control character', { action: 'add', kind: 'ai_tool', payload: { a: 'x\u0001' } }],
    ['long text', { action: 'add', kind: 'ai_tool', payload: { a: 'x'.repeat(1001) } }],
    ['infinite number', { action: 'add', kind: 'ai_tool', payload: { a: Infinity } }],
    ['too many keys', { action: 'add', kind: 'ai_tool', payload: Object.fromEntries(Array.from({ length: 61 }, (_, i) => ['k' + i, 1])) }],
    ['loose stamp', { action: 'answers', expectedUpdatedAt: '2026-12-06', payload: {} }],
    ['update without stamp', { action: 'update', recordId: id(1), expectedUpdatedAt: null, payload: {}, archived: false }],
    ['bad record id', { action: 'update', recordId: 'nope', expectedUpdatedAt: '2026-12-01T00:00:00.000Z', payload: {}, archived: false }]
])('rejects %s before any database work', (_, input) => {
    expect(() => normaliseToolCommand('ai_governance', input)).toThrow(ToolRecordsError);
});

test('the AI check and IT review page payloads are accepted as they are saved', () => {
    const ai = { version: 1, answers: { inventory: 'yes', human_review: 'partly' },
        actions: { human_review: { owner: 'Sam', status: 'in_progress', dueDate: '2026-12-20' } } };
    expect(normaliseToolCommand('ai_governance', { action: 'answers', expectedUpdatedAt: null, payload: ai }).payload).toEqual(ai);
    const it = { support: { method: 'As needed', monthly: 120, restore: 'No', lastRestore: null },
        actions: { ['seats:' + id(3)]: { owner: 'Ana', status: 'Open', dueDate: null }, restore: { owner: '', status: 'Done', dueDate: null } } };
    expect(normaliseToolCommand('it_optimisation', { action: 'answers', expectedUpdatedAt: null, payload: it }).payload).toEqual(it);
});

test('a stored row the service would not write fails closed', async () => {
    const h = harness([row(1, { payload: { a: { b: { c: { d: true } } } } })]);
    await expect(h.run('it_optimisation')).rejects.toMatchObject({ code: 'tool_records_unavailable', statusCode: 503 });
});

const saveAnswers = (answers, expectedUpdatedAt = null) => ({ action: 'answers', expectedUpdatedAt, payload: { answers } });
const profile = require('../api/shared/assessmentEngine/essentialEightFrameworkProfile').createEssentialEightFrameworkProfile();
const questions = prefix => Array.from({ length: 13 }, (_, i) => prefix + (i + 1));
test.each([
    ['essential_eight_ml1', profile.questions.map(q => q.id), ['yes', 'partial', 'no', 'unknown']],
    ['nz_privacy', [...questions('ipp'), 'ipp3a', 'breach', 'breach_notify', 'officer'], ['yes', 'partly', 'no', 'unknown']],
    ['au_privacy', [...questions('app'), 'ndb', 'tfn'], ['yes', 'partly', 'no', 'unknown']]
])('%s stores canonical answers, rejects stale saves and supports clearing', async (module, keys, options) => {
    const h = harness();
    for (const option of options) {
        const answers = Object.fromEntries(keys.map(key => [key, option]));
        expect(normaliseToolCommand(module, saveAnswers(answers)).payload).toEqual({ answers });
    }
    const first = await h.run(module, saveAnswers({ [keys[0]]: options[1] }));
    expect(first).toMatchObject({ module, kinds: [], maxRecords: 0, records: [] });
    expect((await h.run(module, saveAnswers({}))).conflict).toEqual(first);
    const reset = await h.run(module, saveAnswers({}, first.answers.updatedAt));
    expect(reset.answers.payload).toEqual({ answers: {} });
    expect(h.events).toEqual(Array(2).fill({ action: 'assessment.write', module, result: 'succeeded' }));
    for (const action of [{ action: 'add', kind: 'ai_tool', payload: {} },
        { action: 'update', recordId: first.answers.recordId, archived: true, expectedUpdatedAt: first.answers.updatedAt, payload: {} }]) {
        expect(() => normaliseToolCommand(module, action)).toThrow(ToolRecordsError);
    }
});
test.each(['covered', 'potentially_exempt', 'unsure'])('AU accepts scope %s', scope => {
    expect(normaliseToolCommand('au_privacy', saveAnswers({ scope })).payload.answers.scope).toBe(scope);
});
test.each([
    ['au_privacy', { scope: 'yes' }], ['au_privacy', { app1: 'covered' }], ['au_privacy', { ipp3a: 'yes' }],
    ['au_privacy', { app14: 'no' }], ['nz_privacy', { scope: 'unsure' }], ['nz_privacy', { ipp3: 'partial' }],
    ['nz_privacy', { officer: 'other' }], ['nz_privacy', { ipp3a: ' yes' }], ['nz_privacy', { ipp1: { value: 'yes' } }],
    ['essential_eight_ml1', { 'ml1-os-find': 'partly' }], ['essential_eight_ml1', { 'ml1-backup-other': 'no' }]
])('%s rejects noncanonical answers on input and on read', async (module, answers) => {
    const command = saveAnswers(answers);
    expect(() => normaliseToolCommand(module, command)).toThrow(ToolRecordsError);
    const h = harness([row(1, { module, record_kind: 'answers', display_order: 0, payload: command.payload })]);
    await expect(h.run(module)).rejects.toMatchObject({ code: 'tool_records_unavailable', statusCode: 503 });
});

test('Essential Eight answers saved before the two-part questions were split still load', async () => {
    // The 29 question IDs of profile 2026-11-26.1. Every one is still published, so no saved row is stranded.
    const earlier = ['apps-find', 'apps-scan', 'apps-online', 'apps-staff', 'apps-retire', 'os-find', 'os-scan', 'os-online',
        'os-internal', 'os-retire', 'mfa-staff', 'mfa-other', 'mfa-customers', 'mfa-factors', 'admin-approve', 'admin-dedicated',
        'admin-online', 'admin-separate', 'app-control-allow', 'app-control-folders', 'macros-need', 'macros-internet',
        'macros-settings', 'browser-legacy', 'browser-block', 'browser-lock', 'backup-schedule', 'backup-protect', 'backup-restore'];
    const answers = Object.fromEntries(earlier.map((id, i) => ['ml1-' + id, ['yes', 'partial', 'no', 'unknown'][i % 4]]));
    const h = harness([row(1, { module: 'essential_eight_ml1', record_kind: 'answers', display_order: 0, payload: { answers } })]);
    expect((await h.run('essential_eight_ml1')).answers.payload).toEqual({ answers });
});

// #1417: NZ privacy registers keep the page's field rules and migration 0059's limits.
describe('NZ privacy registers', () => {
    const system = { name: ' Xero ', informationKinds: 'Payroll', people: 'Staff', source: 'direct', noticeOrException: '',
        storage: 'australia', storageCountry: '', overseasDisclosure: 'yes', disclosureBasis: 'IPP 12(1)(b) comparable safeguards',
        owner: 'Finance lead', reviewDate: '2027-03-01' };
    const request = { receivedOn: '2026-12-01', type: 'access', reference: 'PR-12', extensionDays: 0, extensionReason: '',
        status: 'open', closedOn: '' };
    const add = (kind, payload) => ({ action: 'add', kind, payload });

    test('map rows and request rows are saved in the page\'s normalised form', async () => {
        const h = harness();
        const first = await h.run('nz_privacy_register', add('privacy_system', system));
        expect(first.records[0]).toMatchObject({ kind: 'privacy_system', displayOrder: 1,
            payload: { ...system, name: 'Xero', noticeOrException: null, storageCountry: null } });
        const second = await h.run('nz_privacy_register', add('privacy_request', request));
        expect(second.records[1]).toMatchObject({ kind: 'privacy_request',
            payload: { ...request, extensionReason: null, closedOn: null } });
        expect(second.kinds).toEqual(['privacy_system', 'privacy_request']);
        expect(h.events).toEqual(Array(2).fill({ action: 'assessment.write', module: 'nz_privacy_register', result: 'succeeded' }));
    });

    test.each([
        ['a request under the map kind', add('privacy_system', request)],
        ['a map row under the request kind', add('privacy_request', system)],
        ['an extra field', add('privacy_system', { ...system, notes: 'x' })],
        ['a missing field', add('privacy_request', (({ closedOn, ...rest }) => rest)(request))],
        ['a line break', add('privacy_system', { ...system, people: 'Staff\nand contractors' })],
        ['a tab', add('privacy_request', { ...request, extensionDays: 5, extensionReason: 'Consultation\tneeded' })],
        ['an extension past 365 working days', add('privacy_request', { ...request, extensionDays: 366, extensionReason: 'Long' })],
        ['an extension with no reason', add('privacy_request', { ...request, extensionDays: 5 })],
        ['a named reference', add('privacy_request', { ...request, reference: 'Jane' })],
        ['a closed request with no date', add('privacy_request', { ...request, status: 'closed' })],
        ['overseas disclosure with no basis', add('privacy_system', { ...system, disclosureBasis: ' ' })],
        ['answers', { action: 'answers', expectedUpdatedAt: null, payload: { answers: {} } }]
    ])('%s is refused', (_, command) => {
        expect(() => normaliseToolCommand('nz_privacy_register', command)).toThrow(expect.objectContaining({ code: 'tool_records_invalid' }));
    });

    test('an update keeps the row\'s kind and can archive it', async () => {
        const h = harness();
        const { records: [saved] } = await h.run('nz_privacy_register', add('privacy_request', request));
        const update = (payload, archived = false) => ({ action: 'update', recordId: saved.recordId, expectedUpdatedAt: saved.updatedAt, payload, archived });
        await expect(h.run('nz_privacy_register', update(system))).rejects.toMatchObject({ code: 'tool_records_invalid' });
        const closed = { ...request, status: 'closed', closedOn: '2026-12-05' };
        const done = await h.run('nz_privacy_register', update(closed, true));
        expect(done.records[0]).toMatchObject({ archived: true, payload: { status: 'closed', closedOn: '2026-12-05' } });
    });

    test('a stored row whose fields do not match its kind fails closed', async () => {
        const h = harness([row(1, { module: 'nz_privacy_register', record_kind: 'privacy_system',
            payload: { ...request, extensionReason: null, closedOn: null } })]);
        await expect(h.run('nz_privacy_register')).rejects.toMatchObject({ code: 'tool_records_unavailable', statusCode: 503 });
    });
});

describe('staff records', () => {
    const pending = { staff: 'Staff-021', owner: 'IT manager', task: 'training', due: '2026-12-09', completed: null, version: null };
    const add = payload => ({ action: 'add', kind: 'staff_check', payload });
    test('onboarding tasks, training and versioned acknowledgements use only the six staff fields', async () => {
        const h = harness();
        for (const task of ['confirm_access', 'set_up_mfa', 'training', 'hand_over_files', 'remove_access', 'collect_equipment']) {
            await h.run('people', add({ ...pending, task }));
        }
        const payload = { ...pending, task: 'acknowledgement', version: 'Access-v2.1', completed: '2026-12-06' };
        await expect(h.run('people', add(payload))).rejects.toMatchObject({ statusCode: 400 });
        const saved = await h.run('people', { ...add(payload), confirmed: true });
        expect(saved.records).toHaveLength(7);
        expect(saved.records[6].payload).toEqual(payload);
        expect(h.events).toEqual(Array(7).fill({ action: 'assessment.write', module: 'people', result: 'succeeded' }));
    });
    test('rejects extra data, mismatched versions, invalid dates and future completion', async () => {
        const h = harness();
        for (const changes of [{ name: 'Example' }, { staff: 'Example' }, { owner: 'Example' }, { version: 'Code-v1' },
            { task: 'acknowledgement' }, { task: 'acknowledgement', version: 'Code' }, { due: '2026-02-29' },
            { completed: '2026-12-07' }, { completed: true }, { task: 'other' }]) {
            await expect(h.run('people', add({ ...pending, ...changes }))).rejects.toMatchObject({ statusCode: 400 });
        }
        await expect(h.run('people', { action: 'answers', expectedUpdatedAt: null, payload: pending })).rejects.toMatchObject({ statusCode: 400 });
        expect(h.rows()).toEqual([]);
    });
    test('retains the original staff reference, task, due date, version and completion', async () => {
        const h = harness();
        const payload = { ...pending, task: 'acknowledgement', version: 'Code-v2', completed: '2026-12-01' };
        const { records: [row] } = await h.run('people', { ...add(payload), confirmed: true });
        const update = { action: 'update', recordId: row.recordId, expectedUpdatedAt: row.updatedAt, archived: false, confirmed: true };
        for (const changes of [{ staff: 'Staff-1' }, { version: 'Code-v3' }, { due: '2026-12-10' }, { completed: '2026-12-02' }]) {
            await expect(h.run('people', { ...update, payload: { ...payload, ...changes } })).rejects.toMatchObject({ statusCode: 400 });
        }
        const { records: [archived] } = await h.run('people', { ...update, archived: true, payload });
        await expect(h.run('people', { ...update, expectedUpdatedAt: archived.updatedAt, payload })).rejects.toMatchObject({ statusCode: 400 });
        expect((await h.run('people')).records).toEqual([archived]);
    });
});
