'use strict';

// Organisation profile service (#608 step 2) against a scripted transaction.
// Native SQL, the row-level policy and the permission checks are covered in
// test/integration/organisationProfileHttpPostgres.js.
const { OrganisationProfileError, normaliseOrganisationProfile, organisationProfile, readProfileNames, READ_SQL, INSERT_SQL, UPDATE_SQL, NAMES_SQL, SIGN_UP_NAME_SQL, CHANGE_SQL } =
    require('../api/shared/organisationProfile/organisationProfileService');

const SUBJECT = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const context = () => ({ requestId: '33333333-3333-4333-8333-333333333333', resolvedAt: '2026-11-27T08:00:00.000Z',
    scope: { tenantId: 'tenant-a', organisationId: 'org-a' }, identity: { authenticated: true, subjectKey: SUBJECT } });
jest.mock('../api/shared/appLifecycle/tenantRequestContext', () => ({ requireTenantRequestContext: value => value }));

function harness(initial = null) {
    const NAMES = { display_name: null, board_name: null, board_role: null };
    let row = initial ? { ...NAMES, ...initial } : null;
    const calls = [], events = [], changes = [];
    const tx = {
        async query(sql, params) {
            calls.push(sql);
            if (sql === READ_SQL) return { rows: row ? [{ ...row }] : [] };
            if (sql === SIGN_UP_NAME_SQL) return { rows: [{ name: 'Harbour Workshop' }] };
            if (sql === CHANGE_SQL) { changes.push(params.slice(2, 6)); return { rowCount: 1 }; }
            if (sql === INSERT_SQL) {
                if (row) return { rowCount: 0 };
                row = { revision: 1, website: params[2], industry: params[3], region: params[4], size_band: params[5],
                    display_name: params[6], board_name: params[7], board_role: params[8], updated_at: new Date(params[9]) };
                return { rowCount: 1 };
            }
            if (sql === UPDATE_SQL) {
                if (!row || row.revision !== params[2]) return { rowCount: 0 };
                row = { revision: row.revision + 1, website: params[3], industry: params[4], region: params[5], size_band: params[6],
                    display_name: params[7], board_name: params[8], board_role: params[9], updated_at: new Date(params[10]) };
                return { rowCount: 1 };
            }
            throw new Error('unexpected SQL');
        }
    };
    const database = { withTenantTransaction: jest.fn(async (tenantId, work) => { expect(tenantId).toBe('tenant-a'); return work(tx); }) };
    const audit = { createEvent: jest.fn((ctx, action) => ({ action })), writeEvent: jest.fn(async event => { events.push(event); }) };
    const run = input => organisationProfile({ database, context: context(), clock: () => '2026-11-27T08:00:01.000Z', audit }, input);
    return { run, calls, events, changes, row: () => row };
}
const body = values => ({ expectedRevision: 0, website: '', industry: '', region: '', sizeBand: '', ...values });

test('an organisation with no profile reads as revision 0 with every field empty', async () => {
    const h = harness();
    const read = await h.run();
    expect(read).toMatchObject({ schemaVersion: 1, revision: 0, website: null, industry: null, region: null, sizeBand: null, updatedAt: null });
    // The closed lists travel with a read so the form offers exactly what is accepted.
    expect(read.choices.industries[0]).toEqual({ code: 'agriculture', label: 'Farming, forestry and fishing' });
    expect(read.choices.regions).toHaveLength(17); expect(read.choices.sizeBands).toHaveLength(6);
    // #922: the sign-up name comes with a read, so a cleared correction can show it again.
    expect(read.signUpName).toBe('Harbour Workshop');
    expect(h.events).toEqual([]);
});

test('the first save inserts revision 1 with a normalised website and writes one audit event', async () => {
    const h = harness();
    const saved = await h.run(body({ website: ' Example.CO.nz/about ', industry: 'retail', region: 'auckland', sizeBand: '6-20' }));
    expect(saved).toEqual({ schemaVersion: 1, revision: 1, website: 'https://example.co.nz/', industry: 'retail', region: 'auckland',
        sizeBand: '6-20', displayName: null, boardName: null, boardRole: null, updatedAt: '2026-11-27T08:00:01.000Z' });
    expect(h.calls.filter(sql => sql === INSERT_SQL)).toHaveLength(1);
    expect(h.events).toEqual([{ action: { action: 'organisation.manage', module: 'overview', result: 'succeeded' } }]);
});

test('an update needs the current revision; a stale one resolves to the current profile and writes nothing', async () => {
    const h = harness({ revision: 2, website: null, industry: 'retail', region: 'otago', size_band: null, updated_at: new Date('2026-11-01T00:00:00Z') });
    const updated = await h.run(body({ expectedRevision: 2, industry: 'health' }));
    expect(updated).toMatchObject({ revision: 3, industry: 'health', region: null });
    // A stale save resolves (so the transaction's final checks run) with the current profile.
    const stale = await h.run(body({ expectedRevision: 2, industry: 'education' }));
    expect(Object.keys(stale)).toEqual(['conflict']);
    expect(stale.conflict).toMatchObject({ revision: 3, industry: 'health' });
    expect(h.row()).toMatchObject({ revision: 3, industry: 'health' });
    expect(h.events).toHaveLength(1);
});

test('saving the same values again changes nothing and writes no audit event', async () => {
    const h = harness({ revision: 1, website: 'https://example.co.nz/', industry: 'retail', region: null, size_band: null, updated_at: new Date() });
    expect(await h.run(body({ expectedRevision: 1, website: 'example.co.nz', industry: 'retail' }))).toMatchObject({ revision: 1 });
    expect(h.calls.filter(sql => sql !== READ_SQL)).toEqual([]);
    expect(h.events).toEqual([]);
});

test.each([
    ['a missing key', { expectedRevision: 0, website: '', industry: '', region: '' }],
    ['an extra key', { ...body(), name: 'x' }],
    ['a negative revision', body({ expectedRevision: -1 })],
    ['a non-integer revision', body({ expectedRevision: '0' })],
    ['an unknown industry', body({ industry: 'mining' })],
    ['an unknown region', body({ region: 'mars' })],
    ['an unknown size', body({ sizeBand: '1000' })],
    ['a private website', body({ website: 'http://localhost/' })],
    ['an IP website', body({ website: 'https://10.0.0.1/' })],
    ['only some name fields', { ...body(), displayName: 'Kauri Ltd' }],
    ['a name with angle brackets', body({ displayName: '<b>Kauri</b>', boardName: '', boardRole: '' })],
    ['an organisation name over 200 characters', body({ displayName: 'x'.repeat(201), boardName: '', boardRole: '' })],
    ['a board name without a role', body({ displayName: '', boardName: 'Aroha Ngata', boardRole: '' })],
    ['a board role over 120 characters', body({ displayName: '', boardName: 'Aroha', boardRole: 'x'.repeat(121) })],
    ['a non-string name', body({ displayName: 7, boardName: '', boardRole: '' })],
    ['an array', []],
    ['null', null]
])('refuses %s before any database work', async (_label, input) => {
    expect(() => normaliseOrganisationProfile(input)).toThrow(expect.objectContaining({ code: 'organisation_profile_invalid', statusCode: 400 }));
    const h = harness();
    await expect(h.run(input)).rejects.toMatchObject({ code: 'organisation_profile_invalid' });
    expect(h.calls).toEqual([]);
});

test('a stored row that breaks the closed lists is unavailable, not shown', async () => {
    const h = harness({ revision: 1, website: null, industry: 'mining', region: null, size_band: null, updated_at: new Date() });
    await expect(h.run()).rejects.toMatchObject({ code: 'organisation_profile_unavailable', statusCode: 503 });
});

// #922: the organisation name and the board summary's name and role.
const named = values => body({ displayName: '', boardName: '', boardRole: '', ...values });

test('names are trimmed, saved with the profile and returned', async () => {
    const h = harness();
    const saved = await h.run(named({ displayName: '  Kauri Builders Limited ', boardName: ' Aroha Ngata', boardRole: 'Director ' }));
    expect(saved).toMatchObject({ revision: 1, displayName: 'Kauri Builders Limited', boardName: 'Aroha Ngata', boardRole: 'Director' });
    expect(h.events).toHaveLength(1);
    // Empty strings clear them again.
    const cleared = await h.run(named({ expectedRevision: 1 }));
    expect(cleared).toMatchObject({ revision: 2, displayName: null, boardName: null, boardRole: null });
    // Each changed name is kept with its previous value.
    expect(h.changes).toEqual([[1, 'display_name', null, 'Kauri Builders Limited'], [1, 'board_name', null, 'Aroha Ngata'],
        [1, 'board_role', null, 'Director'], [2, 'display_name', 'Kauri Builders Limited', null], [2, 'board_name', 'Aroha Ngata', null],
        [2, 'board_role', 'Director', null]]);
});

test('a form without the name fields keeps the saved names', async () => {
    const h = harness({ revision: 1, website: null, industry: null, region: null, size_band: null, display_name: 'Kauri Ltd',
        board_name: 'Aroha', board_role: 'Director', updated_at: new Date() });
    const saved = await h.run(body({ expectedRevision: 1, industry: 'retail' }));
    expect(saved).toMatchObject({ revision: 2, industry: 'retail', displayName: 'Kauri Ltd', boardName: 'Aroha', boardRole: 'Director' });
    expect(h.changes).toEqual([]);
    // Same names again with no other change is a no-op.
    expect(await h.run(named({ expectedRevision: 2, industry: 'retail', displayName: 'Kauri Ltd', boardName: 'Aroha', boardRole: 'Director' })))
        .toMatchObject({ revision: 2 });
    expect(h.events).toHaveLength(1);
});

test('readProfileNames returns nulls without a row, the names with one, and refuses a malformed row', async () => {
    const scope = { tenantId: 'tenant-a', organisationId: 'org-a' };
    const tx = rows => ({ query: jest.fn(async (sql, params) => { expect(sql).toBe(NAMES_SQL); expect(params).toEqual(['tenant-a', 'org-a']); return { rows }; }) });
    expect(await readProfileNames(tx([]), scope)).toEqual({ displayName: null, boardName: null, boardRole: null });
    expect(await readProfileNames(tx([{ display_name: 'Kauri Ltd', board_name: null, board_role: null }]), scope))
        .toEqual({ displayName: 'Kauri Ltd', boardName: null, boardRole: null });
    for (const bad of [{ display_name: ' Kauri', board_name: null, board_role: null }, { display_name: null, board_name: 'Aroha', board_role: null }]) {
        await expect(readProfileNames(tx([bad]), scope)).rejects.toBeInstanceOf(OrganisationProfileError);
    }
});
