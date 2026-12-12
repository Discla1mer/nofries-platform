'use strict';

const http = require('supertest');
const { auditorRequestView } = require('../api/shared/auditor/requestView');
const { auditorFixture, AUDITOR } = require('./fixtures/auditorViewFixture');
const { SUBJECT, NOW, clone } = require('./fixtures/ncscAssessmentFixture');
const { resolvePortalPermission, PERMISSIONS } = require('../api/shared/appLifecycle/portalPermissions');
const { NCSC_V2_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');

const path = '/api/auditor/requests';
function app(host) {
    return async (req, res) => {
        req.originalUrl = req.url;
        const result = await auditorRequestView(req, host);
        res.writeHead(result.status, result.headers); res.end(result.body);
    };
}
const read = fixture => http(app(fixture.host)).get(path);
const closed = response => {
    expect(response.status).toBe(404);
    expect(response.text).toBe('This review is unavailable.');
    expect(response.headers['cache-control']).toContain('no-store');
};

test('one named subject reads only the current list and has no dashboard permissions', async () => {
    const f = auditorFixture();
    const { assignment, authority } = f.snapshot;
    for (const [permission, modules] of Object.entries(PERMISSIONS)) {
        for (const module of modules) expect(() => resolvePortalPermission(authority.membershipState, authority.tenantAggregate,
            { ...f.session.scope, subjectKey: AUDITOR, permission, module }, null, NOW)).toThrow();
    }
    const res = await read(f);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toMatch(/private.*no-store/);
    expect(res.headers['content-security-policy']).toMatch(/default-src 'none'.*form-action 'none'/);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-robots-tag']).toContain('noindex');
    expect(res.text).toContain('Harbour Workshop (synthetic)');
    expect(res.text).toContain('NCSC Cyber Security Framework');
    expect(res.text).toContain('<dt>Risk Management</dt><dd>Requested</dd>');
    for (const status of ['Supplied', 'Follow-up needed', 'Closed']) expect(res.text).toContain('<dd>' + status + '</dd>');
    expect(res.text).not.toMatch(/<script|<form|<button|<a |synthetic-product|private-order|NF-NCSC|\/api\/share|\/dashboard|%/);
    for (const hidden of [AUDITOR, SUBJECT, assignment.assignmentId, assignment.tenantId, assignment.organisationId,
        f.snapshot.session.sessionSha256, f.snapshot.session.generationToken]) {
        expect(res.text).not.toContain(hidden);
    }
    f.snapshot.list.revision++;
    f.snapshot.list.requests = [];
    expect((await read(f)).text).toContain('no requests for you yet');
    expect(f.audits.map(a => a.revision)).toEqual([4, 5]);
    expect(f.audits[0].requestId).not.toBe(f.audits[1].requestId);
});

test('a superseded NCSC entitlement covers its replacement only with exact assignment and list pins', async () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, NOFRIES_NCSC_PROFILE_V2: 'true' });
    try {
        const f = auditorFixture();
        const { authority, assignment, list } = f.snapshot;
        const { profileRef, profile } = NCSC_V2_CONTEXT;
        const previous = '2026-11-18.1';
        authority.entitlementState.grants.find(g => g.grantId === 'synthetic-product').frameworks[0].version = previous;
        authority.flags.frameworks[0].version = previous;
        assignment.profileRef = profileRef;
        list.profileRef = profileRef;
        list.requests = [{ controlId: profile.controls[0].id, status: 'requested' }];
        expect((await read(f)).status).toBe(200);
        list.profileRef = { ...profileRef, profileVersion: previous };
        closed(await read(f));
        list.profileRef = profileRef;
        assignment.profileRef = { ...profileRef, profileVersion: previous };
        closed(await read(f));
        assignment.profileRef = profileRef;
        process.env.NOFRIES_NCSC_PROFILE_V2 = 'false';
        closed(await read(f));
        expect(f.audits).toHaveLength(1);
    } finally { env.restore(); }
});

test('no write, alternate resource, caller-selected scope or bearer link resolves review authority', async () => {
    const f = auditorFixture();
    const resolve = jest.spyOn(f.host, 'resolveContext');
    for (const method of ['post', 'put', 'patch', 'delete']) closed(await http(app(f.host))[method](path));
    for (const url of ['/api/dashboard/bootstrap', '/api/share/' + 'A'.repeat(43), path + '/answers', path + '?organisationId=other']) {
        closed(await http(app(f.host)).get(url));
    }
    expect(resolve).not.toHaveBeenCalled();
    f.session.authenticated = false;
    closed(await read(f).set('Authorization', 'Bearer synthetic-only'));
    expect(f.audits).toHaveLength(0);
});

test.each([
    ['different signed-in subject', f => { f.session.subjectKey = SUBJECT; }],
    ['expired session', f => { f.snapshot.session.expiresAt = NOW; }],
    ['disabled session', f => { f.snapshot.session.active = false; }],
    ['existing administrator', f => { f.session.subjectKey = f.snapshot.session.subjectKey = f.snapshot.assignment.subjectKey = SUBJECT; }],
    ['other named auditor', f => { f.snapshot.assignment.subjectKey = SUBJECT; }],
    ['unverified transaction', f => { f.host.withLockedReview = async () => ({ body: 'private' }); }],
    ['unbranded context', f => { const resolve = f.host.resolveContext; f.host.resolveContext = async request => clone(await resolve(request)); }],
    ['missing grant', f => { f.snapshot.assignment = null; }],
    ['ambiguous grants', f => { f.snapshot.assignment = [f.snapshot.assignment, f.snapshot.assignment]; }],
    ['ordinary role', f => { f.snapshot.assignment.role = 'viewer'; }],
    ['extra permissions', f => { f.snapshot.assignment.write = true; }],
    ['other tenant', f => { f.snapshot.assignment.tenantId = 'other'; }],
    ['other organisation', f => { f.snapshot.assignment.organisationId = 'other'; }],
    ['other framework', f => { f.snapshot.assignment.profileRef.frameworkId = 'other'; }],
    ['different catalogue', f => { f.snapshot.assignment.profileRef.catalogueSha256 = '0'.repeat(64); }],
    ['other profile version', f => { f.snapshot.assignment.profileRef.profileVersion = 'other'; }],
    ['wrong list owner', f => { f.snapshot.list.assignmentId = 'other'; }],
    ['wrong list tenant', f => { f.snapshot.list.tenantId = 'other'; }],
    ['wrong list organisation', f => { f.snapshot.list.organisationId = 'other'; }],
    ['wrong list profile', f => { f.snapshot.list.profileRef.profileVersion = 'other'; }],
    ['wrong issuer membership', f => { f.snapshot.assignment.issuerMembershipId = 'replacement'; }],
    ['suspended issuer', f => { f.snapshot.authority.membershipState.memberships[0].status = 'suspended'; }],
    ['inactive organisation', f => { f.snapshot.authority.tenantAggregate.organisations[0].recordStatus = 'suspended'; }],
    ['disabled framework', f => { f.snapshot.authority.flags.frameworks = []; }],
    ['revoked entitlement', f => { f.snapshot.authority.entitlementState.grants[0].status = 'revoked'; }],
    ['future assignment', f => { f.snapshot.assignment.validFrom = '2026-09-07T10:00:00.000Z'; }],
    ['expired assignment', f => { f.clock.set(f.snapshot.assignment.validUntil); }],
    ['revoked assignment', f => { f.snapshot.assignment.revokedAt = NOW; }],
    ['unknown control', f => { f.snapshot.list.requests[0].controlId = 'other'; }],
    ['unknown status', f => { f.snapshot.list.requests[0].status = 'other'; }],
    ['unselected private data', f => { f.snapshot.list.requests[0].notes = 'private'; }],
    ['duplicate control', f => { f.snapshot.list.requests.push(f.snapshot.list.requests[0]); }]
])('denies %s before disclosure', async (_, change) => {
    const f = auditorFixture(); change(f);
    closed(await read(f));
    expect(f.audits).toHaveLength(0);
});

test.each([
    ['revocation', f => { f.snapshot.assignment.revokedAt = NOW; }],
    ['expiry', f => { f.clock.set(f.snapshot.assignment.validUntil); }],
    ['request revision change', f => { f.snapshot.list.revision++; }],
    ['session loss', f => { f.session.authenticated = false; }],
    ['session replacement', f => { f.snapshot.session.sessionSha256 = 'c'.repeat(64); }],
    ['generation change', f => { f.snapshot.session.generationToken = 'c'.repeat(64); }],
    ['request change', f => { f.snapshot.session.requestId = 'other'; }],
    ['audit failure', () => { throw new Error('private'); }]
])('withholds the page after %s during a read', async (_, change) => {
    const f = auditorFixture();
    f.tx.recordRead = async () => change(f);
    closed(await read(f));
});

test('expiry is exclusive, checked through commit, and revocation takes effect on the next read', async () => {
    const f = auditorFixture();
    f.clock.set(new Date(Date.parse(f.snapshot.assignment.validUntil) - 1).toISOString());
    expect((await read(f)).status).toBe(200);
    const run = f.host.withLockedReview;
    f.host.withLockedReview = async (...args) => { const model = await run(...args); f.clock.advance(1); return model; };
    closed(await read(f));
    const other = auditorFixture();
    expect((await read(other)).status).toBe(200);
    other.snapshot.assignment.revokedAt = NOW;
    closed(await read(other));
});
