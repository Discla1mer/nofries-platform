'use strict';

// Native HTTP checks of the Settings consultant line (#765 B): session
// negotiation and GET /api/dashboard/consultants for a company with nothing
// assigned. Removal through the request transaction is covered in
// dashboardRuntimePostgres.js. Synthetic sessions and organisations only.
module.exports = function registerConsultantSettingsHttpPostgres({ ncscHttpSetup, httpJson, loginClean, generationHeader }) {
    const SHARE = 'work-queue-v1 account-label-v1 contact-request-v1 starter-details-v1 questionnaire-details-v1 account-identity-v1 paid-status-v1 organisation-profile-v1 share-links-v1';
    const OFFERED = SHARE + ' consultants-v1';
    const ID = '77777777-7777-4777-8777-777777777777';

    describe('HTTP assigned consultant with restricted real PostgreSQL', () => {
        test('the route and the session field are absent by default', async () => {
            const h = await ncscHttpSetup({ customerProvider: true, customerAccountType: 'company' });
            httpJson(await h.get('consultants', h.generation), 404, 'dashboard_not_found');
            const session = await h.get('session').set('X-NoFries-Dashboard-Capabilities', OFFERED); httpJson(session, 200);
            expect(session.body).not.toHaveProperty('consultantsAvailable');
            await loginClean();
        });

        test('a company admin is offered the line only with the capability, reads an empty list and gets 404 for an unknown removal', async () => {
            const h = await ncscHttpSetup({ customerProvider: true, customerAccountType: 'company', consultantAssignmentsEnabled: true });
            const offered = await h.get('session').set('X-NoFries-Dashboard-Capabilities', OFFERED); httpJson(offered, 200);
            expect(offered.body.consultantsAvailable).toBe(true);
            const older = await h.get('session').set('X-NoFries-Dashboard-Capabilities', SHARE); httpJson(older, 200);
            expect(older.body).not.toHaveProperty('consultantsAvailable');
            const read = await h.get('consultants', h.generation); httpJson(read, 200);
            expect(read.body).toEqual({ schemaVersion: 1, consultants: [] });
            httpJson(await h.post('consultants', { action: 'remove', assignmentId: ID }).set(generationHeader, h.generation), 404, 'consultant_not_found');
            httpJson(await h.post('consultants', { action: 'remove', assignmentId: 'nope' }).set(generationHeader, h.generation), 400, 'dashboard_input_invalid');
            await loginClean();
        });

        test('a consultant workspace is never offered the line', async () => {
            const h = await ncscHttpSetup({ customerProvider: true, customerAccountType: 'consultant', consultantAssignmentsEnabled: true });
            const offered = await h.get('session').set('X-NoFries-Dashboard-Capabilities', OFFERED); httpJson(offered, 200);
            expect(offered.body).not.toHaveProperty('consultantsAvailable');
            await loginClean();
        });
    });
};
