'use strict';

// Native HTTP checks of GET/POST /api/dashboard/organisation-profile (#608 step 2),
// registered by the disposable PostgreSQL dashboard suite. Synthetic sessions and
// organisations only; the route runs as the restricted runtime role under 0035's
// row-level policy.
module.exports = function registerOrganisationProfileHttpPostgres({ ncscHttpSetup, httpJson, getOwnerPool, loginClean, subject, generationHeader }) {
    const ROUTE = 'organisation-profile';
    const CAPABILITIES = 'work-queue-v1 account-label-v1 contact-request-v1 starter-details-v1 questionnaire-details-v1 account-identity-v1 paid-status-v1 organisation-profile-v1';
    const save = (h, body) => h.post(ROUTE, body).set(generationHeader, h.generation);
    const empty = { schemaVersion: 1, revision: 0, website: null, industry: null, region: null, sizeBand: null, updatedAt: null };
    async function stored(h) {
        return (await getOwnerPool().query(`SELECT revision, website, industry, region, size_band, updated_by, xmin::text AS tx
            FROM nofries.dashboard_organisation_profiles WHERE tenant_id = $1`, [h.binding.scope.tenantId])).rows;
    }
    async function audits(h) {
        return (await getOwnerPool().query(`SELECT payload, xmin::text AS tx FROM nofries.dashboard_runtime_audit
            WHERE tenant_id = $1 AND payload->>'action' = 'organisation.manage' ORDER BY occurred_at, event_id`, [h.binding.scope.tenantId])).rows;
    }

    describe('HTTP organisation profile with restricted real PostgreSQL', () => {
        test('the route is absent by default and nothing is read or written', async () => {
            const h = await ncscHttpSetup({ customerProvider: true });
            httpJson(await h.get(ROUTE, h.generation), 404, 'dashboard_not_found');
            httpJson(await save(h, { expectedRevision: 0, website: '', industry: '', region: '', sizeBand: '' }), 404, 'dashboard_not_found');
            expect(await stored(h)).toEqual([]);
            await loginClean();
        });

        test('an admin reads an empty profile, saves it, updates it with the current revision and gets a conflict with a stale one', async () => {
            const h = await ncscHttpSetup({ customerProvider: true, organisationProfileEnabled: true });
            // Only a dashboard that offers organisation-profile-v1 is told the profile is available.
            const offered = await h.get('session').set('X-NoFries-Dashboard-Capabilities', CAPABILITIES); httpJson(offered, 200);
            expect(offered.body.organisationProfileAvailable).toBe(true);
            const older = await h.get('session').set('X-NoFries-Dashboard-Capabilities', CAPABILITIES.replace(' organisation-profile-v1', '')); httpJson(older, 200);
            expect(older.body).not.toHaveProperty('organisationProfileAvailable');
            const first = await h.get(ROUTE, h.generation); httpJson(first, 200);
            expect(first.body).toMatchObject(empty); expect(first.body.choices.sizeBands.map(item => item.code)).toEqual(['just-me', '2-5', '6-20', '21-50', '51-200', '200-plus']);

            const created = await save(h, { expectedRevision: 0, website: 'Example.co.nz/about', industry: 'retail', region: 'auckland', sizeBand: '6-20' });
            httpJson(created, 200);
            expect(created.body).toMatchObject({ schemaVersion: 1, revision: 1, website: 'https://example.co.nz/', industry: 'retail', region: 'auckland', sizeBand: '6-20' });
            const [row] = await stored(h);
            expect(row).toMatchObject({ revision: 1, website: 'https://example.co.nz/', size_band: '6-20', updated_by: subject(h.principal) });
            const [audit] = await audits(h);
            expect(audit.tx).toBe(row.tx);
            expect(audit.payload).toMatchObject({ action: 'organisation.manage', module: 'overview', result: 'succeeded', actorSubjectKey: subject(h.principal), ...h.binding.scope });

            // The same values again change nothing and write no audit event.
            httpJson(await save(h, { expectedRevision: 1, website: 'https://example.co.nz/', industry: 'retail', region: 'auckland', sizeBand: '6-20' }), 200);
            expect(await audits(h)).toHaveLength(1);

            const updated = await save(h, { expectedRevision: 1, website: '', industry: 'retail', region: 'otago', sizeBand: '' });
            httpJson(updated, 200);
            expect(updated.body).toMatchObject({ revision: 2, website: null, region: 'otago', sizeBand: null });

            const stale = await save(h, { expectedRevision: 1, website: '', industry: 'health', region: '', sizeBand: '' });
            expect(stale.status).toBe(409); expect(stale.body.code).toBe('organisation_profile_conflict');
            expect(Object.keys(stale.body).sort()).toEqual(['code', 'profile']);
            expect(stale.body.profile).toMatchObject({ revision: 2, industry: 'retail', region: 'otago' });
            expect((await stored(h))[0]).toMatchObject({ revision: 2, industry: 'retail' });
            expect(await audits(h)).toHaveLength(2);

            // Invalid values are refused before any write.
            httpJson(await save(h, { expectedRevision: 2, website: 'http://localhost/', industry: '', region: '', sizeBand: '' }), 400, 'dashboard_input_invalid');
            httpJson(await save(h, { expectedRevision: 2, website: '', industry: 'mining', region: '', sizeBand: '' }), 400, 'dashboard_input_invalid');
            expect((await stored(h))[0].revision).toBe(2);
            await loginClean();
        });

        // #922: names corrected in Settings show on the dashboard; the tenant record keeps the sign-up name.
        test('a corrected organisation name shows in the dashboard context and clears back to the sign-up name', async () => {
            const h = await ncscHttpSetup({ customerProvider: true, organisationProfileEnabled: true });
            const before = await h.get('bootstrap', h.generation); httpJson(before, 200);
            const signUpName = before.body.context.displayName;
            const names = { displayName: ' Kauri Builders Limited ', boardName: 'Aroha Ngata', boardRole: 'Director' };
            const saved = await save(h, { expectedRevision: 0, website: '', industry: '', region: '', sizeBand: '', ...names });
            httpJson(saved, 200);
            expect(saved.body).toMatchObject({ revision: 1, displayName: 'Kauri Builders Limited', boardName: 'Aroha Ngata', boardRole: 'Director' });
            const after = await h.get('bootstrap', h.generation); httpJson(after, 200);
            expect(after.body.context.displayName).toBe('Kauri Builders Limited');
            // A read carries the sign-up name so Settings can show it again after clearing.
            expect((await h.get(ROUTE, h.generation)).body.signUpName).toBe(signUpName);
            const tenant = (await getOwnerPool().query(`SELECT payload->>'displayName' AS name FROM nofries.dashboard_organisations
                WHERE tenant_id = $1`, [h.binding.scope.tenantId])).rows[0];
            expect(tenant.name).toBe(signUpName);
            // A form without the name fields keeps them; empty strings clear them.
            httpJson(await save(h, { expectedRevision: 1, website: '', industry: 'retail', region: '', sizeBand: '' }), 200);
            expect((await h.get('bootstrap', h.generation)).body.context.displayName).toBe('Kauri Builders Limited');
            httpJson(await save(h, { expectedRevision: 2, website: '', industry: 'retail', region: '', sizeBand: '', displayName: '', boardName: '', boardRole: '' }), 200);
            expect((await h.get('bootstrap', h.generation)).body.context.displayName).toBe(signUpName);
            // Every change is kept with its previous value and who made it.
            const history = (await getOwnerPool().query(`SELECT revision, field, previous_value, new_value, changed_by
                FROM nofries.dashboard_organisation_name_changes WHERE tenant_id = $1 ORDER BY revision, field`, [h.binding.scope.tenantId])).rows;
            expect(history.map(row => [row.revision, row.field, row.previous_value, row.new_value])).toEqual([
                [1, 'board_name', null, 'Aroha Ngata'], [1, 'board_role', null, 'Director'], [1, 'display_name', null, 'Kauri Builders Limited'],
                [3, 'board_name', 'Aroha Ngata', null], [3, 'board_role', 'Director', null], [3, 'display_name', 'Kauri Builders Limited', null]]);
            expect(new Set(history.map(row => row.changed_by))).toEqual(new Set([subject(h.principal)]));
            // A board name without a role is refused.
            httpJson(await save(h, { expectedRevision: 3, website: '', industry: '', region: '', sizeBand: '', displayName: '', boardName: 'Aroha', boardRole: '' }), 400, 'dashboard_input_invalid');
            await loginClean();
        });

        test('a viewer can read the profile but cannot save it', async () => {
            const h = await ncscHttpSetup({ customerProvider: true, organisationProfileEnabled: true, role: 'viewer' });
            const read = await h.get(ROUTE, h.generation); httpJson(read, 200);
            expect(read.body).toMatchObject(empty);
            httpJson(await save(h, { expectedRevision: 0, website: '', industry: 'retail', region: '', sizeBand: '' }), 403, 'organisation_profile_access_denied');
            expect(await stored(h)).toEqual([]);
            expect(await audits(h)).toEqual([]);
            await loginClean();
        });
    });
};
