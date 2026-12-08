'use strict';

const { requireReviewAccess } = require('../api/shared/supplierReview/access');
const { tuples } = require('../api/shared/appLifecycle/paidFrameworkDecisions');
const { ncscFixture, createContext, createClock } = require('./fixtures/ncscAssessmentFixture');

async function fixture(options) {
    const profileRefs = tuples.map(row => ({ profileId: row.profileId, profileVersion: row.version }));
    const record = ncscFixture({ profileRefs, ...options });
    const clock = createClock(record.now);
    const context = await createContext(record.scope, clock);
    const read = () => requireReviewAccess(record.state, context, 'assessment.read', clock.now());
    const write = () => requireReviewAccess(record.state, context, 'assessment.write', clock.now());
    return { ...record, context, clock, read, write };
}
test('existing paid editors get read and write while a single switch revokes both', async () => {
    const f = await fixture({ role: 'editor' });
    expect(f.read().product).toBeTruthy();
    expect(f.write().product).toBeTruthy();
    f.state.flags.enabled.supplier_review = false;
    expect(f.read).toThrow();
    expect(f.write).toThrow();
});
test('a viewer without assessment permission cannot read or write', async () => {
    const f = await fixture({ role: 'viewer' });
    expect(f.read).toThrow();
    expect(f.write).toThrow();
});
test('a feature switch cannot turn a free or single-profile grant into paid review access', async () => {
    const f = await fixture({ profileRefs: [] });
    f.state.flags.enabled.supplier_review = true;
    expect(f.read).toThrow();
    const partial = await fixture({ profileRefs: [{ profileId: tuples[0].profileId, profileVersion: tuples[0].version }] });
    expect(partial.read).toThrow();
});
test('revocation before the operation denies retained record reads', async () => {
    const f = await fixture();
    expect(f.read().product).toBeTruthy();
    f.state.flags.frameworks.pop();
    expect(f.read).toThrow();
});
test('an inactive grant, other organisation and unbranded context fail closed', async () => {
    const f = await fixture();
    const product = f.state.entitlementState.grants.find(row => row.grantId === 'synthetic-product');
    product.status = 'revoked';
    expect(f.read).toThrow();
    product.status = 'active';
    const other = await fixture({ organisationId: 'other-synthetic-org' });
    expect(() => requireReviewAccess(f.state, other.context, 'assessment.read', f.now)).toThrow();
    expect(() => requireReviewAccess(f.state, { ...f.context }, 'assessment.read', f.now)).toThrow();
});
test('a read-only adviser assignment cannot write or extend to another organisation', async () => {
    const f = await fixture({ role: 'fractional_advisor', service: true });
    f.state.advisorAssignments[0].permissions = ['assessment.read'];
    expect(f.read().product).toBeTruthy();
    expect(f.write).toThrow();
    const other = await fixture({ organisationId: 'other-synthetic-org' });
    expect(() => requireReviewAccess(f.state, other.context, 'assessment.read', f.now)).toThrow();
});

test('a scoped adviser with an active write assignment can edit a paid register', async () => {
    const f = await fixture({ role: 'fractional_advisor', service: true });
    expect(f.write().product).toBeTruthy();
    expect(f.read().product).toBeTruthy();
});
