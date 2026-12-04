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
    const h = clientReturning({ schemaVersion: 1, current, draft: null });
    expect((await h.client.live({ view: 'current' })).current.assessmentId).toBe('assessment-1');
    expect(h.calls[0].url).toBe('/api/dashboard/ncsc/assessments?view=current');
    expect(h.calls[0].init.method).toBe('GET');
    expect((await clientReturning({ schemaVersion: 1, current: null, draft: null }).client.live({ view: 'current' })).current).toBeNull();
});

test('current: rejects an unsealed current, a sealed draft and extra fields', async () => {
    const unsealed = projectNcscDetail(await versions('assessment-1', 2));
    const sealedSummary = projectNcscSummary(await versions('assessment-2', 3));
    for (const body of [{ schemaVersion: 1, current: unsealed, draft: null },
        { schemaVersion: 1, current: null, draft: sealedSummary },
        { schemaVersion: 1, current: null, draft: null, extra: 1 }]) {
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
