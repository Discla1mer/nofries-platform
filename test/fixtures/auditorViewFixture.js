'use strict';

// A fictional signed-in reader without organisation membership. This adapter
// is confined to tests. The actual session and database host is not installed.
const { randomUUID } = require('node:crypto');
const { createTenantRequestContext } = require('../../api/shared/appLifecycle/tenantRequestContext');
const { ncscFixture, createClock, NOW, SUBJECT, clone } = require('./ncscAssessmentFixture');
const { ACCEPTED_NCSC_CONTEXT } = require('../../api/shared/assessmentEngine/ncscProfileSet');

const AUDITOR = '30000000-0000-4000-8000-000000000000:30000000-0000-4000-8000-000000000001';
function auditorFixture() {
    const { scope, state: authority } = ncscFixture();
    const clock = createClock();
    const { profileRef, profile } = ACCEPTED_NCSC_CONTEXT;
    const key = { ...scope, assignmentId: randomUUID(), profileRef };
    const assignment = { ...key, role: 'auditor', subjectKey: AUDITOR, issuedBy: SUBJECT,
        issuerMembershipId: authority.membershipState.memberships[0].membershipId, revision: 1,
        validFrom: NOW, validUntil: '2026-09-08T09:00:00.000Z', revokedAt: null };
    const list = { ...key, revision: 4, requests: ['requested', 'supplied', 'followUp', 'closed'].map((status, index) =>
        ({ controlId: profile.controls[index].id, status })) };
    const snapshot = clone({ assignment, list, authority, session: { active: true, subjectKey: AUDITOR,
        sessionSha256: 'a'.repeat(64), generationToken: 'b'.repeat(64), issuedAt: NOW, expiresAt: '2026-09-09T09:00:00.000Z' } });
    const session = { authenticated: true, subjectKey: AUDITOR, scope };
    const audits = [];
    const resolver = createTenantRequestContext({ authenticate: async () => ({ authenticated: session.authenticated, subjectKey: session.subjectKey }),
        resolveScope: async () => session.scope, clock: clock.now, createRequestId: randomUUID });
    const tx = { loadCurrent: async () => snapshot,
        recordRead: async (context, assignmentId, revision) => audits.push({ requestId: context.requestId, assignmentId, revision }) };
    const host = { clock: clock.now, resolveContext: resolver.resolve, withLockedReview: async (request, context, work) => {
        snapshot.session.requestId = context.requestId;
        const generation = snapshot.session.generationToken;
        const result = await work(tx);
        if (!session.authenticated || session.subjectKey !== context.identity.subjectKey || generation !== snapshot.session.generationToken ||
            session.scope.tenantId !== context.scope.tenantId || session.scope.organisationId !== context.scope.organisationId) throw new Error();
        return result;
    } };
    return { host, tx, audits, snapshot, session, clock };
}
module.exports = { auditorFixture, AUDITOR };
