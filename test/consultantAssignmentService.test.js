'use strict';

const { createTenantRequestContext } = require('../api/shared/appLifecycle/tenantRequestContext');
const { normaliseConsultantCommand, consultantAssignments } = require('../api/shared/consultantAssignments/consultantAssignmentService');

const ID = '11111111-1111-4111-8111-111111111111';

test('only an exact remove command with an assignment ID is accepted', () => {
    expect(normaliseConsultantCommand({ action: 'remove', assignmentId: ID })).toEqual({ action: 'remove', assignmentId: ID });
    for (const input of [null, [], 'remove', {}, { action: 'remove' }, { action: 'delete', assignmentId: ID },
        { action: 'remove', assignmentId: 'not-a-uuid' }, { action: 'remove', assignmentId: ID, subjectKey: 'x' },
        Object.assign(Object.create({ polluted: true }), { action: 'remove', assignmentId: ID })]) {
        expect(() => normaliseConsultantCommand(input)).toThrow(expect.objectContaining({ code: 'consultant_invalid', statusCode: 400 }));
    }
});

test('an unknown or already-removed assignment is not found and writes nothing', async () => {
    const queries = [];
    const database = { withTenantTransaction: async (tenantId, work) => work({ query: async sql => { queries.push(sql); return { rows: [] }; } }) };
    const context = await createTenantRequestContext({ authenticate: async () => ({ authenticated: true, subjectKey: `${ID}:${ID}` }),
        resolveScope: async () => ({ tenantId: ID, organisationId: ID }), clock: () => '2026-12-02T00:00:00.000Z', createRequestId: () => ID }).resolve({});
    const audit = { createEvent: jest.fn(), writeEvent: jest.fn() };
    await expect(consultantAssignments({ database, context, audit, clock: () => context.resolvedAt }, { action: 'remove', assignmentId: ID }))
        .rejects.toEqual(expect.objectContaining({ code: 'consultant_not_found', statusCode: 404 }));
    expect(queries).toHaveLength(2);
    expect(queries.every(sql => /^SELECT/.test(sql))).toBe(true);
    expect(queries[0]).toMatch(/FOR UPDATE/);
    expect(audit.writeEvent).not.toHaveBeenCalled();
});
