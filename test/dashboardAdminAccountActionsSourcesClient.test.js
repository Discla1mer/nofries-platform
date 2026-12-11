'use strict';

// Production composes account actions over several authority stores. The
// store is chosen by matching the subject's sign-in record, which names only
// the account's own organisation. Paid access (#1433) and colleagues (#1536)
// may target a consultant's client workspace, so those actions match the
// record at its own organisation; every other action keeps the exact match.
const { createAccountActionsSources } = require('../api/shared/dashboardAdmin/accountActionsSources');
const { fixture, actor } = require('./fixtures/dashboardAdminMembershipActions');

const CLIENT = { tenantId: '92000000-0000-4000-8000-000000000001', organisationId: '92000000-0000-4000-8000-000000000002' };

function compose() {
    const h = fixture(), execute = jest.fn(async (_actor, _input, _invocation, action) => ({ ran: action }));
    const authorise = jest.fn(async () => undefined);
    const actions = createAccountActionsSources({
        sources: [{ source: h.config.source, authorityContainer: h.config.authorityContainer }],
        auditContainer: h.config.auditContainer, auditPolicy: h.config.auditPolicy
    }, { clock: h.config.clock }, authorise, () => ({ execute }));
    const own = h.selector, client = { ...h.selector, ...CLIENT };
    const call = (action, selector) => actions.execute(actor, { selector }, { signal: new AbortController().signal }, action);
    return { h, execute, authorise, own, client, call };
}

test.each(['framework-access', 'colleague-invitation'])('%s reaches its runtime for a client workspace', async action => {
    const c = compose();
    await expect(c.call(action, c.client)).resolves.toEqual({ ran: action });
    expect(c.authorise).toHaveBeenCalledWith(actor, expect.objectContaining(CLIENT));
    expect(c.execute).toHaveBeenCalledTimes(1);
});

test.each(['framework-access', 'colleague-invitation', 'suspend', 'consultant-assignment', 'site-link'])(
    '%s still reaches its runtime for the account\'s own organisation', async action => {
        const c = compose();
        await expect(c.call(action, c.own)).resolves.toEqual({ ran: action });
    });

test.each(['suspend', 'restore', 'approve-suspend', 'approve-restore', 'consultant-assignment', 'site-link'])(
    '%s is refused for a workspace the sign-in record does not name', async action => {
        const c = compose();
        await expect(c.call(action, c.client)).rejects.toMatchObject({ statusCode: 403, code: 'dashboard_admin_access_denied' });
        expect(c.execute).not.toHaveBeenCalled();
    });

test('a client workspace for another subject is still refused', async () => {
    const c = compose(), other = { ...c.client, subjectKey: c.own.subjectKey.slice(0, 37) + '93000000-0000-4000-8000-000000000003' };
    await expect(c.call('framework-access', other)).rejects.toMatchObject({ statusCode: 403 });
    expect(c.execute).not.toHaveBeenCalled();
});
