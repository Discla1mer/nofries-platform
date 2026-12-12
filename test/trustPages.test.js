'use strict';

const { randomUUID } = require('node:crypto');
const { createTenantRequestContext } = require('../api/shared/appLifecycle/tenantRequestContext');
const { trustPages } = require('../api/shared/shareLinks/trustPages');
const { fixture, NOW, SUBJECT } = require('./fixtures/dashboardFixture');

const recipient = randomUUID() + ':' + randomUUID();
const other = randomUUID() + ':' + randomUUID();
const policyId = randomUUID();
const expiresAt = '2026-09-07T09:00:00.000Z';
const choose = { keys: ['cyber_security', 'nz_privacy'], policyId, expiresAt };
const preview = { action: 'preview', ...choose };
const read = { action: 'read' };

async function setup(role = 'admin') {
    const authority = fixture({ role });
    const context = await createTenantRequestContext({
        authenticate: async () => ({ authenticated: true, subjectKey: SUBJECT }),
        resolveScope: async () => authority.scope, clock: () => NOW, createRequestId: randomUUID
    }).resolve({});
    const scope = context.scope;
    const data = {
        now: NOW, binding: 'a'.repeat(64), current: true, pages: [], documents: [], requests: [], audit: [],
        result: { scope, key: 'cyber_security', state: 'done', date: NOW, headline: '72% in place', notes: 'internal' },
        policy: { scope, id: policyId, version: 1, approvedAt: NOW, title: 'Backups', body: 'Weekly restore check.',
            owner: 'internal', controls: ['internal'], approver: 'internal' }
    };
    async function transaction(actor, work) {
        const draft = JSON.parse(JSON.stringify(data));
        const page = id => draft.pages.find(p => p.id === id);
        const request = id => draft.requests.find(r => r.id === id);
        const result = await work({
            actor, authority, scope, organisationName: 'Example Ltd', authorityDigest: data.binding,
            now: () => data.now, current: () => data.current,
            audit(action) {
                if (data.failAudit) throw new Error('offline');
                draft.audit.push(action);
                if (data.end) data.end();
            },
            completed: key => key === 'cyber_security' ? data.result :
                { scope, key, state: 'done', date: NOW, headline: '6 of 9 practices in place', answers: ['internal'] },
            publishedPolicy: () => data.policy,
            insertPage(record, document) {
                if (page(record.id)) return false;
                draft.pages.push(record);
                if (document) draft.documents.push({ scope, pageId: record.id, document });
                return true;
            },
            document: pageId => draft.documents.find(row => row.pageId === pageId),
            pageByDigest: tokenHash => draft.pages.find(p => p.tokenHash === tokenHash),
            page, request, requesterLabel: () => 'Example reader',
            insertRequest(row) { draft.requests.push(row); return true; },
            approve(id, requestId, at) { request(requestId).approvedAt = at; return true; },
            withdrawRequest(id, requestId) { request(requestId).withdrawnAt = data.now; return true; },
            withdrawPage(id) { page(id).withdrawnAt = data.now; return true; }
        });
        Object.assign(data, { pages: draft.pages, documents: draft.documents, requests: draft.requests, audit: draft.audit });
        return result;
    }
    const service = trustPages({ withAdmin: (ctx, work) => transaction(ctx.identity.subjectKey, work),
        withVisitor: (hash, session, work) => transaction(session, work) });
    const admin = input => service.admin(context, input);
    async function prepare(input = preview) {
        const { pageId, issuedAt, review } = await admin(input);
        return { ...input, action: 'publish', pageId, issuedAt, review, confirmed: true };
    }
    async function issue(input) {
        const command = await prepare(input);
        const { pageId, token } = await admin(command);
        const visit = (action = read, actor = null) => service.visit(token, actor, action);
        return { pageId, token, visit, command };
    }
    async function asked() {
        const issued = await issue();
        const { requestId } = await issued.visit({ action: 'request' }, recipient);
        const request = { pageId: issued.pageId, requestId };
        const { issuedAt, review } = await admin({ action: 'reviewRequest', ...request });
        return { ...issued, request, document: { action: 'document', requestId },
            approve: { action: 'approve', ...request, confirmed: true, issuedAt, review } };
    }
    return { context, data, admin, service, prepare, issue, asked };
}

test('the approved public projection is exactly the preview, with no policy text, answers or internal fields', async () => {
    const { admin, data, issue, service } = await setup();
    const draft = await admin(preview);
    expect(data.pages).toHaveLength(0);
    expect(draft.document.body).toBe('Weekly restore check.');
    expect(JSON.stringify(draft)).not.toContain('internal');
    const { token, visit, command } = await issue();
    expect(JSON.stringify(data)).not.toContain(token);
    expect(JSON.stringify(data.pages)).not.toMatch(/Backups|Weekly/);
    data.result.headline = '65% in place';
    expect(await visit()).toEqual(draft.page);
    expect(JSON.stringify(await visit())).not.toMatch(/internal|Weekly|Backups|tenant|subject|policyId/);
    expect(await service.visit('a'.repeat(43), null, read)).toBeNull();
    expect(await visit({ action: 'read', fields: ['body'] })).toBeNull();
    data.result.headline = '72% in place';
    await expect(admin(command)).rejects.toThrow();
});

test('the document is optional and can never be requested from a summary alone', async () => {
    const { issue } = await setup();
    const { visit } = await issue({ ...preview, policyId: null });
    expect((await visit()).documentAvailable).toBe(false);
    expect(await visit({ action: 'request' }, recipient)).toBeNull();
});

test('only the exact reviewed policy is released to the named requester after confirmation', async () => {
    const { admin, asked, data } = await setup();
    const { document, visit, approve, request, pageId } = await asked();
    expect(await visit({ action: 'request' })).toBeNull();
    expect(await visit(document, recipient)).toBeNull();
    const decision = await admin({ action: 'reviewRequest', ...request });
    expect(decision.requester).toBe('Example reader');
    expect(JSON.stringify(decision)).not.toContain(recipient);
    await expect(admin({ ...approve, confirmed: false })).rejects.toThrow();
    data.policy.body = 'A newer revision';
    await admin(approve);
    await expect(admin(approve)).rejects.toThrow();
    expect(await visit(document)).toBeNull();
    expect(await visit(document, other)).toBeNull();
    expect(await visit(document, recipient)).toEqual({ title: 'Backups', version: 1,
        approvedAt: NOW, body: 'Weekly restore check.', expiresAt });
    await admin({ action: 'withdrawDocument', ...request });
    expect(await visit(document, recipient)).toBeNull();
    expect(await visit()).not.toBeNull();
    await admin({ action: 'withdraw', pageId });
    expect(await visit()).toBeNull();
});

test.each(['withdraw', 'expire', 'tenant', 'organisation', 'digest', 'extra', 'session', 'audit', 'late expiry'])(
    'both reads close after %s', async change => {
        const { data, admin, asked } = await setup();
        const { pageId, document, visit, approve } = await asked();
        await admin(approve);
        const record = data.pages[0];
        if (change === 'withdraw') await admin({ action: 'withdraw', pageId });
        if (change === 'expire') data.now = expiresAt;
        if (change === 'tenant') record.scope = { ...record.scope, tenantId: 'other' };
        if (change === 'organisation') record.scope = { ...record.scope, organisationId: 'elsewhere' };
        if (change === 'digest') record.contentHash = 'b'.repeat(64);
        if (change === 'extra') record.page.notes = 'internal';
        if (change === 'session') data.end = () => { data.current = false; };
        if (change === 'audit') data.failAudit = true;
        if (change === 'late expiry') data.end = () => { data.now = expiresAt; };
        expect(await visit(document, recipient)).toBeNull();
        expect(await visit()).toBeNull();
    });

test.each(['score', 'policy', 'session', 'old review', 'confirmation', 'audit', 'late denial'])(
    'publication is atomic and bound to review after a change to %s', async change => {
        const { admin, prepare, data } = await setup();
        const command = await prepare();
        if (change === 'score') data.result.headline = '65% in place';
        if (change === 'policy') data.policy.body = 'Updated text';
        if (change === 'session') data.binding = 'b'.repeat(64);
        if (change === 'old review') data.now = '2026-09-06T09:10:00.000Z';
        if (change === 'confirmation') command.confirmed = false;
        if (change === 'audit') data.failAudit = true;
        if (change === 'late denial') data.end = () => { data.current = false; };
        await expect(admin(command)).rejects.toThrow();
        expect(data.pages).toHaveLength(0);
    });

test('scopes, source status, selections and commands must be explicit', async () => {
    const { admin, data, service } = await setup();
    await expect(service.admin({}, preview)).rejects.toThrow();
    await expect((await setup('editor')).admin(preview)).rejects.toThrow();
    for (const keys of [[], ['unknown'], ['nz_privacy', 'nz_privacy']]) {
        await expect(admin({ ...preview, keys })).rejects.toThrow();
    }
    await expect(admin({ ...preview, body: 'Replacement' })).rejects.toThrow();
    data.policy.approvedAt = null;
    await expect(admin(preview)).rejects.toThrow();
    data.policy.approvedAt = NOW;
    data.policy.scope = { ...data.policy.scope, tenantId: 'elsewhere' };
    await expect(admin(preview)).rejects.toThrow();
    data.policy.scope = data.result.scope;
    data.result.state = 'draft';
    await expect(admin(preview)).rejects.toThrow();
    data.result.state = 'done';
    data.result.scope = { ...data.result.scope, organisationId: 'elsewhere' };
    await expect(admin(preview)).rejects.toThrow();
});

test('a page or document cannot be substituted between review, decision and disclosure', async () => {
    const { admin, asked, data, issue } = await setup();
    const { document, approve, visit } = await asked();
    data.documents[0].document.body = 'Changed';
    await expect(admin(approve)).rejects.toThrow();
    data.documents[0].document.body = 'Weekly restore check.';
    data.requests[0].subjectKey = other;
    await expect(admin(approve)).rejects.toThrow();
    data.requests[0].subjectKey = recipient;
    await admin(approve);
    const second = await issue();
    expect(await second.visit(document, recipient)).toBeNull();
    data.documents[0].scope = { ...data.documents[0].scope, organisationId: 'elsewhere' };
    expect(await visit(document, recipient)).toBeNull();
    expect(await visit()).not.toBeNull();
});

test('expiry during the audit rolls back a publish attempt', async () => {
    const { admin, prepare, data } = await setup();
    const command = await prepare();
    data.end = () => { data.now = expiresAt; };
    await expect(admin(command)).rejects.toThrow();
    expect(data.pages).toHaveLength(0);
});
