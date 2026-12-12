'use strict';

const fs = require('node:fs');
const vm = require('node:vm');
const { mountSignupJourney } = require('../api/shared/customerSignup/signupJourney');
const shell = require('../api/shared/protectedAssets/dashboardShell');
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { createDom } = require('./fixtures/dashboardDom');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { fixture } = require('./fixtures/dashboardFixture');

const home = fs.readFileSync('js/home.js', 'utf8');
const key = 'nofries-check-reminder';
const board = 'one-page summary for your board';
const scam = 'call your supplier on a number you already know';
function storage(raw) {
    const items = new Map(raw ? [[key, raw]] : []);
    return { getItem: name => items.get(name) ?? null, setItem: (name, value) => items.set(name, value),
        removeItem: name => items.delete(name) };
}

function landing(path, sessionStorage) {
    const { document, window } = createDom();
    window.location = new URL(path, 'https://example.test');
    window.sessionStorage = sessionStorage;
    const page = window.location.pathname === '/' ? 'dashboard-home' : 'ad-landing';
    document.body = { dataset: { page } };
    const create = document.createElement('a');
    create.setAttribute('href', '/login?intent=create');
    document.addEventListener = () => {};
    document.getElementById = () => null;
    document.querySelectorAll = () => [create];
    vm.runInNewContext(home, { document, window, URL, URLSearchParams });
    return create;
}

async function card(sessionStorage, state, entryIntent = 'create') {
    const { root, window } = createDom();
    window.sessionStorage = sessionStorage;
    const view = mountSignupJourney(root, { load: async () => state, createAccount() {}, completeSetup() {}, acceptTerms() {} },
        { customerTransport: 'external', entryIntent });
    try { await view.ready; return root.textContent; } finally { view.dispose(); }
}

function overview(sessionStorage) {
    const { root, window } = createDom();
    window.sessionStorage = sessionStorage;
    window.NoFriesNcscQuestionnaire = questionnaire;
    const model = structuredClone(projectDashboard(fixture({ empty: true })));
    model.modules.find(item => item.key === 'cyber_security').state = 'ready';
    const controller = shell.mount(root, model, {
        mountCyber: Object.assign(() => {}, { canStartCheck: true }),
        mountPicture: (_root, options) => {
            options.summary.report(null);
            return { destroy() {}, requestLeave(commit) { commit(); return Promise.resolve(true); } };
        }, readOverviewCheck: async () => null
    });
    try { return root.querySelector('.picture-first-use').textContent; } finally { controller.destroy(); }
}

test.each([
    ['/?utm_campaign=board', board], ['/?utm_source=meta&utm_medium=paid&utm_campaign=scam', scam],
    ['/board', board], ['/invoice-scams.html', scam]
])('%s carries fixed copy from Create through organisation, terms and first Overview', async (path, line) => {
    const store = storage();
    const link = landing(path, store);
    expect(store.getItem(key)).toBeNull();
    link.click();
    expect(link.getAttribute('href')).toBe('/login?intent=create');
    expect(store.getItem(key)).toMatch(/^(board|scam):\d{13}$/);
    expect(store.getItem('nofries-enquiry-campaign')).toBeNull();
    expect(await card(store, { status: 'create_account' })).toContain(line);
    expect(await card(store, { status: 'create_account' }, 'login')).not.toContain(line);
    expect(await card(store, { status: 'setup_details', email: 'test@example.test', deferredDetails: true })).toContain(line);
    expect(await card(store, { status: 'terms', termsText: 'Fixture', termsVersion: '1', termsDigest: 'a'.repeat(64) })).toContain(line);
    expect(overview(store)).toContain(line);
});

test.each(['/', '/?utm_campaign=other', '/?utm_campaign=scam&utm_campaign=board', '/?utm_campaign=board-extra', '/insurance'])
('%s clears a previous hint and leaves ordinary copy intact', async path => {
    const store = storage('board:' + Date.now());
    landing(path, store).click();
    expect(store.getItem(key)).toBeNull();
    expect(await card(store, { status: 'create_account' })).toEqual(await card(storage(), { status: 'create_account' }));
    expect(overview(store)).toEqual(overview(storage()));
});

test('expired, future, unrecognised and inaccessible hints fall back on both documents', async () => {
    const state = { status: 'create_account' };
    for (const raw of ['board:' + (Date.now() - 3600000), 'scam:' + (Date.now() + 60000), 'other:' + Date.now(), 'board:bad']) {
        for (const read of [store => card(store, state), overview]) {
            const store = storage(raw);
            expect(await read(store)).toEqual(await read(storage()));
            expect(store.getItem(key)).toBeNull();
        }
    }
    const blocked = () => { throw new Error('Storage unavailable'); };
    const store = { getItem: blocked, setItem: blocked, removeItem: blocked };
    landing('/board', store).click();
    expect(await card(store, state)).toEqual(await card(storage(), state));
    expect(overview(store)).toEqual(overview(storage()));
});
