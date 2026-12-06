'use strict';

// #948 live assessment: the browser client's amend call. The server side is
// covered in test/ncscAssessmentHandlers.test.js and natively in
// test/integration/ncscAssessmentPostgres.js.
const { createNcscQuestionnaireMetadata } = require('../api/shared/ncscQuestionnaireMetadata');
const { createClient } = require('../api/shared/protectedAssets/ncscAssessmentClient');
const { projectNcscDetail } = require('../api/shared/ncscAssessmentService');
const { makeVersion, stableIntent } = require('../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { ncscFixture, createClock, createContext, createCommand, saveCommand, submitCommand, allResponses } = require('./fixtures/ncscAssessmentFixture');

const metadata = createNcscQuestionnaireMetadata();
const FIRST = [...metadata.questions].map(q => q.id).sort()[0];

async function sealed(assessmentId, responses) {
    const fixture = ncscFixture(), clock = createClock(), context = await createContext(fixture.scope, clock);
    let version = null;
    for (const command of [createCommand(assessmentId, 'c-' + assessmentId), saveCommand(assessmentId, 0, 's-' + assessmentId, responses),
        submitCommand(assessmentId, 1, 'u-' + assessmentId)]) {
        version = makeVersion(stableIntent(context, command), command.idempotencyKey, version, fixture.state.tenantAggregate, clock.now());
    }
    return projectNcscDetail(version);
}
function changed() { return allResponses().map(row => row.itemId === FIRST ? { ...row, optionId: 'no' } : row); }
function clientReturning(body, status = 200) {
    const calls = [];
    const client = createClient({ metadata, fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    } });
    return { client, calls };
}
const input = () => ({ assessmentId: 'assessment-2', idempotencyKey: 'amend-1', expectedRevision: 2,
    responses: [{ itemId: FIRST, optionId: 'no', rationale: null }] });

test('posts the change to the superseded assessment and accepts its sealed successor', async () => {
    const assessment = await sealed('assessment-2', changed());
    const h = clientReturning({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'assessment-1', assessment });
    const result = await h.client.amend('assessment-1', input());
    expect(result.assessment.assessmentId).toBe('assessment-2');
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].url).toBe('/api/dashboard/ncsc/assessments/assessment-1/amend');
    expect(h.calls[0].init.method).toBe('POST');
    expect(JSON.parse(h.calls[0].init.body)).toEqual({ assessmentId: 'assessment-2', idempotencyKey: 'amend-1', expectedRevision: 2,
        payload: { responses: [{ itemId: FIRST, optionId: 'no', rationale: null }] } });
});

test('rejects a successor that does not carry the change, names another source or is not sealed', async () => {
    const unchanged = await sealed('assessment-2', allResponses());
    for (const body of [
        { schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'assessment-1', assessment: unchanged },
        { schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'assessment-9', assessment: await sealed('assessment-2', changed()) },
        { schemaVersion: 1, action: 'submit', supersedesAssessmentId: 'assessment-1', assessment: await sealed('assessment-2', changed()) }]) {
        await expect(clientReturning(body).client.amend('assessment-1', input())).rejects.toMatchObject({ code: 'ncsc_unavailable' });
    }
});

test('passes server conflicts through so the dashboard can re-read the current assessment', async () => {
    await expect(clientReturning({ code: 'ncsc_state_conflict' }, 409).client.amend('assessment-1', input()))
        .rejects.toMatchObject({ code: 'ncsc_state_conflict', statusCode: 409 });
});

test.each([
    ['a cleared answer', value => { value.responses[0].optionId = null; }],
    ['an unknown question', value => { value.responses[0].itemId = 'NF-UNKNOWN-Q1'; }],
    ['the same assessment', value => { value.assessmentId = 'assessment-1'; }],
    ['a long key', value => { value.idempotencyKey = 'k'.repeat(101); }],
    ['no changes', value => { value.responses = []; }],
    ['a duplicate question', value => { value.responses.push({ ...value.responses[0] }); }],
    ['an extra field', value => { value.extra = true; }]
])('refuses %s before any request', async (_name, change) => {
    const h = clientReturning({});
    const value = input(); change(value);
    await expect(h.client.amend('assessment-1', value)).rejects.toMatchObject({ code: 'ncsc_input_invalid' });
    expect(h.calls).toHaveLength(0);
});

// #1163: a scope change goes alone (no answers) and must come back with that scope.
test('a scope change posts no answers and accepts a sealed or draft successor with the new scope only', async () => {
    const sealedSuccessor = await sealed('assessment-2', allResponses());
    const scopePopulation = { description: sealedSuccessor.scopePopulation.description };
    const scoped = { ...input(), responses: [], scopePopulation };
    const h = clientReturning({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'assessment-1', assessment: sealedSuccessor });
    await h.client.amend('assessment-1', scoped);
    expect(JSON.parse(h.calls[0].init.body).payload).toEqual({ responses: [], scopePopulation });
    const fixture = ncscFixture(), clock = createClock(), context = await createContext(fixture.scope, clock);
    const command = createCommand('assessment-2', 'c-draft');
    const draft = projectNcscDetail(makeVersion(stableIntent(context, command), command.idempotencyKey, null, fixture.state.tenantAggregate, clock.now()));
    expect((await clientReturning({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'assessment-1', assessment: draft })
        .client.amend('assessment-1', { ...scoped, scopePopulation: { description: draft.scopePopulation.description } })).assessment.status).toBe('created');
    // Another scope, a draft for an answer change, or no answers and no scope are refused.
    await expect(clientReturning({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'assessment-1', assessment: sealedSuccessor })
        .client.amend('assessment-1', { ...scoped, scopePopulation: { description: 'Something else.' } })).rejects.toMatchObject({ code: 'ncsc_unavailable' });
    await expect(clientReturning({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: 'assessment-1', assessment: draft })
        .client.amend('assessment-1', input())).rejects.toMatchObject({ code: 'ncsc_unavailable' });
    await expect(clientReturning({}).client.amend('assessment-1', { ...input(), responses: [] })).rejects.toBeTruthy();
});
