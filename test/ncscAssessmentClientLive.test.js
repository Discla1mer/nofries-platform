'use strict';

// #948 live view: the browser client's current and history reads. The server
// side is covered natively in test/integration/ncscAssessmentPostgres.js.
const { createNcscQuestionnaireMetadata } = require('../api/shared/ncscQuestionnaireMetadata');
const { createClient } = require('../api/shared/protectedAssets/ncscAssessmentClient');
const { projectNcscDetail, projectNcscSummary } = require('../api/shared/ncscAssessmentService');
const { makeVersion, stableIntent } = require('../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { ncscFixture, createClock, createContext, createCommand, saveCommand, submitCommand } = require('./fixtures/ncscAssessmentFixture');

const metadata = createNcscQuestionnaireMetadata();
const [FIRST] = [...metadata.questions].map(q => q.id).sort();

async function versions(assessmentId, steps) {
    const fixture = ncscFixture(), clock = createClock(), context = await createContext(fixture.scope, clock);
    const commands = [createCommand(assessmentId, 'c-' + assessmentId), saveCommand(assessmentId, 0, 's-' + assessmentId), submitCommand(assessmentId, 1, 'u-' + assessmentId)];
    let version = null;
    for (const command of commands.slice(0, steps)) {
        clock.advance(1000);
        version = makeVersion(stableIntent(context, command), command.idempotencyKey, version, fixture.state.tenantAggregate, clock.now());
    }
    return version;
}
function clientReturning(body) {
    const calls = [];
    const client = createClient({ metadata, fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    } });
    return { client, calls };
}

test('current: GETs the live view and accepts a sealed current with no draft, or nothing at all', async () => {
    const current = projectNcscDetail(await versions('assessment-1', 3));
    const ages = Object.fromEntries(current.responses.map(row => [row.itemId, current.submission.submittedAt]));
    const h = clientReturning({ schemaVersion: 1, current, draft: null, answeredAt: ages });
    expect((await h.client.live({ view: 'current' })).current.assessmentId).toBe('assessment-1');
    expect(h.calls[0].url).toBe('/api/dashboard/ncsc/assessments?view=current');
    expect(h.calls[0].init.method).toBe('GET');
    expect((await clientReturning({ schemaVersion: 1, current: null, draft: null, answeredAt: null }).client.live({ view: 'current' })).current).toBeNull();
});

test('current: rejects an unsealed current, a sealed draft and extra fields', async () => {
    const unsealed = projectNcscDetail(await versions('assessment-1', 2));
    const sealedSummary = projectNcscSummary(await versions('assessment-2', 3));
    const sealed = projectNcscDetail(await versions('assessment-3', 3));
    const ages = Object.fromEntries(sealed.responses.map(row => [row.itemId, sealed.submission.submittedAt]));
    const [firstItem] = Object.keys(ages);
    for (const body of [{ schemaVersion: 1, current: unsealed, draft: null, answeredAt: null },
        { schemaVersion: 1, current: null, draft: sealedSummary, answeredAt: null },
        { schemaVersion: 1, current: null, draft: null, answeredAt: null, extra: 1 },
        { schemaVersion: 1, current: null, draft: null },
        { schemaVersion: 1, current: null, draft: null, answeredAt: {} },
        { schemaVersion: 1, current: sealed, draft: null, answeredAt: null },
        { schemaVersion: 1, current: sealed, draft: null, answeredAt: { ...ages, extra: sealed.submission.submittedAt } },
        { schemaVersion: 1, current: sealed, draft: null, answeredAt: { ...ages, [firstItem]: 'yesterday' } }]) {
        await expect(clientReturning(body).client.live({ view: 'current' })).rejects.toMatchObject({ code: 'ncsc_unavailable' });
    }
});

test('history: GETs a page from an optional link and checks the chain runs newest first', async () => {
    const change = (id, from, at) => ({ assessmentId: id, supersedesAssessmentId: from, changedAt: at, byYou: true,
        answers: [{ itemId: FIRST, from: 'yes', to: 'no' }] });
    const good = { schemaVersion: 1, more: false, changes: [change('a3', 'a2', '2026-12-04T10:00:00.000Z'), change('a2', 'a1', '2026-12-03T10:00:00.000Z')] };
    const h = clientReturning(good);
    expect((await h.client.live({ view: 'history', before: 'a3' })).changes).toHaveLength(2);
    expect(h.calls[0].url).toBe('/api/dashboard/ncsc/assessments?view=history&before=a3');
    const broken = { ...good, changes: [change('a3', 'a2', '2026-12-04T10:00:00.000Z'), change('a9', 'a1', '2026-12-03T10:00:00.000Z')] };
    await expect(clientReturning(broken).client.live({ view: 'history' })).rejects.toMatchObject({ code: 'ncsc_unavailable' });
    const backwards = { ...good, changes: [change('a3', 'a2', '2026-12-01T10:00:00.000Z'), change('a2', 'a1', '2026-12-03T10:00:00.000Z')] };
    await expect(clientReturning(backwards).client.live({ view: 'history' })).rejects.toMatchObject({ code: 'ncsc_unavailable' });
});

test.each([{ view: 'current', before: 'a1' }, { view: 'everything' }, { view: 'history', before: 'bad id' }, { view: 'history', limit: 5 }])(
    'refuses %p before any request', async input => {
        const h = clientReturning({});
        await expect(h.client.live(input)).rejects.toMatchObject({ code: 'ncsc_input_invalid' });
        expect(h.calls).toHaveLength(0);
    });

test('#948 extras trend: GETs the daily points and checks they are ordered score ranges', async () => {
    const point = (id, at, lower, upper) => ({ assessmentId: id, at, lower, upper });
    const good = { schemaVersion: 1, points: [point('a1', '2026-12-03T10:00:00.000Z', 40.5, 48.2), point('a2', '2026-12-04T10:00:00.000Z', 52, 61)] };
    const h = clientReturning(good);
    expect((await h.client.live({ view: 'trend' })).points).toHaveLength(2);
    expect(h.calls[0].url).toBe('/api/dashboard/ncsc/assessments?view=trend');
    expect(h.calls[0].init.method).toBe('GET');
    await expect(h.client.live({ view: 'trend', before: 'a1' })).rejects.toBeTruthy();
    for (const points of [[good.points[1], good.points[0]], [point('a1', '2026-12-03T10:00:00.000Z', 60, 50)],
        [point('a1', '2026-12-03T10:00:00.000Z', -1, 50)], [point('a1', '2026-12-03T10:00:00.000Z', '40', 50)],
        [{ ...good.points[0], extra: 1 }], Array.from({ length: 31 }, (_, index) => point('a' + index, new Date(Date.UTC(2026, 0, index + 1)).toISOString(), 1, 2))]) {
        await expect(clientReturning({ schemaVersion: 1, points }).client.live({ view: 'trend' })).rejects.toMatchObject({ code: 'ncsc_unavailable' });
    }
});

test('#948 extras confirm: POSTs sorted unique answers to the assessment and checks the receipt echoes them', async () => {
    const receipt = { schemaVersion: 1, action: 'confirm', assessmentId: 'a2', confirmedAt: '2026-12-05T08:00:00.000Z', itemIds: ['q1', 'q2'] };
    const h = clientReturning(receipt);
    expect(await h.client.confirm('a2', { itemIds: ['q2', 'q1'] })).toEqual(receipt);
    expect(h.calls[0].url).toBe('/api/dashboard/ncsc/assessments/a2/confirm');
    expect(h.calls[0].init.method).toBe('POST');
    expect(JSON.parse(h.calls[0].init.body)).toEqual({ schemaVersion: 1, itemIds: ['q1', 'q2'] });
    for (const input of [{ itemIds: [] }, { itemIds: ['q1', 'q1'] }, { itemIds: ['../q'] }, { itemIds: 'q1' }, { itemIds: ['q1'], extra: 1 }]) {
        await expect(h.client.confirm('a2', input)).rejects.toBeTruthy();
    }
    for (const body of [{ ...receipt, assessmentId: 'a1' }, { ...receipt, itemIds: ['q1'] }, { ...receipt, action: 'amend' }, { ...receipt, confirmedAt: 'now' }]) {
        await expect(clientReturning(body).client.confirm('a2', { itemIds: ['q1', 'q2'] })).rejects.toMatchObject({ code: 'ncsc_unavailable' });
    }
});
