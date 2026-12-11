'use strict';

const request = require('supertest');
const { createProductionApplication } = require('../../lib/productionApplication');
const { customerProductionHarness } = require('../helpers/customerProductionHarness');

module.exports = ({ resourceSetup, NCSC_SUBJECT, nextId, identity, owner, atJsonResponse }) => {
    const nist = { id: 'nf-nist-csf-2-0-core', version: '2026-09-08.1', answer: 'yes', count: 106 };
    const iso = { id: 'nf-iso-27001-2022-readiness', version: '2026-11-19.1', answer: 'in_place', count: 116 };
    async function setup({ id, version }, liveAssessment = false) {
        const ref = { profileId: id, profileVersion: version };
        const base = '/api/dashboard/frameworks/' + id + '/' + version + '/assessments';
        const tenant = NCSC_SUBJECT.split(':')[0], principal = { ...identity(), identityTenantId: tenant,
            oid: NCSC_SUBJECT.split(':')[1], issuer: `https://login.microsoftonline.com/${tenant}/v2.0`, audience: nextId() };
        const f = await resourceSetup({ productionIdentity: principal, exampleOptions: { profileRefs: [ref] }, initialTime: '2026-11-19T00:01:00.000Z' });
        const h = customerProductionHarness({ pool: f.restrictedPool, identity: principal, instanceId: f.instanceId,
            restoreEpoch: f.state.restoreEpoch, now: Date.parse(f.state.now),
            applicationFactory: (env, deps) => createProductionApplication({ ...env, NOFRIES_PAID_FRAMEWORKS_ENABLED: 'true',
                ...(liveAssessment ? { NOFRIES_LIVE_ASSESSMENT_ENABLED: 'true' } : {}) }, deps) });
        const user = h.addUser({ ...f.scope, bindingId: f.publication.binding.bindingId });
        const login = await h.login(user);
        expect((await h.consent(login.cookie)).response.status).toBe(200);
        const startSession = await h.sameOrigin(request(h.app).post('/api/dashboard/session')).set('Cookie', login.cookie).send({ operationId: nextId() });
        expect(startSession.status).toBe(200);
        const session = await request(h.app).get('/api/dashboard/session').set('Cookie', login.cookie);
        const header = 'X-NoFries-Dashboard-Generation', gen = session.body.generation;
        const get = path => request(h.app).get(path).set('Cookie', login.cookie).set(header, gen);
        const post = (path, body) => h.sameOrigin(request(h.app).post(path)).set('Cookie', login.cookie).set(header, gen).send(body);
        return { f, h, login, base, header, get, post, expiresAt: Date.parse(session.body.expiresAt) };
    }
    test.each([nist, iso])('paid assessment HTTP lifecycle and isolation for $id', async profile => {
        const { id, version, answer, count } = profile;
        const { f, h, login, base, header, get, post } = await setup(profile);
        // The source-only ISO-2 PR is independently deployable in either order.
        if (id === iso.id && !require('node:fs').existsSync(require('node:path').join(__dirname,
            '../../api/shared/assessmentEngine/iso27001FrameworkProfile.js'))) {
            await get(base).expect(404);
            await post(base, { assessmentId: 'missing', expectedRevision: null, idempotencyKey: 'start',
                payload: { scopePopulation: { description: 'Synthetic office' } } }).expect(404);
            expect((await owner().query('SELECT 1 FROM nofries.dashboard_framework_revisions WHERE tenant_id=$1', [f.scope.tenantId])).rows).toEqual([]);
            return;
        }
        const collection = await get(base).expect(200);
        expect(collection.body.assessments).toEqual([]);
        const publication = collection.body.publication;
        expect(publication.profile.id).toBe(id);
        expect(publication.questions).toHaveLength(count);
        const start = { assessmentId: 'example', expectedRevision: null, idempotencyKey: 'start', payload: { scopePopulation: { description: 'Synthetic office' } } };
        expect((await post(base, start).expect(200)).body.assessment).toMatchObject({ status: 'created', revision: 0 });
        await post(base + '/example/submit', { expectedRevision: 0, idempotencyKey: 'early', payload: {} }).expect(409);
        const excluded = publication.questions.find(q => q.responseOptionIds.includes('not_applicable')).id;
        const responses = publication.questions.map(({ id: itemId }) => ({ itemId, optionId: itemId === excluded ? 'not_applicable' : answer,
            rationale: itemId === excluded ? { text: 'Outside this synthetic scope' } : null }));
        const save = { expectedRevision: 0, idempotencyKey: 'save', payload: { responses } };
        const saved = (await post(base + '/example/save', save).expect(200)).body;
        expect(saved.assessment.responses).toEqual(expect.arrayContaining(responses.filter(row => row.rationale)));
        expect((await post(base + '/example/save', save).expect(200)).body).toEqual(saved);
        await post(base + '/example/save', { ...save, payload: { responses: responses.slice(1) } }).expect(409);
        await f.mutateFlags({ cyber_security: false });
        await get(base + '/example').expect(403);
        await post(base + '/example/save', save).expect(403);
        await f.mutateFlags({ cyber_security: true });
        expect((await get(base + '/example').expect(200)).body).toEqual(saved);
        const runsBefore = (await owner().query("SELECT payload#>>'{counters,assessment_runs}' AS count FROM nofries.dashboard_usage WHERE tenant_id=$1", [f.scope.tenantId])).rows;
        const submit = { expectedRevision: 1, idempotencyKey: 'submit', payload: {} };
        const sealed = (await post(base + '/example/submit', submit).expect(200)).body;
        expect(sealed.assessment.submission).toEqual({ revision: 2, submittedAt: expect.any(String), responseSetSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
        expect((await get(base + '/example').expect(200)).body).toEqual(sealed);
        expect((await post(base + '/example/submit', submit).expect(200)).body).toEqual(sealed);
        await post(base + '/example/save', { ...save, expectedRevision: 2, idempotencyKey: 'sealed' }).expect(409);
        const listed = (await get(base).expect(200)).body;
        expect(listed.assessments).toEqual([{ assessmentId: 'example', status: 'submitted', revision: 2, updatedAt: f.state.now }]);
        await get(base.replace(version, 'unknown')).expect(404);
        await request(h.app).get(base).set('Cookie', login.cookie).set(header, 'a'.repeat(64)).expect(403);
        // #1545: a paid submit leaves the starter grant's assessment_runs alone.
        expect((await owner().query("SELECT payload#>>'{counters,assessment_runs}' AS count FROM nofries.dashboard_usage WHERE tenant_id=$1", [f.scope.tenantId])).rows).toEqual(runsBefore);
        const operations = await owner().query("SELECT payload->>'action' AS action FROM nofries.dashboard_runtime_audit WHERE tenant_id=$1 AND event_type='dashboard.operation'", [f.scope.tenantId]);
        expect(operations.rows.filter(e => e.action === 'assessment.write')).toHaveLength(3);
        // #1545: the daily paid submission cap answers framework_quota_exceeded once reached.
        const { SUBMISSIONS_PER_DAY } = require('../../api/shared/assessmentLifecycle/paidAssessments');
        // Copies of the sealed 'example' revision stand in for earlier submissions today.
        await owner().query(`INSERT INTO nofries.dashboard_framework_revisions (tenant_id,organisation_id,profile_id,profile_version,
                assessment_id,revision,idempotency_key,intent_sha256,record_sha256,record)
            SELECT tenant_id,organisation_id,profile_id,profile_version,'cap-'||n,revision,'cap',intent_sha256,record_sha256,
                jsonb_set(record,'{state,assessmentId}',to_jsonb('cap-'||n))
            FROM nofries.dashboard_framework_revisions, generate_series(1,$5::integer - 1) AS n
            WHERE tenant_id=$1 AND organisation_id=$2 AND profile_id=$3 AND profile_version=$4 AND assessment_id='example' AND revision=2`,
        [f.scope.tenantId, f.scope.organisationId, id, version, SUBMISSIONS_PER_DAY]);
        await post(base, { ...start, assessmentId: 'over' }).expect(200);
        await post(base + '/over/save', save).expect(200);
        const refused = await post(base + '/over/submit', submit).expect(409);
        expect(refused.body.code).toBe('framework_quota_exceeded');
        const other = await f.addResource({ tenantId: f.scope.tenantId + '-other', organisationId: f.scope.organisationId });
        const switched = await f.repository.selectBinding(f.request(f.seed), { operationId: nextId(),
            bindingId: other.publication.binding.bindingId, expectedGeneration: f.selected.record.generationToken });
        const { facade } = await f.bindResource({ generation: switched.record.generationToken, overrides: { paidFrameworksEnabled: true } });
        const route = { profileId: id, version, assessmentId: null };
        expect((await facade.paid(route, undefined, null)).assessments).toEqual([]);
        const next = await f.bindResource({ generation: switched.record.generationToken, overrides: { paidFrameworksEnabled: true } });
        await expect(next.facade.paid({ ...route, assessmentId: 'example' }, undefined, null)).rejects.toMatchObject({ code: 'framework_not_found' });
    });
    test('#948 paid live assessment: amend seals a successor, the live view follows it, and flag off hides both', async () => {
        const { base, get, post } = await setup(nist, true);
        const publication = (await get(base).expect(200)).body.publication;
        const [first, second] = publication.questions.map(q => q.id);
        await post(base, { assessmentId: 'live-a', expectedRevision: null, idempotencyKey: 'start', payload: { scopePopulation: { description: 'Synthetic office' } } }).expect(200);
        await post(base + '/live-a/save', { expectedRevision: 0, idempotencyKey: 'save', payload: {
            responses: publication.questions.map(q => ({ itemId: q.id, optionId: 'yes', rationale: null })) } }).expect(200);
        expect((await get(base + '?view=current').expect(200)).body).toMatchObject({ current: null, draft: { assessmentId: 'live-a', status: 'in-progress' } });
        await post(base + '/live-a/submit', { expectedRevision: 1, idempotencyKey: 'submit', payload: {} }).expect(200);
        const amend = { assessmentId: 'live-b', expectedRevision: 2, idempotencyKey: 'amend-1', payload: { responses: [{ itemId: first, optionId: 'no', rationale: null }] } };
        const amended = (await post(base + '/live-a/amend', amend).expect(200)).body;
        expect(amended).toMatchObject({ action: 'amend', supersedesAssessmentId: 'live-a', assessment: { assessmentId: 'live-b', status: 'submitted', revision: 2,
            scopePopulation: { description: 'Synthetic office' } } });
        expect(amended.assessment.responses.find(row => row.itemId === first).optionId).toBe('no');
        expect(amended.assessment.responses.find(row => row.itemId === second).optionId).toBe('yes');
        expect((await post(base + '/live-a/amend', amend).expect(200)).body).toEqual(amended);
        await post(base + '/live-a/amend', { ...amend, assessmentId: 'live-fork', idempotencyKey: 'fork' }).expect(409);
        await post(base + '/live-b/amend', { ...amend, assessmentId: 'live-c', idempotencyKey: 'same', payload: { responses: [{ itemId: first, optionId: 'no', rationale: null }] } }).expect(400);
        const liveNow = (await get(base + '?view=current').expect(200)).body;
        expect(liveNow).toMatchObject({ current: { assessmentId: 'live-b' }, draft: null });
        // NIST carries the NCSC question links for suggestions, or null without the v2 question crosswalk.
        expect(Object.hasOwn(liveNow, 'ncscLinks')).toBe(true);
        if (liveNow.ncscLinks !== null) {
            expect(liveNow.ncscLinks.links.length).toBeGreaterThan(0);
            for (const row of liveNow.ncscLinks.links) {
                expect(publication.questions.some(q => q.id === row.itemId)).toBe(true);
                expect(row.relationship).not.toBe('no_match');
            }
        }
        const history = (await get(base + '?view=history').expect(200)).body;
        expect(history).toEqual({ schemaVersion: 1, more: false, changes: [{ assessmentId: 'live-b', supersedesAssessmentId: 'live-a',
            changedAt: expect.any(String), byYou: true, answers: [{ itemId: first, from: 'yes', to: 'no' }] }] });
        expect((await get(base + '?view=history&before=live-b').expect(200)).body.changes.map(row => row.assessmentId)).toEqual(['live-b']);
        await get(base + '?view=history&before=unknown').expect(404);
        await get(base + '?view=current&before=live-b').expect(400);
        // #948 extras: answer age and Still true. The first seal dates every answer;
        // the amend's change and a confirmation make theirs newer.
        const sealedAt = (await get(base + '/live-a').expect(200)).body.assessment.submission.submittedAt;
        const ages = liveNow.answeredAt;
        expect(Object.keys(ages).sort()).toEqual(publication.questions.map(q => q.id).sort());
        expect(Date.parse(ages[first])).toBeGreaterThan(Date.parse(sealedAt));
        expect(ages[second]).toBe(sealedAt);
        const confirmed = (await post(base + '/live-b/confirm', { schemaVersion: 1, itemIds: [second] }).expect(200)).body;
        expect(confirmed).toEqual({ schemaVersion: 1, action: 'confirm', assessmentId: 'live-b', confirmedAt: expect.any(String), itemIds: [second] });
        expect((await get(base + '?view=current').expect(200)).body.answeredAt[second]).toBe(confirmed.confirmedAt);
        await post(base + '/live-a/confirm', { schemaVersion: 1, itemIds: [second] }).expect(409);
        await post(base + '/live-b/confirm', { schemaVersion: 1, itemIds: ['not-a-question'] }).expect(400);
        await post(base + '/live-b/confirm', { schemaVersion: 1, itemIds: [] }).expect(400);
        await post(base + '/live-b/confirm', { itemIds: [second] }).expect(400);
        await get(base + '?view=trend').expect(400);
        const events = (await owner().query("SELECT item_id, kind FROM nofries.dashboard_answer_events WHERE module_id=$1 ORDER BY kind", [nist.id])).rows;
        expect(events).toEqual(expect.arrayContaining([{ item_id: first, kind: 'changed' }, { item_id: second, kind: 'confirmed' }]));
        const off = await setup(nist);
        await off.get(off.base + '?view=current').expect(400);
        await off.post(off.base + '/live-a/amend', amend).expect(404);
        await off.post(off.base + '/live-b/confirm', { schemaVersion: 1, itemIds: [second] }).expect(404);
    });
    test.each(['collection', 'detail', 'save', 'save replay'])('paid %s withholds the JSON body at session expiry', async mode => {
        const { f, h, base, get, post, expiresAt } = await setup(nist);
        const publication = (await get(base).expect(200)).body.publication;
        const detail = base + '/private-example';
        const start = { assessmentId: 'private-example', expectedRevision: null, idempotencyKey: 'start',
            payload: { scopePopulation: { description: 'Synthetic private scope' } } };
        await post(base, start).expect(200);
        const save = { expectedRevision: 0, idempotencyKey: 'save', payload: {
            responses: [{ itemId: publication.questions[0].id, optionId: 'yes', rationale: null }] } };
        if (mode === 'save replay') await post(detail + '/save', save).expect(200);
        // Begin inside the actual selected session, then expire it within the request budget.
        h.state.now = expiresAt - 100;
        let sampled = false;
        atJsonResponse(() => { sampled = true; h.state.now = expiresAt; });
        try {
            const response = await (mode === 'collection' ? get(base) : mode === 'detail' ? get(detail) : post(detail + '/save', save));
            expect(sampled).toBe(true);
            expect(response.status).toBe(403);
            expect(response.body).toEqual({ code: 'framework_access_denied' });
        } finally { atJsonResponse(null); }
        const revisions = await owner().query('SELECT revision FROM nofries.dashboard_framework_revisions WHERE tenant_id=$1 AND organisation_id=$2 ORDER BY revision',
            [f.scope.tenantId, f.scope.organisationId]);
        expect(revisions.rows.map(row => row.revision)).toEqual(mode.startsWith('save') ? [0, 1] : [0]);
    });
    test.each([{ grants: undefined }, { grants: [{ profileId: nist.id, profileVersion: 'other' }] }])('paid assessment refuses an absent exact active grant (%j)', async ({ grants }) => {
        const f = await resourceSetup({ exampleOptions: { profileRefs: grants } });
        const { facade } = await f.bindResource({ overrides: { paidFrameworksEnabled: true } });
        await expect(facade.paid({ profileId: nist.id, version: nist.version, assessmentId: null }, undefined, null)).rejects.toMatchObject({ code: 'framework_access_denied' });
    });
};
