'use strict';

// Settings → Organisation profile (#608 step 2) in the dashboard shell, with a
// scripted port. The loader's port and the server route have their own tests.
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

const CHOICES = { industries: [{ code: 'retail', label: 'Retail and wholesale' }, { code: 'health', label: 'Health and care' }],
    regions: [{ code: 'auckland', label: 'Auckland' }, { code: 'otago', label: 'Otago' }],
    sizeBands: [{ code: '2-5', label: '2 to 5 people' }, { code: '6-20', label: '6 to 20 people' }] };
const profile = values => ({ schemaVersion: 1, revision: 0, website: null, industry: null, region: null, sizeBand: null,
    displayName: null, boardName: null, boardRole: null, updatedAt: null, ...values });
const flush = () => new Promise(resolve => setImmediate(resolve));

function mount(port, extra) {
    const dom = createDom();
    const controller = shell.mount(dom.root, projectDashboard(fixture()), { initialRoute: 'settings', settingsAccount: { name: 'Alex Example' },
        ...(port ? { organisationProfile: port } : {}), ...(extra || {}) });
    const walk = node => [node, ...node.children.flatMap(walk)];
    const byId = id => walk(dom.root).find(node => node.id === id) || null;
    const submit = () => { const form = dom.root.querySelector('form'); for (const fn of form.events.submit) fn({ preventDefault() {} }); };
    return { dom, controller, byId, submit };
}

test('without the port, Settings shows the organisation name only', () => {
    const h = mount();
    expect(h.dom.root.querySelector('form')).toBeNull();
    expect(h.dom.root.textContent).toContain('Organisation profile');
    h.controller.destroy();
});

test('an admin sees the saved details, saves changes with the current revision, and sees the saved result', async () => {
    const saves = [];
    const port = {
        read: async () => profile({ revision: 2, website: 'https://example.co.nz/', industry: 'retail', choices: CHOICES }),
        save: async values => { saves.push(values); return { status: 'saved', profile: profile({ ...values, revision: 3, website: 'https://new.co.nz/' }) }; }
    };
    const h = mount(port); await flush();
    expect(h.byId('organisation-profile-website').value).toBe('example.co.nz');
    expect(h.byId('organisation-profile-industry').value).toBe('retail');
    expect(h.byId('organisation-profile-region').value).toBe('');
    expect(h.byId('organisation-profile-sizeBand').querySelectorAll('option').map(option => option.textContent))
        .toEqual(['Not set', '2 to 5 people', '6 to 20 people']);
    h.byId('organisation-profile-website').value = ' new.co.nz ';
    h.byId('organisation-profile-region').value = 'otago';
    h.submit(); await flush();
    expect(saves).toEqual([{ expectedRevision: 2, website: 'new.co.nz', industry: 'retail', region: 'otago', sizeBand: '',
        displayName: '', boardName: '', boardRole: '' }]);
    expect(h.byId('organisation-profile-status').textContent).toBe('Organisation details saved.');
    expect(h.byId('organisation-profile-website').value).toBe('new.co.nz');
    // The next save uses the new revision.
    h.submit(); await flush();
    expect(saves[1].expectedRevision).toBe(3);
    h.controller.destroy();
});

test.each([
    ['conflict', { status: 'conflict', profile: profile({ revision: 5, industry: 'health' }) }, 'Someone else changed these details. The latest are shown; check them and save again.'],
    ['denied', { status: 'denied' }, 'Only an organisation admin can change these details.'],
    ['invalid', { status: 'invalid' }, 'Check the website (such as example.co.nz) and leave < and > out of names.']
])('a %s save explains what happened', async (label, result, message) => {
    const h = mount({ read: async () => profile({ choices: CHOICES }), save: async () => result }); await flush();
    h.submit(); await flush();
    expect(h.byId('organisation-profile-status').textContent).toBe(message);
    if (label === 'conflict') expect(h.byId('organisation-profile-industry').value).toBe('health');
    h.controller.destroy();
});

test('a failed read or save says so without showing stale success', async () => {
    const failing = mount({ read: async () => { throw new Error('offline'); }, save: async () => ({}) }); await flush();
    expect(failing.byId('organisation-profile-status').textContent).toBe('Your organisation details could not be loaded. Refresh to try again.');
    expect(failing.dom.root.querySelector('form')).toBeNull();
    failing.controller.destroy();
    const h = mount({ read: async () => profile({ choices: CHOICES }), save: async () => { throw new Error('offline'); } }); await flush();
    h.submit(); await flush();
    expect(h.byId('organisation-profile-status').textContent).toBe('Your details weren\'t saved. Try again.');
    h.controller.destroy();
});

// #734 (D): Settings states the real session length, taken from the server constant.
test('Settings says how long a sign-in lasts, matching the server session limit', () => {
    const fs = require('fs'), path = require('path');
    const h = mount();
    expect(h.dom.root.textContent).toContain('You stay signed in for up to 4 hours. Sign out from the Account menu on a shared computer.');
    h.controller.destroy();
    const auth = fs.readFileSync(path.join(__dirname, '../api/shared/browserAuth.js'), 'utf8');
    expect(auth).toContain('const SESSION_ABSOLUTE_TTL_MS = 4 * 60 * 60 * 1000;');
});

// #1397: Settings says No Fries adds colleagues, and links to the contact page.
test('Settings says how to add a colleague', () => {
    const fs = require('fs'), path = require('path');
    const h = mount();
    expect(h.dom.root.textContent).toContain('No Fries adds colleagues for you. They sign in with their own email. Ask No Fries to add a colleague');
    expect(h.dom.root.textContent).not.toContain('coming soon');
    const ask = [...h.dom.root.querySelectorAll('a')].find(a => a.textContent === 'Ask No Fries to add a colleague');
    expect(ask.href).toBe('/contact.html');
    h.controller.destroy();
    expect(JSON.parse(fs.readFileSync(path.join(__dirname, '../api/shared/customerSignup/starterPlan.json'), 'utf8')).usersPerOrganisation).toBe(1);
});

// #1540: consultants and No Fries staff are No Fries, so they are not told to ask No Fries.
test.each([
    ['a consultant workspace', { onOpenOrganisations() {} }],
    ['a No Fries staff email', { settingsAccount: { name: 'Sam Staff', label: 'sam@NoFries.nz' } }],
])('Settings hides the add-a-colleague line for %s', (_, extra) => {
    const h = mount(null, extra);
    expect(h.dom.root.textContent).not.toContain('Ask No Fries to add a colleague');
    expect(h.dom.root.textContent).toContain('You stay signed in for up to 4 hours.');
    h.controller.destroy();
});

// #922: the organisation name and the board summary's name and role are edited here.
describe('names', () => {
    const details = { read: async () => ({ schemaVersion: 1, status: 'ready', details: { name: 'Sam Test', role: 'Director' } }) };
    const savingPort = (initial, saves) => ({ read: async () => profile({ choices: CHOICES, ...initial }),
        save: async values => { saves.push(values); return { status: 'saved', profile: profile({ revision: 1,
            displayName: values.displayName || null, boardName: values.boardName || null, boardRole: values.boardRole || null }) }; } });

    test('fields start from the sign-up name and saved details, and unchanged values are sent empty', async () => {
        const saves = [];
        const h = mount(savingPort({}, saves), { representativeDetails: details }); await flush();
        expect(h.byId('organisation-profile-displayName').value).toBe('Harbour Workshop (synthetic)');
        expect(h.byId('organisation-profile-boardName').value).toBe('Sam Test');
        expect(h.byId('organisation-profile-boardRole').value).toBe('Director');
        h.submit(); await flush();
        expect(saves[0]).toMatchObject({ displayName: '', boardName: '', boardRole: '' });
        h.controller.destroy();
    });

    test('a corrected organisation name, name and role are saved and shown at once', async () => {
        const saves = [];
        const h = mount(savingPort({}, saves), { representativeDetails: details }); await flush();
        h.byId('organisation-profile-displayName').value = ' Harbour Workshop Limited ';
        h.byId('organisation-profile-boardName').value = 'Aroha Ngata';
        h.byId('organisation-profile-boardRole').value = 'Chair';
        h.submit(); await flush();
        expect(saves[0]).toMatchObject({ displayName: 'Harbour Workshop Limited', boardName: 'Aroha Ngata', boardRole: 'Chair' });
        expect(h.byId('organisation-profile-status').textContent).toBe('Organisation details saved.');
        expect(h.dom.root.querySelectorAll('strong').map(node => node.textContent)).toContain('Harbour Workshop Limited');
        expect(h.dom.root.querySelectorAll('strong').map(node => node.textContent)).not.toContain('Harbour Workshop (synthetic)');
        expect(h.byId('settings-saved-details').textContent).toBe('On your board summary: Aroha Ngata, Chair.');
        h.controller.destroy();
    });

    test('a saved correction is shown in the fields', async () => {
        const h = mount(savingPort({ revision: 4, displayName: 'Kauri Ltd', boardName: 'Aroha', boardRole: 'Chair' }, []), { representativeDetails: details }); await flush();
        expect(h.byId('organisation-profile-displayName').value).toBe('Kauri Ltd');
        expect(h.byId('organisation-profile-boardName').value).toBe('Aroha');
        expect(h.byId('organisation-profile-boardRole').value).toBe('Chair');
        h.controller.destroy();
    });

    test('clearing a correction made earlier shows the sign-up name and saved details again', async () => {
        let reads = 0;
        const original = { read: async () => { reads += 1; return { schemaVersion: 1, status: 'ready',
            details: reads === 1 ? { name: 'Aroha', role: 'Chair' } : { name: 'Sam Test', role: 'Director' } }; } };
        const port = savingPort({ revision: 4, displayName: 'Kauri Ltd', boardName: 'Aroha', boardRole: 'Chair', signUpName: 'Harbour Workshop (synthetic)' }, []);
        const h = mount(port, { representativeDetails: original }); await flush();
        for (const key of ['displayName', 'boardName', 'boardRole']) h.byId('organisation-profile-' + key).value = '';
        h.submit(); await flush(); await flush();
        expect(h.byId('organisation-profile-displayName').value).toBe('Harbour Workshop (synthetic)');
        expect(h.dom.root.querySelectorAll('strong').map(node => node.textContent)).not.toContain('Kauri Ltd');
        expect(h.byId('organisation-profile-boardName').value).toBe('Sam Test');
        expect(h.byId('settings-saved-details').textContent).toBe('On your board summary: Sam Test, Director.');
        h.controller.destroy();
    });

    test('a name without a role is stopped before saving', async () => {
        const saves = [];
        const h = mount(savingPort({}, saves)); await flush();
        h.byId('organisation-profile-boardName').value = 'Aroha Ngata';
        h.submit(); await flush();
        expect(saves).toEqual([]);
        expect(h.byId('organisation-profile-status').textContent).toBe('Add both a name and a role, or leave both empty.');
        h.controller.destroy();
    });
});
