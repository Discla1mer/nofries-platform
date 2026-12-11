'use strict';
// The staff lookup says whether an organisation already has every paid check.
const { projectAuthorityRead } = require('../api/shared/dashboardAdmin/readProjection');
const { paidCheckState, tuples } = require('../api/shared/appLifecycle/paidFrameworkDecisions');
const { normaliseSelector } = require('../api/shared/dashboardAdmin/service');
const { dataCodec } = require('../api/shared/appLifecycle/postgresDashboardBootstrap');
const { fixture, SUBJECT, NOW } = require('./fixtures/dashboardFixture');

function read(extra = {}) {
    const f = fixture();
    const snapshot = { tenantAggregate: f.tenantAggregate, membershipState: f.membershipState, entitlementState: f.entitlementState,
        flags: f.flags, advisorAssignments: [], usage: f.entitlementState.grants.map(dataCodec.newUsage) };
    return { selector: normaliseSelector({ provider: 'legacy', subjectKey: SUBJECT, ...f.scope }), snapshot,
        input: { snapshot, revisions: dataCodec.revisionVector(snapshot), evaluatedAt: NOW, ...extra } };
}

describe('paid checks in the staff lookup', () => {
    test.each(['all', 'not_all', 'no_plan'])('a native read with %s is passed through to staff', value => {
        const { input, selector } = read({ paidChecks: value });
        expect(projectAuthorityRead(input, selector)).toMatchObject({ status: 'found', paidChecks: value });
    });

    test('a read without the field is unchanged', () => {
        const { input, selector } = read();
        expect(projectAuthorityRead(input, selector)).not.toHaveProperty('paidChecks');
    });

    test.each(['yes', true, null, 1])('an unknown value %p is refused rather than shown', value => {
        const { input, selector } = read({ paidChecks: value });
        expect(() => projectAuthorityRead(input, selector)).toThrow();
    });

    test('no current product with Cyber Security reads as no plan, without a decision query', async () => {
        const { snapshot } = read();
        const query = jest.fn(async () => ({ rows: [] }));
        const scope = { tenantId: 't', organisationId: 'o' };
        expect(await paidCheckState({ query }, scope, { ...snapshot, entitlementState: { ...snapshot.entitlementState, grants: [] } }, NOW)).toBe('no_plan');
        const without = snapshot.entitlementState.grants.map(grant => ({ ...grant, modules: grant.modules.filter(m => m !== 'cyber_security') }));
        expect(await paidCheckState({ query }, scope, { ...snapshot, entitlementState: { ...snapshot.entitlementState, grants: without } }, NOW)).toBe('no_plan');
        expect(query).not.toHaveBeenCalled();
    });

    test('product frameworks count when no decision exists, but only when switched on', async () => {
        const { snapshot } = read();
        const query = jest.fn(async () => ({ rows: [] }));
        const product = snapshot.entitlementState.grants[0];
        const withPaid = { ...snapshot, entitlementState: { ...snapshot.entitlementState,
            grants: [{ ...product, frameworks: [...product.frameworks, ...tuples] }] } };
        expect(await paidCheckState({ query }, {}, withPaid, NOW)).toBe('not_all');
        expect(await paidCheckState({ query }, {}, { ...withPaid, flags: { ...snapshot.flags, frameworks: [...snapshot.flags.frameworks, ...tuples] } }, NOW)).toBe('all');
    });
});
