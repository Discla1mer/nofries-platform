'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { execFileSync } = require('node:child_process');
const { createDom } = require('./fixtures/dashboardDom');
const shell = require('../api/shared/protectedAssets/dashboardShell');
const registry = require('../api/shared/protectedAssets/dashboardRegistry');
const ncscClient = require('../api/shared/protectedAssets/ncscAssessmentClient');
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { createNcscQuestionnaireMetadata } = require('../api/shared/ncscQuestionnaireMetadata');
const { fixture } = require('./fixtures/dashboardFixture');
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { normaliseNcscCommand, projectNcscDetail, projectNcscSummary } = require('../api/shared/ncscAssessmentService');
const { makeVersion, stableIntent } = require('../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { ncscFixture, createClock, createContext, createCommand, saveCommand, submitCommand, allResponses } = require('./fixtures/ncscAssessmentFixture');

const SOURCE = fs.readFileSync(process.env.NOFRIES_DASHBOARD_LOADER_TEST_SOURCE ||
    path.join(__dirname, '../js/dashboard-loader.js'), 'utf8');
const ENTRY_HTML = fs.readFileSync(path.join(__dirname, '../app/dashboard.html'), 'utf8');
const GATEWAY_HTML = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const ENTRY_MARKUP = ENTRY_HTML.match(/<(main|div)\s+class="shell"([^>]*)>/);
const NOW = '2026-09-08T23:30:00.000Z';
const A = '10000000-0000-4000-8000-000000000001';
const B = '10000000-0000-4000-8000-000000000002';
const C = '10000000-0000-4000-8000-000000000003';
const GA = 'a'.repeat(64);
const GB = 'b'.repeat(64);
const GC = 'c'.repeat(64);
const ids = ['dashboardEntry', 'dashboardStatusPanel', 'dashboardHeading', 'dashboardMessage', 'dashboardStatus', 'dashboardRetry',
    'dashboardSignIn', 'dashboardSignOut', 'dashboardChooser', 'dashboardChoices', 'dashboardMore', 'dashboardApp',
    'dashboardApplicationIntegrity', 'dashboardStyleIntegrity', 'dashboardSkipLink', 'dashboardCreateAccount', 'dashboardCreateAccountLink'];

function state(selectedBindingId = A, generation = GA, extra = {}) {
    return { schemaVersion: 1, authenticated: true, purpose: 'operator_dashboard', expiresAt: '2026-09-09T00:30:00.000Z',
        generation, selectedBindingId, ...extra };
}
function listing(bindings = [A, B], nextAfterBindingId = null) {
    return { schemaVersion: 1, bindings: bindings.map(bindingId => ({ bindingId, organisationLabel: 'Organisation ' + bindingId.slice(-1) })), nextAfterBindingId };
}
function projection(name = 'Current organisation') {
    return projectDashboard(fixture({ now: NOW, name }));
}
function response(status, value, extra = {}) {
    return { status, ok: status >= 200 && status < 300, redirected: false, type: 'basic',
        headers: { get: () => 'application/json; charset=utf-8' }, json: async () => value, ...extra };
}
function deferred() {
    let resolve; let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
async function flush() { for (let index = 0; index < 35; index += 1) await Promise.resolve(); }

// This drives actual loader and shell source. The DOM/native events are controlled
// doubles: they do not establish layout, CSP/SRI enforcement or network redirects.
function harness(options = {}) {
    const dom = createDom();
    const { document, window } = dom;
    const createElement = document.createElement;
    document.createElement = tag => {
        const element = createElement(tag);
        Object.defineProperty(element, 'id', { get: () => element.getAttribute('id') || '', set: value => element.setAttribute('id', value) });
        element.contains = child => element === child || element.children.some(item => item.contains(child));
        return element;
    };
    const elements = Object.fromEntries(ids.map(id => [id, document.createElement('div')]));
    // Preserve the real entry document's landmark container when composing the
    // genuine shell; otherwise a detached mount double hides nested landmarks.
    elements.dashboardEntry = document.createElement(ENTRY_MARKUP[1]);
    const entryRole = ENTRY_MARKUP[2].match(/\brole="([^"]+)"/);
    if (entryRole) elements.dashboardEntry.setAttribute('role', entryRole[1]);
    Object.entries(elements).forEach(([id, element]) => { element.id = id; });
    const findId = (node, id) => !node ? null : node.id === id ? node : node.children.map(child => findId(child, id)).find(Boolean) || null;
    document.getElementById = id => elements[id] || findId(document.body, id);
    document.body = document.createElement('body');
    document.body.dataset.page = options.page || 'operator-dashboard';
    // Ordinary operator cases use an explicit staff document. An absent marker
    // is exercised separately, including the actual generated public documents.
    if (options.external) document.body.dataset.customerProvider = 'external';
    else if (!Object.hasOwn(options, 'provider')) document.body.dataset.customerProvider = 'staff';
    else if (options.provider !== undefined) document.body.dataset.customerProvider = options.provider;
    if (options.documentHtml) {
        document.body.dataset = {};
        const body = options.documentHtml.match(/<body\b([^>]*)>/)[1];
        for (const attribute of body.matchAll(/\bdata-([\w-]+)="([^"]*)"/g)) {
            document.body.dataset[attribute[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = attribute[2];
        }
    }
    if (options.gateway) { document.body.dataset.dashboardGateway = 'true'; elements.gatewayPublic = document.createElement('div'); }
    // Exercise the actual standalone or root gateway entry's Home links, including their
    // opt-in guard attribute; do not synthesize a route the page does not use.
    const header = document.createElement('header');
    const homeEntry = options.documentHtml || (options.gateway ? GATEWAY_HTML : ENTRY_HTML);
    function links(markup, parent) {
        return [...markup.matchAll(/<a\b([^>]*\bhref="[^"]+"[^>]*)>/g)].map(match => {
            const anchor = document.createElement('a');
            for (const attribute of match[1].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
                anchor.setAttribute(attribute[1], attribute[2] || '');
                if (attribute[1] === 'href') anchor.href = attribute[2];
                if (attribute[1].startsWith('data-')) anchor.dataset[attribute[1].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = attribute[2] || '';
            }
            parent.append(anchor); return anchor;
        });
    }
    const headerLinks = links(homeEntry.match(/<header\b[^>]*>([\s\S]*?)<\/header>/)[1], header);
    const homeLinks = headerLinks.filter(link => link.getAttribute('data-dashboard-home') !== null);
    const footer = document.createElement('footer');
    const footerLinks = links(homeEntry.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/)[1], footer);
    document.body.append(header, elements.dashboardEntry, footer);
    document.querySelectorAll = selector => document.body.querySelectorAll(selector);
    document.querySelector = selector => document.body.querySelector(selector);
    const prototype = Object.getPrototypeOf(elements.dashboardApp);
    prototype.showModal = function () { this.open = true; };
    prototype.close = function () { this.open = false; };
    prototype.removeChild = function (node) { this.children = this.children.filter(item => item !== node); node.parentElement = null; };
    elements.dashboardEntry.append(elements.dashboardStatusPanel, elements.dashboardChooser, elements.dashboardApp);
    if (options.accountMenu) {
        const menu = document.createElement('div');
        menu.id = 'dashboardAccountMenu';
        const toggle = document.createElement('button');
        toggle.id = 'dashboardAccountToggle';
        menu.append(toggle);
        elements.dashboardStatusPanel.append(menu);
    }
    document.head = document.createElement('head');
    const native = [];
    document.head.append = node => { node.parentNode = document.head; native.push(node); document.head.children.push(node); };
    document.head.removeChild = node => { document.head.children = document.head.children.filter(item => item !== node); node.parentNode = null; };
    const sri = 'sha256-' + crypto.createHash('sha256').update('approved bytes').digest('base64');
    elements.dashboardApplicationIntegrity.setAttribute('content', sri);
    elements.dashboardStyleIntegrity.setAttribute('content', sri);
    window.location.hash = options.hash || '';
    window.location.search = '?tenant=must-not-survive';
    window.location.assign = jest.fn();
    window.crypto = options.noCrypto ? undefined : { randomUUID: jest.fn(() => crypto.randomUUID()) };
    window.setTimeout = setTimeout;
    window.clearTimeout = clearTimeout;
    const listeners = {};
    const originalAdd = window.addEventListener;
    window.addEventListener = (name, callback) => { (listeners[name] ||= []).push(callback); originalAdd(name, callback); };
    const requests = [];
    const fetch = jest.fn((url, init) => {
        // These cases drive the separate-read fallback. The waterfall fixture drives the combined route.
        if (url.startsWith('/api/dashboard/modules/overview?view=first-paint')) return Promise.resolve(response(404, { code: 'dashboard_not_found' }));
        const work = deferred();
        requests.push({ url, init, ...work });
        return work.promise;
    });
    const mounts = [], ncscMounts = [], improvementMounts = [];
    const factory = { validate: jest.fn(shell.validate), mount: jest.fn((root, model, config) => {
        const controller = shell.mount(root, model, config);
        const destroy = jest.spyOn(controller, 'destroy');
        mounts.push({ root, model, config, controller, destroy });
        return controller;
    }) };
    const context = vm.createContext({ document, window, fetch, TextEncoder, AbortController, Date, console: { log: jest.fn(), error: jest.fn() } });
    const source = options.documentHtml ? options.documentHtml.match(/<script id="dashboardRuntime">([\s\S]*?)<\/script>/)[1] : options.source || SOURCE;
    vm.runInContext(source, context, { filename: 'dashboard-loader.js' });
    async function reply(index, status, value, extra) {
        expect(requests[index]).toBeDefined();
        requests[index].resolve(response(status, value, extra));
        await flush();
    }
    function load(index, fail = false) {
        const node = native[index];
        expect(node).toBeDefined();
        if (node.tagName === 'SCRIPT' && !options.noFactory) {
            window.NoFriesDashboard = factory;
            if (options.improvement) window.NoFriesImprovementActionPlanClient = { mount: (root, input) => {
                const controller = require('../api/shared/protectedAssets/improvementActionPlanClient').mount(root, { ...input,
                    request: async (path, body) => { const result = await input.request(path, body);
                        return JSON.parse(JSON.stringify(result)); },
                    ...(input.sourceAssessment ? { sourceAssessment: JSON.parse(JSON.stringify(input.sourceAssessment)) } : {}),
                    ...(input.initialTarget ? { initialTarget: JSON.parse(JSON.stringify(input.initialTarget)) } : {}) });
                improvementMounts.push({ root, input, controller }); return controller;
            } };
            if (options.cyber) {
                window.NoFriesNcscAssessmentClient = { createClient: input => ncscClient.createClient({
                    metadata: JSON.parse(JSON.stringify(input.metadata)), fetch: input.fetch,
                    ...(input.profileMetadata ? { profileMetadata: JSON.parse(JSON.stringify(input.profileMetadata)) } : {}),
                    ...(input.onAccepted ? { onAccepted: input.onAccepted } : {}) }) };
                window.NoFriesNcscQuestionnaire = { ...questionnaire, mount: (...args) => { ncscMounts.push(args); return questionnaire.mount(...args); } };
                if (options.picture) window.NoFriesOrganisationPicture = require('../api/shared/protectedAssets/organisationPicture');
            }
        }
        const callback = fail ? node.onerror : node.onload;
        if (callback) callback();
    }
    async function open(value = state(), name = 'Current organisation', first = requests.length ? requests.length - 1 : 0) {
        await reply(first, 200, value);
        await reply(first + 1, 200, listing());
        if (value.selectedBindingId === null) return;
        await reply(first + 2, 200, projection(name));
        const index = native.length - 2;
        load(index); load(index + 1); await flush();
        await reply(first + 3, 200, value);
    }
    function click(id) { const node = elements[id]; node.click(); if (node.onclick) node.onclick(); }
    function linkClick(anchor, extra = {}) {
        const event = { currentTarget: anchor, target: anchor, button: 0, ctrlKey: false, metaKey: false, shiftKey: false,
            altKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
        for (const callback of anchor.events.click || []) callback(event);
        if (!event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && !(event.button > 0) &&
            (!anchor.getAttribute('target') || anchor.getAttribute('target') === '_self') && anchor.getAttribute('download') === null) window.location.assign(anchor.href);
        return event;
    }
    function homeClick(index = 0, extra = {}) { return linkClick(homeLinks[index], extra); }
    return { ...dom, elements, native, requests, fetch, reply, load, open, factory, mounts, ncscMounts, improvementMounts, click, homeLinks, homeClick, headerLinks, footerLinks, linkClick,
        event: (name, data) => (listeners[name] || []).forEach(callback => callback(data)),
        get status() { return document.body.dataset.dashboardState; } };
}

beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date(NOW)); });
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

describe('selected-organisation readiness pages', () => {
    test.each(registry.readinessChecks)('$label reads and saves its own generation-bound answers', async tool => {
        const h = harness({ hash: '#' + tool.route });
        const session = state(A, GA, { purpose: 'customer' });
        const model = JSON.parse(JSON.stringify(projection()));
        model.modules.push({ key: tool.key, state: 'ready' });
        const mount = jest.fn();
        Object.defineProperty(Object.getPrototypeOf(h.elements.dashboardApp), 'isConnected', {
            get() { return h.elements.dashboardApp.contains(this); }
        });
        h.window.NoFriesCheckHeadlines = require('../api/shared/protectedAssets/checkHeadlines');
        h.window.NoFriesEssentialEightMl1Content = require('../api/shared/tools/essentialEightMl1Content');
        h.window.NoFriesNzPrivacyContent = require('../api/shared/tools/nzPrivacyContent');
        h.window.NoFriesAuPrivacyCheckContent = require('../api/shared/tools/auPrivacyContent');
        h.window.NoFriesDashboardRegistry = registry;
        h.window[tool.component] = { mount };
        await flush();
        await h.reply(0, 200, session); await h.reply(1, 200, listing());
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
        await h.reply(3, 200, session);
        const path = '/api/dashboard/tools/' + tool.route;
        expect(h.requests[4].url).toBe(path);
        const envelope = { schemaVersion: 1, module: tool.key, records: [], answers: null };
        await h.reply(4, 200, envelope);
        expect(mount).toHaveBeenCalledTimes(1);
        const options = mount.mock.calls[0][1];
        expect(options.answers).toEqual({ answers: {} });
        expect(options.canWrite).toBe(true);
        expect(h.elements.dashboardApp.querySelector('.check-headline')).toBeNull();
        const id = { essential_eight_ml1: 'ml1-os-find', nz_privacy: 'ipp1', au_privacy: 'app1' }[tool.key];
        const payload = { answers: { [id]: 'yes' } };
        const first = options.save(payload); await flush();
        expect(h.requests[5].url).toBe(path);
        expect(JSON.parse(h.requests[5].init.body)).toEqual({ action: 'answers', expectedUpdatedAt: null, payload });
        const answers = { payload, updatedAt: NOW };
        await h.reply(5, 200, { ...envelope, answers }); await expect(first).resolves.toBe(true);
        expect(h.elements.dashboardApp.querySelector('.check-headline').textContent).toMatch(/^1 of \d+ practices in place/);
        const next = options.save(payload); await flush();
        expect(JSON.parse(h.requests[6].init.body).expectedUpdatedAt).toBe(NOW);
        const conflict = expect(next).rejects.toThrow('tool_records_conflict');
        await h.reply(6, 409, { code: 'tool_records_conflict', tools: { ...envelope, answers } });
        await conflict;
        expect(h.elements.dashboardApp.querySelector('.check-headline')).toBeNull();
        await expect(options.save(payload)).rejects.toThrow();
        await h.mounts[0].controller.navigate('overview'); await flush();
        const request = h.requests.at(-1);
        expect(request.url).toBe(path);
        expect(request.init.method).toBe('GET');
        expect(request.init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        await h.reply(h.requests.length - 1, 200, { ...envelope, answers: { ...answers, updatedAt: '2026-12-08T23:59:59.000Z' } });
        const card = h.elements.dashboardApp.querySelector('.overview-check');
        expect(card.textContent).toContain(tool.label);
        expect(card.textContent).toContain('Saved 9 Dec 2026');
        expect(card.textContent).toMatch(/1 of \d+ practices in place/);
        expect(card.querySelector('a').href).toBe('#' + tool.route);
        h.window.dispatch('pagehide');
    });
});

describe('mounted retained Improvement Plan', () => {
    async function ready(h) {
        await flush(); await h.reply(0, 200, state()); await h.reply(1, 200, listing());
        const model = JSON.parse(JSON.stringify(projection()));
        model.modules.find(item => item.key === 'improvement_plan').state = 'ready';
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
        return model;
    }
    function empty(model) {
        return { schemaVersion: 1, scope: { tenantId: fixture().scope.tenantId,
            organisationId: model.context.organisationId }, asOf: NOW, plans: [], nextAfterPlanId: null };
    }
    // #1000: evidence file helpers reach the plan client only when the session offers uploads.
    async function evidenceReady(h, session) {
        await flush(); await h.reply(0, 200, session); await h.reply(1, 200, listing());
        const model = JSON.parse(JSON.stringify(projection()));
        model.modules.find(item => item.key === 'improvement_plan').state = 'ready';
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
        await h.reply(3, 200, session); await h.reply(4, 200, empty(model));
        expect(h.improvementMounts).toHaveLength(1); return h.improvementMounts[0].input;
    }
    // #1103: uploads also need paid NIST or ISO access, which the Cyber Security module reports.
    async function evidencePaidReady(h, session, paidFrameworks) {
        await flush(); await h.reply(0, 200, session); await h.reply(1, 200, listing());
        const model = JSON.parse(JSON.stringify(projection()));
        ['cyber_security', 'improvement_plan'].forEach(key => { model.modules.find(item => item.key === key).state = 'ready'; });
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
        await h.reply(3, 200, { schemaVersion: 1, context: model.context, generatedAt: model.generatedAt, module: model.modules.find(item => item.key === 'cyber_security'),
            summary: { state: 'empty', attention: [], metrics: [] }, services: [], admissionGranted: false, providerAccessGranted: false,
            metadata: createNcscQuestionnaireMetadata(), presentationMode: 'editable', paidFrameworks });
        await h.reply(4, 200, session);
        const at = h.requests.findIndex(item => /^\/api\/dashboard\/improvement\/plans\?limit=/.test(item.url));
        await h.reply(at, 200, empty(model));
        expect(h.improvementMounts).toHaveLength(1); return h.improvementMounts[0].input;
    }
    test.each([['no paid access', [], false], ['paid NIST access', [0], true], ['paid ISO access', [1], true]])('#1103: with %s the plan client %s evidence helpers', async (_, included, offered) => {
        const registry = require('../api/shared/protectedAssets/dashboardRegistry');
        const h = harness({ cyber: true, improvement: true, hash: '#improvement-plan' });
        h.window.NoFriesDashboardRegistry = registry;
        const grants = included.map(i => { const { moduleId, profileId, version } = registry.paidFrameworks[i]; return { moduleId, profileId, version }; });
        const input = await evidencePaidReady(h, state(A, GA, { purpose: 'customer', evidenceUploadsAvailable: true }), grants);
        expect(input.evidenceUploads === true).toBe(offered);
        expect(typeof input.uploadEvidence === 'function').toBe(offered);
        h.window.dispatch('pagehide');
    });
    test('#1000: without evidenceUploadsAvailable the plan client gets no evidence helpers', async () => {
        const h = harness({ improvement: true, hash: '#improvement-plan' });
        const input = await evidenceReady(h, state(A, GA, { purpose: 'customer' }));
        expect(input.evidenceUploads).toBeUndefined(); expect(input.uploadEvidence).toBeUndefined();
        expect(input.readEvidence).toBeUndefined(); expect(input.downloadEvidence).toBeUndefined();
    });
    test('#1000: evidenceUploadsAvailable sends the raw file with the current generation and reads status as JSON', async () => {
        const registry = require('../api/shared/protectedAssets/dashboardRegistry');
        const h = harness({ cyber: true, improvement: true, hash: '#improvement-plan' });
        h.window.NoFriesDashboardRegistry = registry;
        const { moduleId, profileId, version } = registry.paidFrameworks[0];
        const input = await evidencePaidReady(h, state(A, GA, { purpose: 'customer', evidenceUploadsAvailable: true }), [{ moduleId, profileId, version }]);
        expect(input.evidenceUploads).toBe(true);
        const file = { name: 'proof.pdf', size: 4, type: 'application/pdf' }, count = h.requests.length;
        const uploaded = input.uploadEvidence('/api/dashboard/evidence/upload?level=Internal', file, 'application/pdf'); await flush();
        const sent = h.requests[count];
        expect(sent.url).toBe('/api/dashboard/evidence/upload?level=Internal');
        expect(sent.init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', body: file });
        expect(sent.init.headers).toEqual({ Accept: 'application/json', 'Content-Type': 'application/pdf', 'X-NoFries-Dashboard-Generation': GA });
        await h.reply(count, 201, { schemaVersion: 1, evidence: { artefactId: 'evidence-1' } });
        expect(await uploaded).toEqual({ status: 201, value: { schemaVersion: 1, evidence: { artefactId: 'evidence-1' } } });
        await expect(input.uploadEvidence('/api/dashboard/other', file, 'application/pdf')).rejects.toThrow();
        const read = input.readEvidence('evidence:1 a'); await flush();
        expect(h.requests[count + 1].url).toBe('/api/dashboard/evidence?artefactId=evidence%3A1%20a');
        expect(h.requests[count + 1].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        await h.reply(count + 1, 403, { code: 'evidence_access_denied' });
        expect(await read).toEqual({ status: 403, value: { code: 'evidence_access_denied' } });
        expect(h.status).not.toBe('error');
    });
    test('#1041: assessmentReportAvailable is refused outside a customer session', async () => {
        const h = harness({ improvement: true, hash: '#improvement-plan' });
        await flush(); await h.reply(0, 200, state(A, GA, { assessmentReportAvailable: true }));
        expect(h.requests).toHaveLength(1);
    });
    test('#1041: assessmentReportAvailable is accepted in a customer session', async () => {
        const h = harness({ improvement: true, hash: '#improvement-plan' });
        const input = await evidenceReady(h, state(A, GA, { purpose: 'customer', assessmentReportAvailable: true }));
        expect(input.evidenceUploads).toBeUndefined(); expect(h.status).not.toBe('error');
    });
    test('#1000: evidenceUploadsAvailable is refused outside a customer session', async () => {
        const h = harness({ improvement: true, hash: '#improvement-plan' });
        await flush(); await h.reply(0, 200, state(A, GA, { evidenceUploadsAvailable: true }));
        expect(h.requests).toHaveLength(1);
    });
    test.each([[{ naReviewAvailable: true }, 1], [{ naReviewAvailable: 'true', purpose: 'customer' }, 1], [{ naReviewAvailable: true, purpose: 'customer' }, 2]])(
        '#1008: naReviewAvailable %p is accepted only as true in a customer session', async (extra, count) => {
            const h = harness({ improvement: true, hash: '#improvement-plan' });
            await flush(); await h.reply(0, 200, state(A, GA, extra)); await flush();
            expect(h.requests.length >= 2).toBe(count === 2);
        });
    test('the genuine mounted client uses the selected generation and persisted index without Cyber access', async () => {
        const h = harness({ improvement: true, hash: '#improvement-plan' }), model = await ready(h);
        expect(h.requests[3].url).toBe('/api/dashboard/session'); await h.reply(3, 200, state());
        expect(h.mounts[0].config.mountImprovement).toEqual(expect.any(Function));
        expect(h.requests[4].url).toMatch(/^\/api\/dashboard\/improvement\/plans(?:\?|$)/);
        expect(h.requests[4].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        expect(h.requests[4].init.credentials).toBe('same-origin');
        await h.reply(4, 200, empty(model));
        expect(h.improvementMounts).toHaveLength(1);
        expect(await h.improvementMounts[0].controller.ready).toBe(true);
        expect(h.elements.dashboardApp.textContent).not.toContain('workspace is coming next');
        expect(h.elements.dashboardApp.querySelector('[aria-label="Saved improvement plans"]')).not.toBeNull();
        expect(h.elements.dashboardApp.querySelector('img').src).toBe('/images/illustrations/plan-empty.webp');
        expect(h.requests.some(item => item.url.includes('/ncsc/'))).toBe(false);
        h.window.dispatch('pagehide');
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.improvementMounts[0].input.isCurrent()).toBe(false);
    });
    test('a ready projection cannot fall back to a missing client implementation', async () => {
        const h = harness({ hash: '#improvement-plan' }); await ready(h);
        expect(h.status).toBe('unavailable'); expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.requests).toHaveLength(3);
    });
    test.each([401, 403])('an index %s clears the mounted shell through the canonical failure path', async status => {
        const h = harness({ improvement: true, hash: '#improvement-plan' }); await ready(h);
        await h.reply(3, 200, state()); await h.reply(4, status, { code: 'improvement_list_access_denied' });
        expect(h.status).toBe(status === 401 ? 'expired' : 'denied');
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
    });
    test('a late plan index cannot disclose after page teardown', async () => {
        const h = harness({ improvement: true, hash: '#improvement-plan' }), model = await ready(h);
        await h.reply(3, 200, state()); h.window.dispatch('pagehide'); await h.reply(4, 200, empty(model));
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.requests).toHaveLength(5);
    });
    test.each([['valid', true], ['invalid', false]])('a 200 plan index with a %s body moves the footer information time only when accepted', async (_, valid) => {
        const h = harness({ improvement: true, hash: '#improvement-plan' }), model = await ready(h);
        await h.reply(3, 200, state());
        const stamp = () => h.elements.dashboardApp.querySelector('.dashboard-provenance').querySelector('time');
        const before = stamp().dateTime;
        jest.setSystemTime(new Date('2026-09-08T23:49:00.000Z'));
        await h.reply(4, 200, valid ? empty(model) : { ...empty(model), schemaVersion: 2 });
        await h.improvementMounts[0].controller.ready;
        expect(stamp().dateTime).toBe(valid ? '2026-09-08T23:49:00.000Z' : before);
        h.window.dispatch('pagehide');
    });
    test('an unready module never installs the controller or requests retained plan data', async () => {
        const h = harness({ improvement: true, hash: '#improvement-plan' }); await flush(); await h.open();
        expect(h.mounts[0].config.mountImprovement).toBeUndefined();
        expect(h.improvementMounts).toHaveLength(0);
        expect(h.requests.some(item => item.url.includes('/improvement/'))).toBe(false);
        h.window.dispatch('pagehide');
    });
});

describe('consultant client setup', () => {
    const consultant = () => state(A, GA, { purpose: 'customer', accountType: 'consultant', clientSetupAvailable: true });
    const csrfToken = 'c'.repeat(43);
    async function portfolio(options = {}) {
        const h = harness({ hash: '#organisations', provider: undefined, ...options });
        await flush();
        await h.reply(0, 200, consultant()); await h.reply(1, 200, listing([A]));
        expect(h.requests[2].url).toBe('/api/customer-signup/clients'); return h;
    }
    // Setup commands stay in the form; saved incomplete organisations now
    // appear beside ready directory bindings in the single chooser list.
    const buttons = h => h.document.getElementById('clientSetupControls').querySelectorAll('button')
        .concat(h.elements.dashboardChoices.querySelectorAll('.client-workspace-row').flatMap(row => row.querySelectorAll('button')));
    test.each([401, 403])('account-owner caption is cleared when a current session read returns %s', async status => {
        const h = await portfolio();
        await h.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 3, clients: [] } });
        expect(h.elements.dashboardHeading.textContent).toBe('Your consultant account');
        expect(h.elements.dashboardMessage.textContent).toContain('Choose your own or a client organisation');
        expect(h.elements.dashboardStatus.textContent).toContain('Account owner');
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Add organisation');
        h.event('focus'); await flush();
        expect(h.requests[3].init.method).toBe('GET');
        await h.reply(3, status, { code: 'synthetic_access_unavailable' });
        expect(h.status).toBe(status === 401 ? 'expired' : 'denied');
        expect(h.elements.dashboardStatus.textContent).not.toContain('Account owner');
        expect(h.document.getElementById('clientSetupControls')).toBeNull();
        expect(h.requests.every(r => r.init.method === 'GET')).toBe(true);
    });
    async function savedAcceptance() {
        const h = await portfolio();
        await h.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 1, clients: [
            { requestId: C, organisationName: 'Saved client', status: 'pending' },
            { requestId: B, organisationName: 'Other client', status: 'pending' }
        ] } });
        buttons(h).find(b => (b.getAttribute('aria-label') || b.textContent) === 'Resume setup: Saved client').click(); await flush();
        expect(JSON.parse(h.requests[3].init.body)).toEqual({ action: 'resume', requestId: C });
        return h;
    }
    const offeredTerms = () => ({ csrfToken, state: { status: 'terms', termsText: 'Synthetic terms', scheduleText: 'Synthetic schedule',
        termsVersion: 'synthetic', termsDigest: GA, scheduleId: 'synthetic-schedule', scheduleDigest: GB } });
    const pendingClient = (requestId = C, token = csrfToken) => ({ csrfToken: token, state: { status: 'clients', remaining: 2,
        clients: [{ requestId, organisationName: 'Saved client', status: 'pending' }] } });
    async function acceptingClient() {
        const h = await savedAcceptance(); await h.reply(3, 200, offeredTerms());
        // Resuming an existing draft shows the steps but no new "Draft saved" announcement.
        expect(h.document.getElementById('clientSetupControls').querySelector('.client-workspace-status').textContent).toBe('');
        expect(h.document.getElementById('clientSetupControls').querySelector('.client-draft-steps')).not.toBeNull();
        h.document.getElementById('clientSetupControls').querySelector('input').checked = true;
        buttons(h).find(b => b.textContent === 'Accept and create client dashboard').click(); await flush();
        expect(h.requests[4].init.method).toBe('GET'); return h;
    }
    // Alternate capacities are synthetic transport fixtures, not approved plans.
    const clientQuota = (used, remaining) => ({ csrfToken, state: { status: 'clients', remaining,
        clients: Array.from({ length: used }, (_, index) => ({
            requestId: '20000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
            organisationName: 'Synthetic quota client ' + (index + 1),
            status: ['ready', 'pending', 'details_required'][index % 3]
        })) } });
    test.each([
        { used: 0, remaining: 0 }, { used: 0, remaining: 1 },
        { used: 1, remaining: 0 }, { used: 1, remaining: 1 },
        { used: 2, remaining: 1 }, { used: 4, remaining: 0 },
        { used: 5, remaining: 0 }, { used: 5, remaining: 3 },
        { used: 0, remaining: Number.MAX_SAFE_INTEGER },
        { used: 5, remaining: Number.MAX_SAFE_INTEGER - 5 }
    ])('valid server list renders $used saved clients with $remaining slots remaining', async ({ used, remaining }) => {
        const h = await portfolio(); await h.reply(2, 200, clientQuota(used, remaining));
        const controls = h.document.getElementById('clientSetupControls');
        expect(controls.textContent).not.toContain('Your starter account includes up to');
        if (remaining > 0) expect(controls.textContent).toContain('You can add ' + remaining +
            (remaining === 1 ? ' more client organisation.' : ' more client organisations.'));
        expect(controls.textContent).not.toMatch(/slots? remain|no limit on active clients/);
        expect(controls.textContent).not.toMatch(/access period|expir|trial/i); // Nothing tells a customer the account ends.
        const incomplete = clientQuota(used, remaining).state.clients.filter(client => client.status !== 'ready');
        const savedRows = h.elements.dashboardChoices.querySelectorAll('.client-workspace-row');
        expect(savedRows).toHaveLength(incomplete.length);
        expect(savedRows.map(row => row.dataset.requestId)).toEqual(incomplete.map(client => client.requestId));
        for (const client of incomplete) expect(h.elements.dashboardChoices.textContent).toContain(client.organisationName);
        for (const client of clientQuota(used, remaining).state.clients.filter(client => client.status === 'ready')) {
            expect(h.elements.dashboardChoices.textContent).not.toContain(client.organisationName);
        }
        expect(buttons(h).some(b => b.textContent === (used ? 'Add organisation' : 'Add your first client'))).toBe(remaining > 0);
        expect(buttons(h).some(b => b.textContent === 'Retry')).toBe(false);
        if (remaining === 0) expect(controls.textContent).toContain('You cannot add more client organisations.');
        if (remaining === 0) expect(controls.textContent).not.toContain('Add a client to review');
        expect(h.requests.every(r => r.init.method === 'GET')).toBe(true);
    });
    test('additional directory bindings replace the first-client label, even on a quiet refresh', async () => {
        const h = await portfolio();
        await h.reply(2, 200, clientQuota(0, 2));
        const add = buttons(h).find(b => b.textContent === 'Add your first client');
        expect(add).toBeDefined();
        h.event('focus'); await flush();
        await h.reply(3, 200, consultant()); await h.reply(4, 200, listing([A, B]));
        await h.reply(5, 200, consultant());
        expect(add.textContent).toBe('Add organisation');
    });
    test('an incomplete directory cannot establish a first client', async () => {
        const h = harness({ hash: '#organisations' }); await flush();
        await h.reply(0, 200, consultant()); await h.reply(1, 200, listing([A], A));
        await h.reply(2, 200, clientQuota(0, 2));
        expect(buttons(h).map(b => b.textContent)).toEqual(['Add organisation']);
    });
    const readerClients = (count, nextCursor = null, start = 1) => ({ csrfToken, state: {
        status: 'clients_read_only', remaining: null, nextCursor, clients: Array.from({length:count},(_,index)=>({
            requestId:'40000000-0000-4000-8000-'+String(start+index).padStart(12,'0'),
            organisationName:'Read-only client '+(start+index),status:index%2?'details_required':'pending'
        }))
    }});
    test.each([0,4,50])('reader-floor list with %s saved setups renders records without lifecycle actions or access claims',async count=>{
        const h=await portfolio();await h.reply(2,200,readerClients(count));
        const controls=h.document.getElementById('clientSetupControls');
        expect(controls.textContent).toContain('Further setup steps are currently unavailable');
        expect(h.elements.dashboardChoices.querySelectorAll('.client-workspace-row')).toHaveLength(count);
        expect(h.elements.dashboardChoices.children.filter(node=>node.getAttribute('data-binding-id'))).toHaveLength(1);
        expect(buttons(h).some(button=>/Add your first client|Add organisation|Continue|Accept|Complete|Retry previous/.test(button.textContent))).toBe(false);
        expect(controls.querySelector('input')).toBeNull();expect(controls.querySelector('form')).toBeNull();
        expect(controls.textContent).not.toContain('no product limit');expect(h.requests.every(request=>request.init.method==='GET')).toBe(true);
    });
    test('reader-floor More and First pages remain bounded reads and retain authorised directory choices',async()=>{
        const h=await portfolio();await h.reply(2,200,readerClients(50,'reader_page_2'));
        buttons(h).find(button=>button.textContent==='More saved setups').click();await flush();
        expect(h.requests[3].url).toBe('/api/customer-signup/clients?cursor=reader_page_2');
        await h.reply(3,200,readerClients(4,null,51));
        expect(h.elements.dashboardChoices.querySelectorAll('.client-workspace-row')).toHaveLength(4);
        expect(h.elements.dashboardChoices.textContent).toContain('Read-only client 54');
        expect(buttons(h).some(button=>button.textContent==='More saved setups')).toBe(false);
        buttons(h).find(button=>button.textContent==='First saved setups').click();await flush();
        expect(h.requests[4].url).toBe('/api/customer-signup/clients');await h.reply(4,200,readerClients(50,'reader_page_2'));
        expect(h.elements.dashboardChoices.querySelectorAll('.client-workspace-row')).toHaveLength(50);
        expect(buttons(h).some(button=>button.textContent==='First saved setups')).toBe(false);
        expect(h.elements.dashboardChoices.children.filter(node=>node.getAttribute('data-binding-id'))).toHaveLength(1);
        expect(h.requests.every(request=>request.init.method==='GET')).toBe(true);
    });
    test('reader-floor saved setups leave authorised selection and Return to organisations usable',async()=>{
        const h=await portfolio();await h.reply(2,200,readerClients(4));
        h.elements.dashboardChoices.children.find(node=>node.getAttribute('data-binding-id')===A).click();await flush();
        expect(JSON.parse(h.requests[3].init.body)).toMatchObject({bindingId:A,expectedGeneration:GA});
        await h.reply(3,200,{schemaVersion:1,generation:GB,selectedBindingId:A});
        const selected={...consultant(),generation:GB};await h.open(selected,'Authorised own workspace',4);
        expect(h.status).toBe('ready');
        h.document.getElementById('consultantPortfolioControls').onclick();await flush();
        await h.reply(8,200,selected);await h.reply(9,200,listing([A]));await h.reply(10,200,readerClients(4));
        expect(h.status).toBe('selection');expect(String(h.window.location.hash)).toMatch(/#organisations$/);
        expect(buttons(h).some(button=>/Add your first client|Add organisation|Continue|Accept/.test(button.textContent))).toBe(false);
        expect(h.requests.filter(request=>request.init.method==='POST')).toHaveLength(1);
    });
    test.each(['draft','pending'])('reader-floor response discards a cached %s after fresh return without submitting it',async kind=>{
        const {h}=await unfinished();
        if(kind==='pending'){
            const form=h.document.getElementById('clientSetupControls').querySelector('form');
            for(const submit of form.events.submit)submit({preventDefault(){}});await flush();
        }
        const posts=h.requests.filter(request=>request.init.method==='POST').length,index=h.requests.length;
        h.event('pagehide');h.event('pageshow',{persisted:true});await flush();
        await h.reply(index,200,consultant());await h.reply(index+1,200,listing([A]));await h.reply(index+2,200,readerClients(4));
        const controls=h.document.getElementById('clientSetupControls');
        expect(controls.querySelector('form')).toBeNull();expect(controls.querySelector('input')).toBeNull();
        expect(buttons(h).some(button=>/Add your first client|Add organisation|Continue|Accept|Retry previous|Check and resume/.test(button.textContent))).toBe(false);
        expect(h.requests.filter(request=>request.init.method==='POST')).toHaveLength(posts);
        if(kind==='pending')await h.reply(3,200,offeredTerms());
        expect(buttons(h).some(button=>button.textContent==='Accept and create client dashboard')).toBe(false);
    });
    test('setup read-only removes existing saved-row actions while preserving authorised ready choices',async()=>{
        const h=await portfolio();
        await h.reply(2,200,{csrfToken,state:{status:'clients',remaining:1,clients:[
            {requestId:C,organisationName:'Saved pending client',status:'pending'},
            {requestId:B,organisationName:'Saved incomplete client',status:'details_required'}
        ]}});
        const ready=h.elements.dashboardChoices.children.find(node=>node.getAttribute('data-binding-id')===A);
        const rows=h.elements.dashboardChoices.querySelectorAll('.client-workspace-row');
        expect(rows).toHaveLength(2);expect(rows.flatMap(row=>row.querySelectorAll('button'))).toHaveLength(2);
        buttons(h).find(button=>button.getAttribute('aria-label')==='Resume setup: Saved pending client').click();await flush();
        await h.reply(3,200,{csrfToken,state:{status:'setup_read_only'}});
        expect(h.elements.dashboardChoices.querySelectorAll('.client-workspace-row')).toHaveLength(2);
        expect(rows.flatMap(row=>row.querySelectorAll('button'))).toHaveLength(0);
        expect(h.elements.dashboardChoices.textContent).toContain('Saved pending client');
        expect(h.elements.dashboardChoices.textContent).toContain('Saved incomplete client');
        expect(h.elements.dashboardChoices.children.find(node=>node.getAttribute('data-binding-id')===A)).toBe(ready);
        expect(ready.disabled).not.toBe(true);ready.click();await flush();
        expect(h.requests[4].url).toBe('/api/dashboard/selection');
        expect(JSON.parse(h.requests[4].init.body)).toMatchObject({bindingId:A,expectedGeneration:GA});
        expect(h.requests.filter(request=>request.url==='/api/customer-signup/clients'&&request.init.method==='POST')).toHaveLength(1);
    });
    test('setup read-only response offers only a list readback and discards the completed command',async()=>{
        const {h}=await submittedClient();await h.reply(3,200,{csrfToken,state:{status:'setup_read_only'}});
        const controls=h.document.getElementById('clientSetupControls');
        expect(controls.textContent).toContain('Further setup steps are currently unavailable');
        expect(buttons(h).map(button=>button.textContent)).toEqual(['Back to saved setups']);
        buttons(h)[0].click();await flush();expect(h.requests[4].init.method).toBe('GET');
        expect(h.requests[4].url).toBe('/api/customer-signup/clients');await h.reply(4,200,readerClients(4));
        expect(h.requests.filter(request=>request.init.method==='POST')).toHaveLength(1);
    });
    test('read-only consent preflight cannot submit acceptance from an earlier writable terms view',async()=>{
        const h=await acceptingClient(),value=pendingClient();
        value.state.status='clients_read_only';value.state.remaining=null;value.state.nextCursor=null;
        await h.reply(4,200,value);
        expect(h.requests).toHaveLength(5);
        expect(h.requests.filter(request=>request.init.method==='POST')).toHaveLength(1);
        expect(buttons(h).some(button=>button.textContent==='Accept and create client dashboard')).toBe(false);
        const text=h.document.getElementById('clientSetupControls').textContent;
        expect(text).not.toContain('cannot be added'); // Nothing closes additions by date; read-only lists say nothing about it.
        expect(text).not.toMatch(/access period|expir|trial/i);
    });
    test('setup read-only response prevents a detached old form from resubmitting its lifecycle command',async()=>{
        const {h}=await unfinished(),form=h.document.getElementById('clientSetupControls').querySelector('form');
        for(const submit of form.events.submit)submit({preventDefault(){}});await flush();
        await h.reply(3,200,{csrfToken,state:{status:'setup_read_only'}});
        for(const submit of form.events.submit)submit({preventDefault(){}});await flush();
        expect(h.requests).toHaveLength(4);
    });
    test.each([
        value=>{value.state.remaining=1;},value=>{delete value.state.nextCursor;},
        value=>{value.state.nextCursor='../foreign';},value=>{value.state.clients=readerClients(51).state.clients;},
        value=>{value.state.clients.push(value.state.clients[0]);},value=>{value.state.authorityGranted=true;}
    ])('malformed reader-floor client projection %# grants no setup controls',async change=>{
        const h=await portfolio(),value=readerClients(1);change(value);await h.reply(2,200,value);
        expect(buttons(h).some(button=>/Add your first client|Add organisation|Continue|Accept/.test(button.textContent))).toBe(false);
        expect(h.elements.dashboardChoices.querySelectorAll('.client-workspace-row')).toHaveLength(0);
        expect(h.requests.every(request=>request.init.method==='GET')).toBe(true);
    });
    test('saved actions beyond three rows use only their authoritative request IDs', async () => {
        const h = await portfolio(), value = clientQuota(5, 3); await h.reply(2, 200, value);
        buttons(h).find(b => b.getAttribute('aria-label') === 'Resume setup: Synthetic quota client 5').click(); await flush();
        expect(JSON.parse(h.requests[3].init.body)).toEqual({ action: 'resume', requestId: value.state.clients[4].requestId });
        await h.reply(3, 200, { csrfToken, state: { status: 'resume_acceptance' } });
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Your terms acceptance is saved');
        expect(h.requests.filter(r => r.init.method === 'POST')).toHaveLength(1);
    });
    const malformedClientLists = [
        ['missing remaining', value => { delete value.state.remaining; }],
        ['negative remaining', value => { value.state.remaining = -1; }],
        ['fractional remaining', value => { value.state.remaining = 0.5; }],
        ['string remaining', value => { value.state.remaining = '2'; }],
        ['null remaining', value => { value.state.remaining = null; }],
        ['boolean remaining', value => { value.state.remaining = true; }],
        ['object remaining', value => { value.state.remaining = {}; }],
        ['array remaining', value => { value.state.remaining = []; }],
        ['NaN remaining', value => { value.state.remaining = NaN; }],
        ['infinite remaining', value => { value.state.remaining = Infinity; }],
        ['unsafe remaining', value => { value.state.remaining = Number.MAX_SAFE_INTEGER + 1; }],
        ['overflowing total', value => { value.state.remaining = Number.MAX_SAFE_INTEGER; }],
        ['missing clients', value => { delete value.state.clients; }],
        ['non-array clients', value => { value.state.clients = {}; }],
        ['null clients', value => { value.state.clients = null; }],
        ['unexpected quota field', value => { value.state.quota = 3; }],
        ['unknown list status', value => { value.state.status = 'unknown'; }],
        ['augmented envelope', value => { value.proof = 'synthetic-untrusted'; }],
        ['missing CSRF', value => { delete value.csrfToken; }],
        ['invalid CSRF', value => { value.csrfToken = 'synthetic-invalid'; }],
        ['null client row', value => { value.state.clients[0] = null; }],
        ['array client row', value => { value.state.clients[0] = []; }],
        ['missing request ID', value => { delete value.state.clients[0].requestId; }],
        ['invalid request ID', value => { value.state.clients[0].requestId = 'synthetic-invalid'; }],
        ['empty client label', value => { value.state.clients[0].organisationName = ''; }],
        ['control-character client label', value => { value.state.clients[0].organisationName = 'Synthetic\u0000label'; }],
        ['unknown client status', value => { value.state.clients[0].status = 'activated'; }],
        ['augmented client row', value => { value.state.clients[0].grant = 'synthetic-untrusted'; }],
        ['duplicate request ID', value => { value.state.clients.push({ ...value.state.clients[0] }); }]
    ];
    test.each(malformedClientLists)('malformed quota list %s fails closed and retries only a read', async (_name, change) => {
        const h = await portfolio(), value = clientQuota(1, 2); change(value); await h.reply(2, 200, value);
        const controls = h.document.getElementById('clientSetupControls');
        expect(controls.textContent).toContain('We could not load your current client organisations');
        expect(h.elements.dashboardChoices.querySelectorAll('.client-workspace-row')).toHaveLength(0);
        expect(buttons(h).map(b => b.textContent)).toEqual(['Retry']);
        buttons(h)[0].click(); await flush();
        expect(h.requests[3].init.method).toBe('GET'); expect(h.requests[3].init).not.toHaveProperty('body');
        await h.reply(3, 200, clientQuota(1, 2));
        expect(controls.textContent).toContain('You can add 2 more client organisations.');
        expect(controls.textContent).not.toContain('Your starter account includes up to');
        expect(h.requests.every(r => r.init.method === 'GET')).toBe(true);
    });
    test.each(malformedClientLists)('malformed quota preflight %s never submits acceptance', async (_name, change) => {
        const h = await acceptingClient(), value = pendingClient(); change(value); await h.reply(4, 200, value);
        expect(h.requests).toHaveLength(5);
        expect(h.requests.filter(r => r.init.body && JSON.parse(r.init.body).action === 'accept')).toHaveLength(0);
        expect(h.requests.filter(r => r.init.method === 'POST')).toHaveLength(1); // Original saved-client resume only.
        expect(buttons(h).some(b => /Accept/.test(b.textContent))).toBe(false);
    });
    test.each([0, 1, 4, Number.MAX_SAFE_INTEGER - 1])
        ('alternate capacity preflight with %s remaining preserves one acceptance and repeated same-client recovery', async remaining => {
            const h = await acceptingClient(), freshCsrf = 'd'.repeat(43), value = pendingClient(C, freshCsrf);
            value.state.remaining = remaining; await h.reply(4, 200, value);
            expect(JSON.parse(h.requests[5].init.body)).toEqual({ action: 'accept', requestId: C, terms: { accepted: true,
                termsVersion: 'synthetic', termsDigest: GA, scheduleId: 'synthetic-schedule', scheduleDigest: GB } });
            expect(h.requests[5].init.headers['X-CSRF-Token']).toBe(freshCsrf);
            await h.reply(5, 503, { code: 'starter_signup_unavailable' });
            const recovery = buttons(h).find(b => b.textContent === 'Check and resume saved setup');
            recovery.click(); recovery.click(); await flush();
            expect(h.requests).toHaveLength(7);
            expect(JSON.parse(h.requests[6].init.body)).toEqual({ action: 'resume', requestId: C });
            await h.reply(6, 503, {});
            buttons(h).find(b => b.textContent === 'Check and resume saved setup').click(); await flush();
            expect(JSON.parse(h.requests[7].init.body)).toEqual({ action: 'resume', requestId: C });
            await h.reply(7, 200, { csrfToken: freshCsrf, state: { status: 'ready' } });
            expect(h.requests.filter(r => r.init.body && JSON.parse(r.init.body).action === 'accept')).toHaveLength(1);
        });
    test('identity is checked just before acceptance; failed confirmation never submits consent', async () => {
        const h = await acceptingClient();
        const controls = h.document.getElementById('clientSetupControls');
        expect(controls.getAttribute('aria-busy')).toBe('true');
        expect(buttons(h).find(b => /Accept/.test(b.textContent)).disabled).toBe(true);
        await h.reply(4, 401, { code: 'starter_reauthentication_required' });
        expect(h.requests).toHaveLength(5); expect(h.requests.filter(r => r.init.method === 'POST')).toHaveLength(1);
        expect(controls.textContent).toContain('This attempt has not submitted acceptance');
        expect(controls.querySelector('input')).toBeNull();
        expect(controls.querySelector('a').classList.contains('client-action-primary')).toBe(true);
        expect(controls.querySelector('a').href).toBe('/login?reauthenticate=1');
    });
    test('fresh preflight CSRF is used once despite repeated acceptance clicks', async () => {
        const h = await acceptingClient(), freshCsrf = 'd'.repeat(43);
        buttons(h).find(b => /Accept/.test(b.textContent)).click(); await flush(); expect(h.requests).toHaveLength(5);
        await h.reply(4, 200, pendingClient(C, freshCsrf));
        expect(JSON.parse(h.requests[5].init.body)).toMatchObject({ action: 'accept', requestId: C, terms: { accepted: true } });
        expect(h.requests[5].init.headers['X-CSRF-Token']).toBe(freshCsrf);
        await h.reply(5, 401, { code: 'starter_reauthentication_required' });
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Acceptance is not confirmed');
        expect(h.document.getElementById('clientSetupControls').textContent).not.toContain('has not submitted');
    });
    test.each(['503', 'lost acknowledgement', 'invalid state'])('uncertain acceptance %s recovers the original saved client without resubmitting consent', async outcome => {
        const h = await acceptingClient(); await h.reply(4, 200, pendingClient());
        if (outcome === 'lost acknowledgement') { h.requests[5].reject(new Error('Synthetic lost acknowledgement')); await flush(); }
        else await h.reply(5, outcome === '503' ? 503 : 200, outcome === '503' ? { code: 'starter_signup_unavailable' } : { csrfToken, state: { status: 'unconfirmed' } });
        const recovery = buttons(h).find(b => b.textContent === 'Check and resume saved setup');
        expect(recovery).toBeDefined(); expect(buttons(h).some(b => b.textContent === 'Retry')).toBe(false);
        recovery.click(); recovery.click(); await flush();
        expect(h.requests).toHaveLength(7); expect(JSON.parse(h.requests[6].init.body)).toEqual({ action: 'resume', requestId: C });
        await h.reply(6, 200, { csrfToken, state: { status: 'resume_acceptance' } });
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Your terms acceptance is saved');
        expect(h.document.getElementById('clientSetupControls').querySelector('input')).toBeNull();
        expect(h.requests.filter(r => r.init.body && JSON.parse(r.init.body).action === 'accept')).toHaveLength(1);
    });
    test('recovery with unrecorded acceptance returns the original terms with an unchecked choice', async () => {
        const h = await acceptingClient(); await h.reply(4, 200, pendingClient()); await h.reply(5, 503, {});
        buttons(h).find(b => b.textContent === 'Check and resume saved setup').click(); await flush(); await h.reply(6, 200, offeredTerms());
        expect(h.document.getElementById('clientSetupControls').querySelector('input').checked).not.toBe(true);
        expect(h.requests).toHaveLength(7);
    });
    test.each(['503', 'lost acknowledgement', 'invalid state'])('interrupted saved-client recovery %s keeps one explicit same-client action', async outcome => {
        const h = await acceptingClient(); await h.reply(4, 200, pendingClient()); await h.reply(5, 503, {});
        buttons(h).find(b => b.textContent === 'Check and resume saved setup').click(); await flush();
        if (outcome === 'lost acknowledgement') { h.requests[6].reject(new Error('Synthetic lost recovery acknowledgement')); await flush(); }
        else await h.reply(6, outcome === '503' ? 503 : 200, outcome === '503' ? {} : { csrfToken, state: { status: 'unconfirmed' } });
        expect(buttons(h)).toHaveLength(1);
        expect(buttons(h)[0].textContent).toBe('Check and resume saved setup');
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('use any recorded acceptance to finish setup');
        buttons(h)[0].click(); await flush(); expect(JSON.parse(h.requests[7].init.body)).toEqual({ action: 'resume', requestId: C });
        await h.reply(7, 200, { csrfToken, state: { status: 'ready' } });
        expect(h.requests.filter(r => r.init.body && JSON.parse(r.init.body).action === 'accept')).toHaveLength(1);
    });
    test.each(['missing target', 'augmented envelope', 'duplicate target', '403'])('invalid or denied identity preflight %s never starts an accept', async outcome => {
        const h = await acceptingClient(), value = pendingClient();
        if (outcome === 'missing target') value.state.clients[0].requestId = B;
        if (outcome === 'augmented envelope') value.proof = 'caller-supplied';
        if (outcome === 'duplicate target') { value.state.clients.push(value.state.clients[0]); value.state.remaining = 1; }
        await h.reply(4, outcome === '403' ? 403 : 200, value);
        expect(h.requests).toHaveLength(5); expect(h.requests.some(r => r.init.body && JSON.parse(r.init.body).action === 'accept')).toBe(false);
        expect(buttons(h).some(b => /Accept/.test(b.textContent))).toBe(false);
    });
    test('preflight ready readback shows completion without an acceptance write', async () => {
        const h = await acceptingClient(), value = pendingClient(); value.state.clients[0].status = 'ready';
        await h.reply(4, 200, value); expect(h.requests[5].url).toBe('/api/dashboard/session');
        expect(h.requests.filter(r => r.init.body && JSON.parse(r.init.body).action === 'accept')).toHaveLength(0);
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Client dashboard ready');
    });
    test('an abandoned identity preflight cannot submit acceptance in a changed generation', async () => {
        const h = await acceptingClient(); h.window.dispatch('focus'); await flush();
        await recheck(h, 5, { ...consultant(), generation: GB });
        await h.reply(4, 200, pendingClient());
        expect(h.requests.some(r => r.init.body && JSON.parse(r.init.body).action === 'accept')).toBe(false);
    });
    test('focus during uncertain acceptance restores explicit same-client recovery and ignores its late success', async () => {
        const h = await acceptingClient(); await h.reply(4, 200, pendingClient());
        h.window.dispatch('focus'); await flush(); await recheck(h, 6);
        const recovery = buttons(h).find(b => b.textContent === 'Check and resume saved setup'); expect(recovery).toBeDefined();
        await h.reply(5, 200, { csrfToken, state: { status: 'ready' } });
        expect(buttons(h).some(b => b.textContent === 'Back to organisations')).toBe(false);
        recovery.click(); await flush(); expect(JSON.parse(h.requests[9].init.body)).toEqual({ action: 'resume', requestId: C });
        await h.reply(9, 200, { csrfToken, state: { status: 'ready' } });
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Client dashboard ready');
        expect(h.requests.filter(r => r.init.body && JSON.parse(r.init.body).action === 'accept')).toHaveLength(1);
    });
    test('saved client acceptance requires explicit completion bound to the response despite another busy selection', async () => {
        const h = await savedAcceptance();
        buttons(h).find(b => (b.getAttribute('aria-label') || b.textContent) === 'Resume setup: Other client').click(); await flush();
        buttons(h).find(b => b.textContent === 'Add organisation').click(); await flush();
        expect(h.requests).toHaveLength(4);
        expect(h.document.getElementById('clientSetupControls').querySelector('form')).toBeNull();
        await h.reply(3, 200, { csrfToken, state: { status: 'resume_acceptance' } });
        expect(h.requests).toHaveLength(4);
        const controls = h.document.getElementById('clientSetupControls');
        expect(controls.querySelector('input')).toBeNull();
        expect(controls.textContent).toContain('Your terms acceptance is saved');
        const complete = buttons(h).find(b => b.textContent === 'Complete client setup');
        expect(complete).toBeDefined(); complete.click(); complete.click(); await flush();
        expect(h.requests).toHaveLength(5);
        expect(JSON.parse(h.requests[4].init.body)).toEqual({ action: 'resume_acceptance', requestId: C });
        expect(h.requests[4].init.headers['X-CSRF-Token']).toBe(csrfToken);
        await h.reply(4, 200, { csrfToken, state: { status: 'ready' } });
        expect(controls.textContent).toContain('Client dashboard ready');
    });
    test.each(['503', 'lost acknowledgement'])('saved client completion retains the exact command after %s', async outcome => {
        const h = await savedAcceptance();
        await h.reply(3, 200, { csrfToken, state: { status: 'resume_acceptance' } });
        buttons(h).find(b => b.textContent === 'Complete client setup').click(); await flush();
        const original = h.requests[4].init.body;
        if (outcome === '503') await h.reply(4, 503, { code: 'starter_signup_unavailable' });
        else { h.requests[4].reject(new Error('Synthetic acknowledgement lost')); await flush(); }
        buttons(h).find(b => b.textContent === 'Retry').click(); await flush();
        expect(h.requests[5].init.body).toBe(original);
        expect(JSON.parse(original)).toEqual({ action: 'resume_acceptance', requestId: C });
        await h.reply(5, 200, { csrfToken, state: { status: 'ready' } });
        expect(buttons(h).some(b => b.textContent === 'Complete client setup')).toBe(false);
    });
    test.each(['generation', 'binding'])('saved client completion cannot outlive its %s', async changed => {
        const h = await savedAcceptance();
        await h.reply(3, 200, { csrfToken, state: { status: 'resume_acceptance' } });
        const staleComplete = buttons(h).find(b => b.textContent === 'Complete client setup');
        expect(staleComplete).toBeDefined();
        h.window.dispatch('focus'); await flush();
        await recheck(h, 4, { ...consultant(), ...(changed === 'generation' ? { generation: GB } : { selectedBindingId: B }) });
        staleComplete.click(); await flush(); expect(h.requests).toHaveLength(8);
    });
    test.each([{}, { status: 'resume_acceptance', receipt: 'caller-supplied' }])
        ('client completion cannot be inferred from an unbound or augmented recovery state %j', async recovery => {
            const augmented = Object.keys(recovery).length > 0;
            const h = augmented ? await savedAcceptance() : await portfolio();
            await h.reply(augmented ? 3 : 2, 200, { csrfToken, state: augmented ? recovery : { status: 'resume_acceptance' } });
            expect(buttons(h).some(b => b.textContent === 'Complete client setup')).toBe(false);
            expect(h.requests).toHaveLength(augmented ? 4 : 3);
        });
    test('interrupted completion survives a same-authority recheck while its abandoned acknowledgement cannot replace the retry', async () => {
        const h = await savedAcceptance();
        await h.reply(3, 200, { csrfToken, state: { status: 'resume_acceptance' } });
        buttons(h).find(b => b.textContent === 'Complete client setup').click(); await flush();
        const original = h.requests[4].init.body;
        h.window.dispatch('focus'); await flush(); await recheck(h, 5);
        buttons(h).find(b => b.textContent === 'Retry previous client setup').click(); await flush();
        expect(h.requests[8].init.body).toBe(original);
        await h.reply(4, 200, { csrfToken, state: { status: 'ready' } });
        expect(buttons(h).some(b => b.textContent === 'Back to organisations')).toBe(false);
        await h.reply(8, 200, { csrfToken, state: { status: 'ready' } });
        expect(buttons(h).some(b => b.textContent === 'Back to organisations')).toBe(true);
    });
    test('client setup presents an optional NZBN with an associated accessible description', async () => {
        const h = await portfolio();
        await h.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 3, clients: [] } });
        buttons(h).find(b => b.textContent === 'Add your first client').click();
        const controls = h.document.getElementById('clientSetupControls');
        const input = controls.querySelectorAll('input').find(node => node.name === 'registrationId');
        expect(input.parentElement.tagName).toBe('LABEL');
        expect(input.parentElement.textContent).toMatch(/^NZBN \(optional\)/);
        expect(input.getAttribute('aria-label')).toBe('NZBN (optional)');
        const help = h.document.getElementById(input.getAttribute('aria-describedby'));
        expect(help).not.toBeNull();
        expect(help.textContent).toBe('The client organisation’s New Zealand Business Number, if it has one.');
        expect(input.type).toBe('text'); expect(input.required).toBe(false); expect(input.maxLength).toBe(160);
        expect(input.getAttribute('pattern')).toBeNull();
        expect(controls.textContent).not.toContain('Company registration number');
        expect(h.requests).toHaveLength(3);
    });
    test('records deliberate client details, retries the same request and requires terms acceptance', async () => {
        const h = await portfolio();
        await h.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 3, clients: [] } });
        buttons(h).find(b => b.textContent === 'Add your first client').click();
        const form = h.document.getElementById('clientSetupControls').querySelector('form');
        const values = { organisationName: 'Synthetic client', name: 'Synthetic User', role: 'Consultant', address: 'Synthetic address', registrationId: '9429000000000' };
        form.querySelectorAll('input').forEach(input => { if (input.type === 'checkbox') input.checked = true; else input.value = values[input.name]; });
        for (const submit of form.events.submit) submit({ preventDefault() {} }); await flush();
        const original = h.requests[3].init.body;
        expect(JSON.parse(original)).toMatchObject({ action: 'create', organisationName: 'Synthetic client',
            details: { registrationId: values.registrationId, authorityConfirmed: true } });
        expect(h.requests[3].init.headers['X-CSRF-Token']).toBe(csrfToken);
        await h.reply(3, 503, { code: 'starter_signup_unavailable' });
        buttons(h).find(b => b.textContent === 'Retry').click(); await flush();
        expect(h.requests[4].init.body).toBe(original);
        await h.reply(4, 200, { csrfToken, state: { status: 'terms', termsText: 'Synthetic terms', scheduleText: 'Synthetic schedule',
            termsVersion: 'synthetic', termsDigest: GA, scheduleId: 'synthetic-schedule', scheduleDigest: GB } });
        // O-002: the saved draft and the remaining steps are stated before the terms.
        const setup = h.document.getElementById('clientSetupControls');
        const status = setup.querySelector('.client-workspace-status');
        expect(status.getAttribute('role')).toBe('status');
        expect(status.textContent).toBe('Draft saved. Two steps left before this client dashboard is created.');
        expect(setup.textContent).toContain('Your consultancy’s agreement covers only your own organisation.');
        expect(setup.querySelector('.client-draft-steps').querySelectorAll('li').map(item => item.textContent)).toEqual([
            'Read the schedule and agreement below.',
            'Tick to accept, then choose Accept and create client dashboard. We may ask you to confirm your sign-in first.']);
        expect(setup.textContent).toContain('If you leave, the draft stays in your list as “Draft, not yet set up”. Choose Resume to come back.');
        const accept = buttons(h).find(b => b.textContent === 'Accept and create client dashboard');
        accept.click(); await flush(); expect(h.requests).toHaveLength(5);
        expect(status.textContent).toBe('Read and accept the terms to continue.');
        h.document.getElementById('clientSetupControls').querySelector('input').checked = true;
        accept.click(); await flush(); await h.reply(5, 200, pendingClient(JSON.parse(original).requestId));
        expect(JSON.parse(h.requests[6].init.body)).toMatchObject({ action: 'accept', requestId: JSON.parse(original).requestId,
            terms: { accepted: true, termsDigest: GA, scheduleDigest: GB } });
        await h.reply(6, 200, { csrfToken, state: { status: 'ready' } });
        expect(buttons(h).some(b => b.textContent === 'Back to organisations')).toBe(true);
    });
    test('a slow successful client write refreshes a lagging directory without repeating consent', async () => {
        const h = await acceptingClient();
        await h.reply(4, 200, pendingClient());
        await jest.advanceTimersByTimeAsync(25000);
        expect(h.requests[5].init.signal.aborted).toBe(false);
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Still saving this client setup.');
        await h.reply(5, 200, { csrfToken, state: { status: 'ready', organisationName: 'Saved client' } });
        const updated = listing([A, B]);
        updated.bindings[1].organisationLabel = 'Saved client';
        await h.reply(6, 200, consultant()); await h.reply(7, 200, listing([A]));
        await h.reply(8, 200, consultant());
        await jest.advanceTimersByTimeAsync(5000);
        await h.reply(9, 200, consultant()); await h.reply(10, 200, updated);
        expect(h.elements.dashboardChoices.textContent).not.toContain('Saved client');
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Client dashboard ready. Opening it now.');
        await h.reply(11, 200, consultant());
        // #1551: the new client opens through the same server selection as the list.
        expect(h.requests).toHaveLength(13);
        expect(h.requests.slice(6, 12).every(r => r.init.method === 'GET')).toBe(true);
        expect(h.requests[12].url).toBe('/api/dashboard/selection');
        expect(JSON.parse(h.requests[12].init.body)).toMatchObject({ bindingId: B, expectedGeneration: GA });
        expect(h.requests.filter(r => r.init.body && JSON.parse(r.init.body).action === 'accept')).toHaveLength(1);
        await h.reply(12, 200, { schemaVersion: 1, generation: GA, selectedBindingId: B });
        expect(h.requests[13].url).toBe('/api/dashboard/session');
        await h.reply(13, 200, { ...consultant(), selectedBindingId: B });
        expect(String(h.window.location.hash)).toMatch(/#overview$/);
        await jest.advanceTimersByTimeAsync(60000);
        expect(h.requests.filter(r => r.url === '/api/dashboard/selection')).toHaveLength(1);
    });
    test('a new client is not opened when the directory shows no single new row with its name', async () => {
        const h = await acceptingClient();
        await h.reply(4, 200, pendingClient());
        await h.reply(5, 200, { csrfToken, state: { status: 'ready', organisationName: 'Saved client' } });
        const other = listing([A, B]);
        other.bindings[1].organisationLabel = 'Another client';
        await h.reply(6, 200, consultant()); await h.reply(7, 200, other);
        await h.reply(8, 200, consultant());
        await jest.advanceTimersByTimeAsync(5000);
        await h.reply(9, 200, consultant()); await h.reply(10, 200, other);
        await jest.advanceTimersByTimeAsync(80000);
        expect(h.requests.some(r => r.url === '/api/dashboard/selection')).toBe(false);
        expect(h.requests.slice(6).every(r => r.init.method === 'GET')).toBe(true);
        const requests = h.requests.length;
        buttons(h).find(b => b.textContent === 'Back to organisations').click(); await flush();
        await h.reply(requests, 200, consultant()); await h.reply(requests + 1, 200, other);
        await h.reply(requests + 2, 200, { csrfToken, state: { status: 'clients', remaining: 2,
            clients: [{ requestId: C, organisationName: 'Saved client', status: 'ready' }] } });
        expect(buttons(h).map(b => b.textContent)).toContain('Add organisation');
        expect(buttons(h).map(b => b.textContent)).not.toContain('Add your first client');
    });
    test('expired consent proof presents customer sign-in instead of an endless retry', async () => {
        const h = await portfolio(); await h.reply(2, 401, { code: 'starter_reauthentication_required' });
        const controls = h.document.getElementById('clientSetupControls');
        expect(controls.querySelector('a').href).toBe('/login?reauthenticate=1');
        expect(controls.textContent).toContain('Sign in again'); expect(buttons(h)).toHaveLength(0);
        expect(controls.textContent).toContain('Adding an organisation needs a fresh sign-in to protect your account.');
        expect(controls.textContent).toContain('After you sign in, you come back to this step to add the organisation.');
    });
    test('add-organisation sign-in remembers the return and opens the add step afterwards', async () => {
        const storage = new Map();
        const sessionStorage = {
            setItem: (key, value) => storage.set(key, value),
            getItem: key => storage.has(key) ? storage.get(key) : null,
            removeItem: key => storage.delete(key)
        };
        const h = await portfolio();
        h.window.sessionStorage = sessionStorage;
        await h.reply(2, 401, { code: 'starter_reauthentication_required' });
        h.document.getElementById('clientSetupControls').querySelector('a').click();
        expect(sessionStorage.getItem('nofries-return-add-organisation')).toBe('1');
        const back = await portfolio();
        back.window.sessionStorage = sessionStorage;
        await back.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 3, clients: [] } });
        expect(back.document.getElementById('clientSetupControls').querySelector('form')).not.toBeNull();
        expect(sessionStorage.getItem('nofries-return-add-organisation')).toBeNull();
    });
    test('#693: a create refused for a stale sign-in keeps what was typed and restores it after sign-in, without the tick', async () => {
        const storage = new Map();
        const sessionStorage = { setItem: (key, value) => storage.set(key, value), getItem: key => storage.has(key) ? storage.get(key) : null,
            removeItem: key => storage.delete(key) };
        const h = await portfolio(); h.window.sessionStorage = sessionStorage;
        await h.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 3, clients: [] } });
        buttons(h).find(b => b.textContent === 'Add your first client').click();
        const form = h.document.getElementById('clientSetupControls').querySelector('form');
        const notice = h.document.getElementById(form.querySelector('input').getAttribute('aria-describedby'));
        expect(notice.textContent).toBe('No Fries may ask you to sign in to Microsoft again when setting up a client. You can then return to your details and tick the authority box again.');
        expect(form.parentElement.children.indexOf(notice)).toBeLessThan(form.parentElement.children.indexOf(form));
        const values = { organisationName: 'Synthetic client', name: 'Synthetic User', role: 'Consultant', address: 'Synthetic address', registrationId: '' };
        form.querySelectorAll('input').forEach(input => { if (input.type === 'checkbox') input.checked = true; else input.value = values[input.name]; });
        for (const submit of form.events.submit) submit({ preventDefault() {} }); await flush();
        const refused = JSON.parse(h.requests[3].init.body).requestId;
        await h.reply(3, 401, { code: 'starter_reauthentication_required' });
        const controls = h.document.getElementById('clientSetupControls');
        expect(controls.textContent).toContain('After you sign in, you come back to this step to add the organisation.');
        expect(storage.size).toBe(0);
        controls.querySelector('a').click();
        expect(JSON.parse(storage.get('nofries-add-organisation-draft'))).toEqual({ requestId: refused, values });
        expect(storage.get('nofries-return-add-organisation')).toBe('1');

        const back = await portfolio(); back.window.sessionStorage = sessionStorage;
        await back.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 3, clients: [] } });
        const restored = back.document.getElementById('clientSetupControls').querySelector('form');
        const typed = Object.fromEntries(restored.querySelectorAll('input').filter(input => input.type !== 'checkbox').map(input => [input.name, input.value]));
        expect(typed).toEqual(values);
        expect(restored.querySelectorAll('input').find(input => input.type === 'checkbox').checked).toBe(false);
        expect(back.document.querySelector('.client-workspace-status').textContent).toContain('You are signed in again.');
        expect(storage.size).toBe(0);
        restored.querySelectorAll('input').find(input => input.type === 'checkbox').checked = true;
        for (const submit of restored.events.submit) submit({ preventDefault() {} }); await flush();
        const again = JSON.parse(back.requests[3].init.body);
        expect(again).toMatchObject({ action: 'create', organisationName: 'Synthetic client', details: { name: 'Synthetic User', authorityConfirmed: true } });
        expect(again.requestId).toBe(refused);
    });
    test('#693: a saved client being completed keeps its own request ID through the sign-in, and one that moved on is not reopened', async () => {
        const values = { organisationName: 'Details client', name: 'Synthetic User', role: 'Consultant', address: 'Synthetic address', registrationId: '' };
        for (const [status, reopened] of [['details_required', true], ['pending', false]]) {
            const storage = new Map([['nofries-return-add-organisation', '1'], ['nofries-add-organisation-draft', JSON.stringify({ requestId: B, values })]]);
            const back = await portfolio();
            back.window.sessionStorage = { setItem: (key, value) => storage.set(key, value), getItem: key => storage.has(key) ? storage.get(key) : null,
                removeItem: key => storage.delete(key) };
            await back.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 0, clients: [{ requestId: B, organisationName: 'Details client', status }] } });
            const form = back.document.getElementById('clientSetupControls').querySelector('form');
            expect(form !== null).toBe(reopened);
            expect(storage.size).toBe(0);
            if (!reopened) continue;
            const name = form.querySelectorAll('input').find(input => input.name === 'organisationName');
            expect(name.value).toBe('Details client'); expect(name.readOnly).toBe(true);
            form.querySelectorAll('input').find(input => input.type === 'checkbox').checked = true;
            for (const submit of form.events.submit) submit({ preventDefault() {} }); await flush();
            expect(JSON.parse(back.requests[3].init.body)).toMatchObject({ action: 'create', requestId: B, organisationName: 'Details client' });
        }
    });
    const keptDraft = (values, requestId = B) => JSON.stringify({ requestId, values });
    test.each([['not json', '{'], ['the bare values', JSON.stringify({ organisationName: 'a', name: 'b', role: 'c', address: 'd', registrationId: '' })],
        ['a bad request ID', keptDraft({ organisationName: 'a', name: 'b', role: 'c', address: 'd', registrationId: '' }, 'nope')],
        ['an extra key', keptDraft({ organisationName: 'a', name: 'b', role: 'c', address: 'd', registrationId: '', other: 'x' })],
        ['an overlong value', keptDraft({ organisationName: 'a'.repeat(121), name: 'b', role: 'c', address: 'd', registrationId: '' })],
        ['a non-string value', keptDraft({ organisationName: 1, name: 'b', role: 'c', address: 'd', registrationId: '' })]])(
        '#693: a kept draft that is %s opens a blank add form', async (_name, kept) => {
            const storage = new Map([['nofries-return-add-organisation', '1'], ['nofries-add-organisation-draft', kept]]);
            const back = await portfolio();
            back.window.sessionStorage = { setItem: (key, value) => storage.set(key, value), getItem: key => storage.has(key) ? storage.get(key) : null,
                removeItem: key => storage.delete(key) };
            await back.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 3, clients: [] } });
            const form = back.document.getElementById('clientSetupControls').querySelector('form');
            expect(form.querySelectorAll('input').filter(input => input.type !== 'checkbox').every(input => !input.value)).toBe(true);
            expect(storage.size).toBe(0);
        });
    test('#693: back from Sign in again, a consultant with an organisation open lands on organisations, not its Overview', async () => {
        const storage = new Map([['nofries-return-add-organisation', '1']]);
        const sessionStorage = { setItem: (key, value) => storage.set(key, value), getItem: key => storage.has(key) ? storage.get(key) : null,
            removeItem: key => storage.delete(key) };
        for (const hash of ['', '#overview']) {
            storage.set('nofries-return-add-organisation', '1');
            const h = harness({ hash, provider: undefined }); h.window.sessionStorage = sessionStorage;
            await flush();
            await h.reply(0, 200, consultant()); await h.reply(1, 200, listing([A]));
            expect(h.requests[2].url).toBe('/api/customer-signup/clients');
            expect(String(h.window.location.hash)).toMatch(/#organisations$/);
            await h.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 3, clients: [] } });
            expect(h.document.getElementById('clientSetupControls').querySelector('form')).not.toBeNull();
            expect(storage.size).toBe(0);
        }
        // Without the marker the same visit opens the selected organisation as before.
        const plain = harness({ hash: '', provider: undefined }); plain.window.sessionStorage = sessionStorage;
        await flush();
        await plain.reply(0, 200, consultant()); await plain.reply(1, 200, listing([A]));
        expect(plain.requests[2]?.url).not.toBe('/api/customer-signup/clients');
    });
    test('draft client organisations are labelled and offer Resume', async () => {
        const h = await portfolio();
        await h.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 1, clients: [
            { requestId: C, organisationName: 'Saved client', status: 'pending' },
            { requestId: B, organisationName: 'Details client', status: 'details_required' }
        ] } });
        const text = h.elements.dashboardChoices.textContent;
        expect(text).toContain('Draft, not yet set up · check terms and completion status');
        expect(text).toContain('Draft, not yet set up · client details needed');
        const resume = buttons(h).filter(b => b.textContent === 'Resume').map(b => b.getAttribute('aria-label'));
        expect(resume).toEqual(['Resume setup: Saved client', 'Resume details: Details client']);
    });
    test('external consent reauthentication keeps the selected provider', async () => {
        const h = await portfolio({ external: true });
        await h.reply(2, 401, { code: 'starter_reauthentication_required' });
        expect(h.document.getElementById('clientSetupControls').querySelector('a').href).toBe('/api/external-customer-auth/login');
    });
    test.each([
        [undefined, '/login?reauthenticate=1'], ['auto', '/login?reauthenticate=1'], ['invalid', '/login?reauthenticate=1'],
        ['legacy', '/api/customer-auth/login'], ['external', '/api/external-customer-auth/login']
    ])('saved-client reauthentication keeps provider %s through repeated expired reads', async (provider, expected) => {
        const h = await portfolio({ provider });
        await h.reply(2, 401, { code: 'starter_reauthentication_required' });
        expect(h.document.getElementById('clientSetupControls').querySelector('a').href).toBe(expected);
        h.event('focus'); await flush();
        await h.reply(3, 200, consultant()); await h.reply(4, 200, listing([A]));
        await h.reply(5, 200, consultant());
        expect(h.document.getElementById('clientSetupControls').querySelector('a').href).toBe(expected);
        expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
        expect(buttons(h)).toHaveLength(0);
    });
    describe('generated public customer recovery', () => {
        let documents;
        beforeAll(() => {
            execFileSync(process.execPath, ['scripts/build-static.js'], { cwd: path.resolve(__dirname, '..'), stdio: 'pipe' });
            documents = ['app/dashboard.html', 'index.html'].map(file => fs.readFileSync(path.join(__dirname, '../dist', file), 'utf8'));
        });
        // #1446: the static homepage is the public page with no dashboard runtime.
        test('actual static homepage carries no dashboard runtime', () => {
            expect(documents[1]).not.toMatch(/<script id="dashboardRuntime">/);
            expect(documents[1]).not.toMatch(/id="dashboardStatusPanel"/);
            expect(documents[1]).toMatch(/<a class="homepage-login" href="\/login\?intent=login">Log in<\/a>/);
        });
        test.each([0])('actual static document %s never sends unknown customer recovery directly to workforce auth', async index => {
            const html = documents[index];
            const h = await portfolio({ documentHtml: html, gateway: index === 1 });
            await h.reply(2, 401, { code: 'starter_reauthentication_required' });
            expect(h.document.body.dataset.customerProvider).toBe('auto');
            expect(h.elements.dashboardSignIn.href).toBe('/login');
            expect(h.document.getElementById('clientSetupControls').querySelector('a').href).toBe('/login?reauthenticate=1');
            expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
        });
    });
    const emptyClients = () => ({ csrfToken, state: { status: 'clients', remaining: 3, clients: [] } });
    async function unfinished() {
        const h = await portfolio(); await h.reply(2, 200, emptyClients());
        h.window.crypto.randomUUID.mockImplementation(() => C);
        buttons(h).find(b => b.textContent === 'Add your first client').click();
        const values = { organisationName: 'Unsubmitted client', name: 'Synthetic User', role: 'Consultant', address: 'Synthetic address', registrationId: '' };
        h.document.getElementById('clientSetupControls').querySelectorAll('input').forEach(input => {
            if (input.type === 'checkbox') input.checked = true; else input.value = values[input.name];
        });
        h.window.crypto.randomUUID.mockImplementation(() => B);
        return { h, values };
    }
    async function recheck(h, index, fresh = consultant()) {
        const blocking = h.status !== 'selection';
        await h.reply(index, 200, fresh);
        if (!blocking && (fresh.generation !== GA || fresh.selectedBindingId !== A)) {
            expect(h.document.getElementById('clientSetupControls')).toBeNull();
            await h.reply(index + 1, 200, fresh);
            await h.reply(index + 2, 200, listing([fresh.selectedBindingId]));
            await h.reply(index + 3, 200, emptyClients());
        } else {
            await h.reply(index + 1, 200, listing([fresh.selectedBindingId]));
            await h.reply(index + 2, 200, blocking ? emptyClients() : fresh);
        }
    }
    async function submittedClient() {
        const { h } = await unfinished();
        const form = h.document.getElementById('clientSetupControls').querySelector('form');
        for (const submit of form.events.submit) submit({ preventDefault() {} });
        await flush();
        return { h, original: h.requests[3].init.body };
    }
    async function uncertainClientCommand(kind) {
        if (kind === 'create') { const { h, original } = await submittedClient(); return { h, index: 3, original }; }
        if (kind === 'resume') {
            const h = await savedAcceptance(); return { h, index: 3, original: h.requests[3].init.body };
        }
        const h = await acceptingClient(); await h.reply(4, 200, pendingClient());
        return { h, index: 5, original: h.requests[5].init.body };
    }
    test.each(['create', 'accept', 'resume'])
        ('uncertain client command %s blocks binding selection and sign-out before and after 503', async kind => {
            const { h, index, original } = await uncertainClientCommand(kind);
            const binding = h.elements.dashboardChoices.children[0];
            binding.click(); h.click('dashboardSignOut'); await flush();
            expect(h.requests).toHaveLength(index + 1); // Busy command cannot be replaced.
            await h.reply(index, 503, { code: 'starter_signup_unavailable' });
            binding.click(); h.click('dashboardSignOut'); await flush();
            expect(h.requests).toHaveLength(index + 1);
            expect(h.status).toBe('selection');
            expect(h.elements.dashboardChoices.children[0]).toBe(binding);
            const notice = h.document.getElementById('clientSetupControls').querySelector('.client-workspace-status');
            expect(notice.textContent).toContain('Check and resume saved setup before changing organisation or signing out.');
            expect(h.document.activeElement).toBe(notice);
            const action = buttons(h).find(button => button.textContent ===
                (kind === 'create' ? 'Retry' : 'Check and resume saved setup'));
            expect(action).toBeDefined(); action.click(); await flush();
            expect(h.requests).toHaveLength(index + 2);
            expect(JSON.parse(h.requests[index + 1].init.body)).toEqual(kind === 'create'
                ? JSON.parse(original) : { action: 'resume', requestId: C });
            expect(h.requests.slice(index, index + 2).every(request => request.url === '/api/customer-signup/clients')).toBe(true);
        });
    test('uncertain saved setup blocks More pagination without losing its request', async () => {
        const h = harness({ hash: '#organisations', provider: undefined }); await flush();
        await h.reply(0, 200, consultant()); await h.reply(1, 200, listing([A], A));
        await h.reply(2, 200, pendingClient());
        buttons(h).find(button => button.getAttribute('aria-label') === 'Resume setup: Saved client').click(); await flush();
        const original = h.requests[3].init.body;
        h.click('dashboardMore'); await flush(); expect(h.requests).toHaveLength(4);
        await h.reply(3, 503, { code: 'starter_signup_unavailable' });
        h.click('dashboardMore'); await flush();
        expect(h.requests).toHaveLength(4);
        expect(h.document.getElementById('clientSetupControls').querySelector('.client-workspace-status').textContent)
            .toContain('Check and resume saved setup before changing organisation or signing out.');
        buttons(h).find(button => button.textContent === 'Check and resume saved setup').click(); await flush();
        expect(JSON.parse(h.requests[4].init.body)).toEqual(JSON.parse(original));
        expect(h.requests.filter(request => request.url.includes('afterBindingId'))).toHaveLength(0);
    });
    test.each(['create', 'accept', 'resume'])
        ('late %s result cannot replace same-request recovery or allow binding selection', async kind => {
            const { h, index, original } = await uncertainClientCommand(kind);
            h.event('focus'); await flush(); await recheck(h, index + 1);
            const actionLabel = kind === 'create' ? 'Retry previous client setup' : 'Check and resume saved setup';
            const recovery = buttons(h).find(button => button.textContent === actionLabel);
            expect(recovery).toBeDefined();
            await h.reply(index, 200, { csrfToken, state: { status: 'ready' } });
            h.elements.dashboardChoices.children[0].click(); h.click('dashboardSignOut'); await flush();
            expect(h.requests).toHaveLength(index + 4);
            expect(buttons(h)).toContain(recovery);
            recovery.click(); await flush();
            expect(h.requests[index + 4].init.body).toBe(kind === 'create' ? original : JSON.stringify({ action: 'resume', requestId: C }));
        });
    const fullClients = () => ({ csrfToken, state: { status: 'clients', remaining: 0, clients: [A, B,
        '10000000-0000-4000-8000-000000000004'].map((requestId, index) => ({ requestId,
            organisationName: 'Other tab client ' + index, status: 'ready' })) } });
    test('definitive client rejection reloads capacity consumed by another tab without repeating the create', async () => {
        const { h } = await submittedClient();
        await h.reply(3, 409, { code: 'starter_client_limit' });
        expect(h.requests).toHaveLength(5);
        expect(h.requests[4]).toMatchObject({ url: '/api/customer-signup/clients', init: { method: 'GET' } });
        expect(h.requests[4].init).not.toHaveProperty('body');
        expect(h.document.getElementById('clientSetupControls').querySelector('form')).toBeNull();
        await h.reply(4, 200, fullClients());
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('You cannot add more client organisations.');
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('This account has reached its limit of 25 client organisations, including discarded drafts, so this client was not set up.');
        // #721: at the limit the consultant is told how to get more.
        const more = h.document.getElementById('clientSetupMore').querySelector('a');
        expect(more.textContent).toBe('Contact us'); expect(more.href).toBe('/contact.html');
        expect(h.document.getElementById('clientSetupMore').textContent.replace(/\s+/g, ' ')).toBe('Need more clients? Contact us and we will sort it out with you.');
        expect(buttons(h).some(b => /Retry|Add client/.test(b.textContent))).toBe(false);
        h.window.dispatch('focus'); await flush();
        await h.reply(5, 200, consultant()); await h.reply(6, 200, listing([A])); await h.reply(7, 200, consultant());
        expect(buttons(h).some(b => /Retry|Add client/.test(b.textContent))).toBe(false);
        expect(h.requests.filter(r => r.init.method === 'POST')).toHaveLength(1);
    });
    test('definitive client rejection replaces locked details with authoritative resume and fresh terms', async () => {
        const { h } = await submittedClient();
        await h.reply(3, 409, { code: 'starter_details_locked' });
        expect(h.requests[4].init.method).toBe('GET');
        const freshCsrf = 'd'.repeat(43);
        await h.reply(4, 200, { csrfToken: freshCsrf, state: { status: 'clients', remaining: 2,
            clients: [{ requestId: C, organisationName: 'Saved client', status: 'pending' }] } });
        expect(h.document.getElementById('clientSetupControls').querySelector('form')).toBeNull();
        expect(buttons(h).some(b => /Retry/.test(b.textContent))).toBe(false);
        buttons(h).find(b => (b.getAttribute('aria-label') || b.textContent) === 'Resume setup: Saved client').click(); await flush();
        expect(JSON.parse(h.requests[5].init.body)).toEqual({ action: 'resume', requestId: C });
        expect(h.requests[5].init.headers['X-CSRF-Token']).toBe(freshCsrf);
        await h.reply(5, 200, { csrfToken: freshCsrf, state: { status: 'terms', termsText: 'Current terms', scheduleText: 'Current schedule',
            termsVersion: 'current', termsDigest: GB, scheduleId: 'current-schedule', scheduleDigest: GC } });
        const accept = buttons(h).find(b => b.textContent === 'Accept and create client dashboard');
        accept.click(); await flush(); expect(h.requests).toHaveLength(6);
        h.document.getElementById('clientSetupControls').querySelector('input').checked = true;
        accept.click(); await flush();
        await h.reply(6, 200, pendingClient(C, freshCsrf));
        expect(JSON.parse(h.requests[7].init.body)).toMatchObject({ action: 'accept', requestId: C,
            terms: { accepted: true, termsDigest: GB, scheduleDigest: GC } });
    });
    test.each(['starter_client_limit', 'starter_details_locked'])
        ('definitive client rejection %s retries only the authoritative read after reconciliation fails', async code => {
            const { h } = await submittedClient();
            await h.reply(3, 409, { code });
            expect(h.requests[4].init.method).toBe('GET');
            await h.reply(4, 503, { code: 'starter_signup_unavailable' });
            expect(h.document.getElementById('clientSetupControls').querySelector('form')).toBeNull();
            expect(h.document.getElementById('clientSetupControls').textContent).toContain('Retry to refresh the list.');
            buttons(h).find(b => b.textContent === 'Retry').click(); await flush();
            expect(h.requests[5].init.method).toBe('GET'); expect(h.requests[5].init).not.toHaveProperty('body');
            await h.reply(5, 200, fullClients());
            expect(buttons(h).some(b => /Retry|Add client/.test(b.textContent))).toBe(false);
            expect(h.requests.filter(r => r.init.method === 'POST')).toHaveLength(1);
        });
    test.each([401, 403])('definitive client rejection followed by %s cannot restore or repeat rejected details', async status => {
        const { h } = await submittedClient();
        await h.reply(3, 409, { code: 'starter_details_locked' });
        await h.reply(4, status, { code: 'starter_reauthentication_required' });
        expect(h.document.getElementById('clientSetupControls').querySelector('form')).toBeNull();
        if (status === 401) {
            expect(h.document.getElementById('clientSetupControls').querySelector('a').href).toBe('/login?reauthenticate=1');
            expect(buttons(h)).toHaveLength(0);
        } else {
            buttons(h).find(b => b.textContent === 'Retry').click(); await flush();
            expect(h.requests[5].init.method).toBe('GET');
        }
        expect(h.requests.filter(r => r.init.method === 'POST')).toHaveLength(1);
    });
    test.each([{ code: 'unknown_conflict' }, {}, { code: 'starter_client_limit', extra: true }])
        ('uncertain client conflict %j retains the original request rather than guessing a denial', async value => {
            const { h, original } = await submittedClient();
            await h.reply(3, 409, value); expect(h.requests).toHaveLength(4);
            buttons(h).find(b => b.textContent === 'Retry').click(); await flush();
            expect(h.requests[4].init.method).toBe('POST'); expect(h.requests[4].init.body).toBe(original);
        });
    const drafts = (discardable, remaining = 2) => ({ csrfToken, state: { status: 'clients', remaining, clients: [
        { requestId: C, organisationName: 'Draft client', status: 'pending', ...(discardable === undefined ? {} : { discardable }) },
        { requestId: B, organisationName: 'Ready client', status: 'ready', ...(discardable === undefined ? {} : { discardable: false }) }] } });
    const label = b => b.getAttribute('aria-label') || b.textContent;
    test('a discardable draft is discarded only after a confirm step, and the list is redrawn from the server', async () => {
        const h = await portfolio(); await h.reply(2, 200, drafts(true));
        const controls = h.document.getElementById('clientSetupControls');
        expect(controls.textContent).toContain('You can add 2 more client organisations.');
        expect(controls.textContent).not.toMatch(/no limit on active clients|in total, including drafts/);
        expect(buttons(h).filter(b => label(b).startsWith('Discard draft')).map(label)).toEqual(['Discard draft: Draft client']);
        buttons(h).find(b => label(b) === 'Discard draft: Draft client').click(); await flush();
        expect(h.requests).toHaveLength(3);
        const row = h.elements.dashboardChoices.querySelectorAll('.client-workspace-row')[0];
        expect(row.textContent).toContain('Discard this draft? It will be removed from your list. This cannot be undone.');
        buttons(h).find(b => b.textContent === 'Keep draft').click(); await flush();
        expect(h.requests).toHaveLength(3); expect(row.textContent).not.toContain('Discard this draft?');
        buttons(h).find(b => label(b) === 'Discard draft: Draft client').click(); await flush();
        buttons(h).find(b => label(b) === 'Yes, discard draft: Draft client').click(); await flush();
        expect(h.requests[3]).toMatchObject({ url: '/api/customer-signup/clients', init: { method: 'POST' } });
        expect(JSON.parse(h.requests[3].init.body)).toEqual({ action: 'discard', requestId: C });
        await h.reply(3, 200, { csrfToken, state: { status: 'clients', remaining: 2, clients: [
            { requestId: B, organisationName: 'Ready client', status: 'ready', discardable: false }] } });
        expect(h.elements.dashboardChoices.querySelectorAll('.client-workspace-row')).toHaveLength(0);
        expect(buttons(h).some(b => /Discard/.test(label(b)))).toBe(false);
    });
    test.each([undefined, false])('no discard action or slot rule is shown when discardable is %p', async discardable => {
        const h = await portfolio(); await h.reply(2, 200, drafts(discardable, 0));
        expect(buttons(h).some(b => /Discard/.test(label(b)))).toBe(false);
        const text = h.document.getElementById('clientSetupControls').textContent;
        expect(text).toContain('You cannot add more client organisations.');
        if (discardable === undefined) expect(text).not.toContain('Drafts do not use one.');
    });
    test('a non-boolean discardable value is refused as an invalid client list', async () => {
        const h = await portfolio(); await h.reply(2, 200, drafts('yes'));
        expect(buttons(h).some(b => /Discard/.test(label(b)))).toBe(false);
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Retry to refresh the list.');
    });
    test.each(['starter_client_not_draft', 'starter_client_discarded'])('a %s refusal reloads the list without repeating the discard', async code => {
        const h = await portfolio(); await h.reply(2, 200, drafts(true));
        buttons(h).find(b => label(b) === 'Discard draft: Draft client').click(); await flush();
        buttons(h).find(b => label(b) === 'Yes, discard draft: Draft client').click(); await flush();
        await h.reply(3, 409, { code });
        expect(h.requests[4].init.method).toBe('GET'); expect(h.requests[4].init).not.toHaveProperty('body');
        await h.reply(4, 200, drafts(false));
        expect(h.requests.filter(r => r.init.method === 'POST')).toHaveLength(1);
        expect(h.document.getElementById('clientSetupControls').textContent).toContain(code === 'starter_client_discarded'
            ? 'This draft has been discarded.' : 'This organisation is not a draft, so it was not discarded.');
    });
    // #730: archiving a set-up client hides its directory row until it is restored.
    const archivedList = archived => ({ csrfToken, state: { status: 'clients', remaining: 24, clients: [
        { requestId: B, organisationName: 'Ready client', status: 'ready', discardable: false, archived, bindingId: A }] } });
    const directoryRow = h => Array.from(h.elements.dashboardChoices.children).find(row => row.getAttribute && row.getAttribute('data-binding-id') === A);
    test('#730: an archived client leaves the organisation list and is restored under Manage clients', async () => {
        const h = await portfolio(); await h.reply(2, 200, archivedList(true));
        expect(directoryRow(h).hidden).toBe(true);
        const manage = h.document.getElementById('clientManage');
        expect(manage.textContent).toContain('Manage clients (1 archived)');
        expect(manage.textContent).toContain('Archived clients');
        const rows = manage.querySelectorAll('.client-workspace-list');
        expect(rows).toHaveLength(1);
        expect(rows[0].tagName).toBe('UL');
        expect(rows[0].children[0].tagName).toBe('LI');
        expect(rows[0].children[0].classList.contains('client-workspace-row')).toBe(true);
        buttons(h).find(b => label(b) === 'Restore client: Ready client').click(); await flush();
        expect(JSON.parse(h.requests[3].init.body)).toEqual({ action: 'restore', requestId: B });
        await h.reply(3, 200, archivedList(false));
        expect(directoryRow(h).hidden).toBe(false);
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Client restored to your organisation list.');
        buttons(h).find(b => label(b) === 'Archive client: Ready client').click(); await flush();
        expect(JSON.parse(h.requests[4].init.body)).toEqual({ action: 'archive', requestId: B });
        await h.reply(4, 200, archivedList(true));
        expect(directoryRow(h).hidden).toBe(true);
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Client archived. You can restore it under Manage clients.');
    });
    test('#730: when every client is archived the list says so instead of looking empty', async () => {
        const h = await portfolio(); await h.reply(2, 200, archivedList(true));
        expect(h.elements.dashboardChoices.textContent).toContain('All your clients are archived. Restore one under Manage clients.');
    });
    test('#730: an archived client is no longer remembered as the organisation to reopen', async () => {
        const storage = new Map([['nofries-dashboard-last-organisation', A + ' ' + new Date(Date.now() + 3600000).toISOString()]]);
        const h = await portfolio();
        h.window.sessionStorage = { setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) ?? null, removeItem: key => storage.delete(key) };
        await h.reply(2, 200, archivedList(true));
        expect(storage.has('nofries-dashboard-last-organisation')).toBe(false);
    });
    test('#730: a read-only answer to Archive reports no success', async () => {
        const h = await portfolio(); await h.reply(2, 200, archivedList(false));
        buttons(h).find(b => label(b) === 'Archive client: Ready client').click(); await flush();
        await h.reply(3, 200, { csrfToken, state: { status: 'setup_read_only' } });
        expect(h.document.getElementById('clientSetupControls').textContent).not.toContain('Client archived.');
    });
    test('#730: without archive fields there is no Manage clients section', async () => {
        const h = await portfolio(); await h.reply(2, 200, drafts(true));
        expect(h.document.getElementById('clientManage')).toBeNull();
        expect(directoryRow(h).hidden).toBe(false);
    });
    test.each([
        ['archived on a draft', { requestId: C, organisationName: 'Draft client', status: 'pending', archived: false, bindingId: A }],
        ['a non-boolean archived', { requestId: B, organisationName: 'Ready client', status: 'ready', archived: 'yes', bindingId: A }],
        ['archived without a binding', { requestId: B, organisationName: 'Ready client', status: 'ready', archived: true }],
        ['a binding that is not a UUID', { requestId: B, organisationName: 'Ready client', status: 'ready', archived: true, bindingId: 'x' }]
    ])('#730: %s is refused as an invalid client list', async (_, client) => {
        const h = await portfolio(); await h.reply(2, 200, { csrfToken, state: { status: 'clients', remaining: 24, clients: [client] } });
        expect(h.document.getElementById('clientManage')).toBeNull();
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Retry to refresh the list.');
    });
    test('#730: a starter_client_not_archivable refusal reloads the list without repeating the command', async () => {
        const h = await portfolio(); await h.reply(2, 200, archivedList(false));
        buttons(h).find(b => label(b) === 'Archive client: Ready client').click(); await flush();
        await h.reply(3, 409, { code: 'starter_client_not_archivable' });
        expect(h.requests[4].init.method).toBe('GET');
        await h.reply(4, 200, archivedList(false));
        expect(h.requests.filter(r => r.init.method === 'POST')).toHaveLength(1);
        expect(h.document.getElementById('clientSetupControls').textContent).toContain('Only a set-up client can be archived or restored, so nothing changed.');
    });
    test('late definitive client rejection from an abandoned cycle cannot clear the current unresolved request', async () => {
        const { h, original } = await submittedClient();
        h.window.dispatch('focus'); await flush(); await recheck(h, 4);
        await h.reply(3, 409, { code: 'starter_client_limit' });
        expect(h.requests).toHaveLength(7);
        expect(buttons(h).some(b => b.textContent === 'Add organisation')).toBe(false);
        buttons(h).find(b => b.textContent === 'Retry previous client setup').click(); await flush();
        expect(h.requests[7].init.method).toBe('POST'); expect(h.requests[7].init.body).toBe(original);
    });
    test('unfinished client details survive focus and cached return only after fresh authority checks', async () => {
        const { h, values } = await unfinished();
        for (const event of ['focus', 'cached return']) {
            const index = h.requests.length;
            const existing = h.document.getElementById('clientSetupControls');
            if (event === 'focus') h.window.dispatch('focus');
            else { h.event('pagehide'); h.event('pageshow', { persisted: true }); }
            await flush();
            if (event === 'focus') expect(h.document.getElementById('clientSetupControls')).toBe(existing);
            else expect(h.document.getElementById('clientSetupControls')).toBeNull();
            await recheck(h, index);
            const form = h.document.getElementById('clientSetupControls').querySelector('form');
            for (const input of form.querySelectorAll('input')) {
                if (input.type === 'checkbox') expect(input.checked).toBe(true); else expect(input.value).toBe(values[input.name]);
            }
        }
        const form = h.document.getElementById('clientSetupControls').querySelector('form');
        for (const submit of form.events.submit) submit({ preventDefault() {} }); await flush();
        expect(JSON.parse(h.requests.at(-1).init.body)).toMatchObject({ action: 'create', requestId: C, organisationName: values.organisationName,
            details: { name: values.name, role: values.role, address: values.address, registrationId: '', authorityConfirmed: true } });
    });
    test.each(['generation', 'binding'])('unfinished client details are discarded after a changed %s', async changed => {
        const { h } = await unfinished(); h.window.dispatch('focus'); await flush();
        await recheck(h, 3, { ...consultant(), ...(changed === 'generation' ? { generation: GB } : { selectedBindingId: B }) });
        expect(h.document.getElementById('clientSetupControls').querySelector('form')).toBeNull();
        expect(buttons(h).some(b => b.textContent === 'Add your first client')).toBe(true);
    });
    test.each([401, 403])('unfinished client details are discarded after authoritative denial %s', async status => {
        const { h } = await unfinished(); h.window.dispatch('focus'); await flush();
        await h.reply(3, status, { code: 'dashboard_access_denied' });
        expect(h.document.getElementById('clientSetupControls')).toBeNull();
        // #1566: a 403 in a customer tab first asks which session the browser holds.
        if (status === 403) { expect(h.requests[4].url).toBe('/api/dashboard/session'); await h.reply(4, 200, consultant()); }
        h.window.dispatch('focus'); await flush(); await recheck(h, status === 403 ? 5 : 4);
        expect(h.document.getElementById('clientSetupControls').querySelector('form')).toBeNull();
    });
    test('unfinished client details stay visible through uncertain access and retry quietly', async () => {
        const { h, values } = await unfinished(); h.window.dispatch('focus'); await flush();
        await h.reply(3, 503, { code: 'dashboard_unavailable' });
        expect(h.document.getElementById('clientSetupControls').querySelector('form')).not.toBeNull(); expect(h.status).toBe('selection');
        h.click('dashboardRetry'); await flush(); await recheck(h, 4);
        const form = h.document.getElementById('clientSetupControls').querySelector('form');
        expect(form.querySelector('input').value).toBe(values.organisationName);
    });
    test.each(['pending response', '503'])('unfinished client details keep the same command after focus during %s', async outcome => {
        const { h } = await unfinished();
        const form = h.document.getElementById('clientSetupControls').querySelector('form');
        for (const submit of form.events.submit) submit({ preventDefault() {} }); await flush();
        const original = h.requests[3].init.body;
        if (outcome === '503') await h.reply(3, 503, { code: 'starter_signup_unavailable' });
        h.window.dispatch('focus'); await flush(); await recheck(h, 4);
        expect(h.document.getElementById('clientSetupControls').querySelector('form')).toBeNull();
        expect(buttons(h).some(b => b.textContent === 'Add organisation')).toBe(false);
        buttons(h).find(b => b.textContent === (outcome === '503' ? 'Retry' : 'Retry previous client setup')).click(); await flush();
        expect(h.requests[7].init.body).toBe(original);
        const terms = { csrfToken, state: { status: 'terms', termsText: 'Synthetic terms', scheduleText: 'Synthetic schedule',
            termsVersion: 'synthetic', termsDigest: GA, scheduleId: 'synthetic-schedule', scheduleDigest: GB } };
        if (outcome === 'pending response') {
            await h.reply(3, 200, terms);
            expect(buttons(h).some(b => b.textContent === 'Accept and create client dashboard')).toBe(false);
        }
        await h.reply(7, 200, terms);
        h.document.getElementById('clientSetupControls').querySelector('input').checked = true;
        buttons(h).find(b => b.textContent === 'Accept and create client dashboard').click(); await flush();
        await h.reply(8, 200, pendingClient());
        expect(JSON.parse(h.requests[9].init.body)).toMatchObject({ action: 'accept', requestId: C });
    });
    test.each([['form', 'focus'], ['form', 'cached return'], ['pending', 'focus'], ['pending', 'cached return']])
        ('unfinished client details survive repeated revalidation of %s through %s', async (stage, event) => {
            const { h, values } = await unfinished(); let original;
            if (stage === 'pending') {
                const form = h.document.getElementById('clientSetupControls').querySelector('form');
                for (const submit of form.events.submit) submit({ preventDefault() {} }); await flush();
                original = h.requests[3].init.body;
            }
            const first = h.requests.length; h.window.dispatch('focus'); await flush();
            if (stage === 'pending') expect(h.requests[first - 1].init.signal.aborted).toBe(true);
            await recheck(h, first);
            const second = h.requests.length;
            if (event === 'focus') h.window.dispatch('focus');
            else { h.event('pagehide'); h.event('pageshow', { persisted: true }); }
            await flush(); await recheck(h, second);
            const form = h.document.getElementById('clientSetupControls').querySelector('form');
            if (stage === 'pending') {
                expect(form).toBeNull();
                expect(buttons(h).some(b => b.textContent === 'Add organisation')).toBe(false);
                buttons(h).find(b => b.textContent === 'Retry previous client setup').click(); await flush();
                expect(h.requests.at(-1).init.body).toBe(original);
            } else {
                expect(form.querySelector('input').value).toBe(values.organisationName);
                for (const submit of form.events.submit) submit({ preventDefault() {} }); await flush();
                expect(JSON.parse(h.requests.at(-1).init.body).requestId).toBe(C);
            }
        });
});

describe('internal dashboard loader protocol', () => {
    test('renders an admitted customer with the genuine shell and fresh customer session', async () => {
        const h = harness(); await flush();
        await h.open(state(A, GA, { purpose: 'customer' }), 'Customer organisation');
        expect(h.status).toBe('ready');
        expect(h.mounts).toHaveLength(1);
        expect(h.mounts[0].model.context.displayName).toBe('Customer organisation');
        expect(h.elements.dashboardApp.textContent).toContain('Customer organisation');
    });

    test('entry and genuine shell keep one top-level main landmark through ready, expiry and failed mount', async () => {
        const h = harness(); await flush();
        const landmarks = () => [...h.document.body.querySelectorAll('main'), ...h.document.body.querySelectorAll('[role="main"]')];
        expect(landmarks()).toHaveLength(1);
        await h.open(state(A, GA, { expiresAt: '2026-09-08T23:30:02.000Z' }));
        expect(landmarks()).toHaveLength(1);
        expect(landmarks()[0].className).toContain('dashboard-main');
        expect(h.elements.dashboardEntry.getAttribute('role')).toBeNull();
        jest.advanceTimersByTime(2000); await flush();
        expect(h.status).toBe('expired');
        expect(landmarks()).toEqual([h.elements.dashboardEntry]);
        h.factory.mount.mockImplementation(() => { throw new Error('Synthetic mount failure'); });
        h.window.dispatch('focus'); await flush(); await h.open(state(B, GB), 'Current B', 4);
        expect(h.status).toBe('unavailable');
        expect(landmarks()).toEqual([h.elements.dashboardEntry]);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
    });

    test('begins read-only and mounts only after bootstrap, both fixed native assets and a fresh session', async () => {
        const h = harness(); await flush();
        expect(h.requests.map(r => r.url)).toEqual(['/api/dashboard/session']);
        await h.reply(0, 200, state());
        await h.reply(1, 200, listing());
        expect(h.native).toHaveLength(0);
        expect(h.requests[2].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        await h.reply(2, 200, projection());
        expect(h.native.map(n => n.src || n.href)).toEqual(['/api/dashboard/app.js?v=' + crypto.createHash('sha256').update('approved bytes').digest('base64url'), '/api/dashboard/dashboard.css?v=' + crypto.createHash('sha256').update('approved bytes').digest('base64url')]);
        for (const node of h.native) {
            expect(node.integrity).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/);
            expect(node.crossOrigin).toBe('anonymous');
        }
        h.load(0); await flush(); expect(h.mounts).toHaveLength(0);
        h.load(1); await flush(); expect(h.mounts).toHaveLength(0);
        await h.reply(3, 200, state());
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(1);
        expect(h.mounts[0].model.admissionGranted).toBe(false);
        expect(h.mounts[0].model.providerAccessGranted).toBe(false);
        expect(h.mounts[0].model.modules.find(m => m.key === 'cyber_security').state).toBe('planned');
        expect(h.mounts[0].config.mountCyber).toBeUndefined();
        for (const request of h.requests) {
            expect(request.init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
            expect(request.init).not.toHaveProperty('body');
            expect(request.init.headers).not.toHaveProperty('Content-Type');
        }
    });

    test('requires an explicit choice even for one organisation and sends the frozen command then rereads authority', async () => {
        const h = harness(); await flush();
        await h.reply(0, 200, state(null)); await h.reply(1, 200, listing([A]));
        expect(h.status).toBe('selection'); expect(h.native).toHaveLength(0); expect(h.requests).toHaveLength(2);
        h.elements.dashboardChoices.children[0].click(); await flush();
        const command = JSON.parse(h.requests[2].init.body);
        expect(command).toEqual({ bindingId: A, expectedGeneration: GA, operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
        expect(h.requests[2].init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
        await h.reply(2, 200, { schemaVersion: 1, generation: GB, selectedBindingId: A });
        expect(h.requests[3].url).toBe('/api/dashboard/session');
        await h.open(state(B, GC), 'Newer server choice', 3);
        expect(h.requests[5].init.headers['X-NoFries-Dashboard-Generation']).toBe(GC);
        expect(h.mounts[0].model.context.displayName).toBe('Newer server choice');
    });

    test('only the exact initialization signal permits one automatic command and a fresh read', async () => {
        const h = harness(); await flush();
        await h.reply(0, 409, { code: 'dashboard_initialization_required' });
        expect(h.requests[1].url).toBe('/api/dashboard/session');
        expect(Object.keys(JSON.parse(h.requests[1].init.body))).toEqual(['operationId']);
        await h.reply(1, 200, { schemaVersion: 1, initialized: true });
        await h.reply(2, 409, { code: 'dashboard_initialization_required' });
        expect(h.status).toBe('unavailable'); expect(h.requests).toHaveLength(3);
    });

    test('accepts the actual host canonical UUID shape without inventing version restrictions', async () => {
        const binding = '00000000-0000-0000-0000-000000000001';
        const h = harness(); await flush(); await h.reply(0, 200, state(binding));
        await h.reply(1, 200, listing([binding])); await h.reply(2, 200, projection());
        h.load(0); h.load(1); await flush(); await h.reply(3, 200, state(binding));
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(1);
    });

    test.each([
        { generation: [GB], selectedBindingId: A },
        { generation: GB, selectedBindingId: [A] },
        { generation: GB, selectedBindingId: B }
    ])('rejects coerced or wrong-command selection acknowledgement %j and retains its original command', async ack => {
        const h = harness(); await flush(); await h.reply(0, 200, state(null)); await h.reply(1, 200, listing());
        h.elements.dashboardChoices.children[0].click(); await flush(); const body = h.requests[2].init.body;
        await h.reply(2, 200, { schemaVersion: 1, ...ack });
        expect(h.status).toBe('unavailable'); expect(h.requests).toHaveLength(3);
        h.click('dashboardRetry'); await flush(); expect(h.requests[3].init.body).toBe(body);
    });

    test.each([
        { ...listing([A]), bindings: [{ bindingId: [A], organisationLabel: 'Array identifier' }] },
        { ...listing([A]), bindings: [{ bindingId: { value: A }, organisationLabel: 'Object identifier' }] },
        { ...listing([A]), nextAfterBindingId: [A] }
    ])('rejects coerced directory identifier or cursor %j', async page => {
        const h = harness(); await flush(); await h.reply(0, 200, state(null)); await h.reply(1, 200, page);
        expect(h.status).toBe('unavailable'); expect(h.elements.dashboardChoices.children).toHaveLength(0);
    });

    test.each([{ code: 'dashboard_session_initialization_required' }, { code: 'dashboard_initialization_required', extra: true },
        { code: 'dashboard_revoked' }, {}])('does not initialize unknown or non-closed 409 %j', async body => {
        const h = harness(); await flush(); await h.reply(0, 409, body);
        expect(h.status).toBe('unavailable'); expect(h.requests).toHaveLength(1); expect(h.native).toHaveLength(0);
    });

    async function exhaustSessionRetries(h, status, body) {
        for (const delay of [1000, 2000, 4000]) {
            expect(h.status).toBe('loading');
            expect(h.elements.dashboardHeading.textContent).toBe('No Fries is having a temporary problem');
            expect(h.elements.dashboardMessage.textContent).toBe('We\'ll keep trying…');
            expect(h.elements.dashboardSignIn.hidden).toBe(true);
            jest.advanceTimersByTime(delay); await flush();
            await h.reply(h.requests.length - 1, status, body);
        }
    }
    test('temporary problem quotes only the logged reference from the current response', async () => {
        const h = harness(); await flush();
        const header = ref => ({ headers: { get: key => key === 'content-type' ? 'application/json' : key === 'x-nofries-support-reference' ? ref : null } });
        const first = 'NF-0123456789ABCDEF', last = 'NF-FEDCBA9876543210';
        await h.reply(0, 503, { code: 'unavailable' }, header(first));
        expect(h.elements.dashboardStatus.textContent).toContain(first);
        for (const [index, delay, ref] of [[1, 1000, 'person@example.invalid'], [2, 2000, null], [3, 4000, last]]) {
            jest.advanceTimersByTime(delay); await flush();
            await h.reply(index, 503, { supportReference: first }, header(ref));
            expect(h.elements.dashboardStatus.textContent).not.toMatch(/0123456789ABCDEF|example/);
        }
        expect(h.status).toBe('unavailable');
        expect(h.elements.dashboardStatus.textContent).toContain(last);
        h.click('dashboardRetry'); await flush();
        expect(h.elements.dashboardStatus.textContent).not.toContain(last);
    });
    test.each([401, 403, 410, 503])('shows fixed safe state for HTTP %s without initializing or redirect loops', async status => {
        const h = harness(); await flush(); const body = { code: 'private_subject', error: '<private provider record>' };
        await h.reply(0, status, body);
        if (status === 503) await exhaustSessionRetries(h, status, body);
        expect(h.status).toBe(status === 401 ? 'unauthenticated' : status === 403 ? 'denied' : 'unavailable');
        expect(h.elements.dashboardStatus.textContent).not.toMatch(/private|provider/);
        if (status === 401) expect(h.elements.dashboardHeading.textContent).toBe('Please sign in');
        if (status === 503) {
            expect(h.elements.dashboardHeading.textContent).toBe('No Fries is having a temporary problem');
            expect(h.elements.dashboardStatus.textContent).toContain('not a lost sign-in');
            expect(h.elements.dashboardSignIn.hidden).toBe(true);
            expect(h.requests).toHaveLength(4);
        } else expect(h.requests).toHaveLength(1);
        expect(h.window.location.assign).not.toHaveBeenCalled();
    });
    test('a temporary session failure retries with backoff and then opens', async () => {
        const h = harness(); await flush();
        await h.reply(0, 503, { code: 'dashboard_unavailable' });
        expect(h.elements.dashboardMessage.textContent).toBe('We\'ll keep trying…');
        jest.advanceTimersByTime(1000); await flush();
        expect(h.requests).toHaveLength(2);
        expect(h.requests[1].url).toBe('/api/dashboard/session');
        await h.open(state(), 'Recovered organisation', 1);
        expect(h.status).toBe('ready');
        expect(h.elements.dashboardApp.textContent).toContain('Recovered organisation');
        expect(h.requests.filter(item => item.url === '/api/dashboard/session')).toHaveLength(3);
    });

    // During a release the hosting platform answers with its own HTML page (403 while the app is stopped).
    const platformPage = { headers: { get: () => 'text/html' } };
    test.each([403, 502, 503])('a platform HTML %s page while the app is being updated keeps trying and then opens', async status => {
        const h = harness(); await flush();
        await h.reply(0, status, null, platformPage);
        for (let attempt = 1; attempt <= 12; attempt += 1) {
            expect(h.status).toBe('loading');
            expect(h.elements.dashboardHeading.textContent).toBe('No Fries is being updated');
            expect(h.elements.dashboardMessage.textContent).toBe('This usually takes a couple of minutes. We\'ll keep trying…');
            expect(h.elements.dashboardStatus.textContent).toBe('Your work is saved. You do not need to sign in again.');
            expect(h.elements.dashboardSignIn.hidden).toBe(true);
            jest.advanceTimersByTime(9999); await flush(); expect(h.requests).toHaveLength(attempt);
            jest.advanceTimersByTime(1); await flush(); expect(h.requests).toHaveLength(attempt + 1);
            if (attempt < 12) await h.reply(attempt, status, null, platformPage);
        }
        await h.open(state(), 'Back after the update', 12);
        expect(h.status).toBe('ready');
        expect(h.elements.dashboardApp.textContent).toContain('Back after the update');
        expect(h.window.location.assign).not.toHaveBeenCalled();
    });
    test('a platform page that lasts longer than about three minutes ends in the temporary-problem state with Retry', async () => {
        const h = harness(); await flush();
        for (let attempt = 0; attempt < 18; attempt += 1) {
            await h.reply(attempt, 403, null, platformPage);
            expect(h.status).toBe('loading');
            jest.advanceTimersByTime(10000); await flush();
        }
        expect(h.requests).toHaveLength(19);
        await h.reply(18, 403, null, platformPage);
        expect(h.status).toBe('unavailable'); expect(h.requests).toHaveLength(19);
        expect(h.elements.dashboardSignIn.hidden).toBe(true);
    });
    test.each([
        ['the app\'s own JSON 403', 403, { code: 'dashboard_access_denied' }, undefined, 'denied'],
        ['an HTML page with status 200', 200, null, platformPage, 'unavailable'],
        ['D-046 an HTML session 401', 401, null, platformPage, 'unauthenticated'],
        ['a redirected HTML 403', 403, null, { ...platformPage, redirected: true }, 'unavailable']
    ])('%s is not treated as an update in progress', async (_name, status, body, extra, expected) => {
        const h = harness(); await flush();
        await h.reply(0, status, body, extra);
        expect(h.status).toBe(expected); expect(h.requests).toHaveLength(1);
        expect(h.elements.dashboardHeading.textContent).not.toBe('No Fries is being updated');
    });

    test.each([
        { authenticated: false }, { purpose: 'customer_dashboard' }, { generation: 'A'.repeat(64) },
        { generation: null }, { selectedBindingId: 'not-a-uuid' }, { expiresAt: '2026-09-09T00:30:00Z' },
        { expiresAt: '+010000-01-01T00:00:00.000Z' }, { expiresAt: '0000-01-01T00:00:00.000Z' },
        { schemaVersion: 2 }, { extra: true }
    ])('rejects a malformed closed session %j', async extra => {
        const h = harness(); await flush(); await h.reply(0, 200, state(A, GA, extra));
        expect(h.status).toBe('unavailable'); expect(h.requests).toHaveLength(1);
    });

    test.each([
        { redirected: true }, { type: 'opaque' }, { type: 'opaqueredirect' },
        { headers: { get: () => 'text/html' } }, { headers: { get: () => 'application/jsonp' } },
        { json: async () => { throw new Error('invalid JSON'); } }
    ])('rejects unsafe JSON response transport %j', async extra => {
        const h = harness(); await flush(); await h.reply(0, 200, state(), extra);
        expect(h.status).toBe('unavailable'); expect(h.requests).toHaveLength(1);
    });

    test('uses only returned ascending UUID cursors and keeps an existing selection outside page one', async () => {
        const h = harness(); await flush();
        await h.reply(0, 200, state(C)); await h.reply(1, 200, listing([A], A));
        await h.reply(2, 200, projection()); h.load(0); h.load(1); await flush(); await h.reply(3, 200, state(C));
        expect(h.status).toBe('ready'); expect(h.requests.every(r => r.init.method === 'GET')).toBe(true);
        h.click('dashboardMore'); await flush();
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.requests[4].url).toBe('/api/dashboard/organisations?limit=50&afterBindingId=' + A);
        await h.reply(4, 200, listing([B, C]));
        expect(h.elements.dashboardChoices.children.map(n => n.textContent)).toEqual(['Organisation 1', 'Organisation 2', 'Organisation 3']);
        expect(h.elements.dashboardMore.hidden).toBe(true);
        expect(h.window.location.hash).toBe('');
    });

    test.each([
        listing([B, A]), listing([A, A]), listing([], A), listing([A], B),
        { ...listing(), bindings: [{ bindingId: A, organisationLabel: '' }] },
        { ...listing(), bindings: [{ bindingId: A, organisationLabel: 'x'.repeat(201) }] },
        { ...listing(), bindings: [{ bindingId: A, organisationLabel: 'Name\u0000secret' }] },
        { ...listing(), bindings: [{ bindingId: A, organisationLabel: 'Valid', tenantId: 'extra' }] },
        { ...listing(), nextAfterBindingId: 'https://bad.example' }
    ])('rejects malformed or repeating directory data %j', async body => {
        const h = harness(); await flush(); await h.reply(0, 200, state(null)); await h.reply(1, 200, body);
        expect(h.status).toBe('unavailable'); expect(h.elements.dashboardChoices.children).toHaveLength(0); expect(h.native).toHaveLength(0);
    });

    test('rejects a non-advancing subsequent page without retaining old organisation labels', async () => {
        const h = harness(); await flush(); await h.reply(0, 200, state(null)); await h.reply(1, 200, listing([A], A));
        h.click('dashboardMore'); await flush(); await h.reply(2, 200, listing([A], A));
        expect(h.status).toBe('unavailable'); expect(h.elements.dashboardChoices.children).toHaveLength(0);
    });

    test('keeps labels as text and never lets them choose URLs or selectors', async () => {
        const h = harness(); await flush(); await h.reply(0, 200, state(null));
        await h.reply(1, 200, { ...listing([A]), bindings: [{ bindingId: A, organisationLabel: '<script>synthetic only</script>' }] });
        const button = h.elements.dashboardChoices.children[0];
        expect(button.textContent).toBe('<script>synthetic only</script>'); expect(button.children).toHaveLength(0);
        expect(h.requests.map(r => r.url)).toEqual(['/api/dashboard/session', '/api/dashboard/organisations?limit=50']);
    });

    test.each(['initialization', 'selection'])('retains exact %s command after a timeout; focus does not submit a competing mutation', async kind => {
        const h = harness(); await flush(); let index;
        if (kind === 'initialization') { await h.reply(0, 409, { code: 'dashboard_initialization_required' }); index = 1; }
        else {
            await h.reply(0, 200, state(null)); await h.reply(1, 200, listing());
            h.elements.dashboardChoices.children[0].click(); await flush(); index = 2;
        }
        const original = h.requests[index].init.body;
        jest.advanceTimersByTime(12000); await flush();
        expect(h.status).toBe('unavailable'); expect(h.requests[index].init.signal.aborted).toBe(true);
        h.window.dispatch('focus'); await flush();
        expect(h.requests).toHaveLength(index + 1); expect(h.elements.dashboardSignOut.hidden).toBe(true);
        h.click('dashboardRetry'); await flush();
        expect(h.requests[index + 1].init.body).toBe(original);
        expect(h.window.crypto.randomUUID).toHaveBeenCalledTimes(1);
        expect(h.elements.dashboardStatus.textContent).not.toMatch(/cancelled|rolled back|not submitted/i);
    });

    test('an unconfirmed organisation selection retries the same command and shows no read receipt', async () => {
        const h = harness({ external: true }); await flush();
        const consultant = { purpose: 'customer', accountType: 'consultant' };
        await h.reply(0, 200, state(null, GA, consultant)); await h.reply(1, 200, listing());
        h.elements.dashboardChoices.children[0].click(); await flush();
        const selection = h.requests[2];
        await h.reply(2, 503, { code: 'dashboard_unavailable' });
        expect(h.status).toBe('unavailable');
        expect(h.elements.dashboardMessage.textContent).toContain('could not confirm your organisation selection');
        expect(h.elements.dashboardStatus.textContent).not.toContain('Support reference');
        h.click('dashboardRetry'); await flush();
        expect(h.requests[3].url).toBe(selection.url);
        expect(h.requests[3].init).toMatchObject({ method: 'POST', body: selection.init.body });
        await h.reply(3, 200, { schemaVersion: 1, generation: GB, selectedBindingId: A });
        await h.open(state(A, GB, consultant));
        expect(h.status).toBe('ready');
    });

    test('after selection is confirmed a load timeout retries reads and keeps only the current read receipt', async () => {
        const h = harness({ external: true }); await flush();
        const consultant = { purpose: 'customer', accountType: 'consultant' };
        await h.reply(0, 200, state(null, GA, consultant)); await h.reply(1, 200, listing());
        h.elements.dashboardChoices.children[0].click(); await flush();
        await h.reply(2, 200, { schemaVersion: 1, generation: GB, selectedBindingId: A });
        const selected = state(A, GB, consultant);
        await h.reply(3, 200, selected); await h.reply(4, 200, listing());
        expect(h.requests[5].url).toBe('/api/dashboard/bootstrap');
        jest.advanceTimersByTime(12000); await flush();
        expect(h.status).toBe('unavailable');
        expect(h.elements.dashboardMessage.textContent).toContain('dashboard took too long to open');
        expect(h.elements.dashboardStatus.textContent).not.toContain('Support reference');
        h.click('dashboardRetry'); await flush();
        await h.reply(6, 200, selected); await h.reply(7, 200, listing());
        const ref = 'NF-0123456789ABCDEF';
        await h.reply(8, 503, { code: 'dashboard_unavailable' }, { headers: { get: key =>
            key === 'content-type' ? 'application/json' : key === 'x-nofries-support-reference' ? ref : null } });
        expect(h.elements.dashboardMessage.textContent).toContain('organisation selection was confirmed');
        expect(h.elements.dashboardMessage.textContent).not.toContain('too long');
        expect(h.elements.dashboardStatus.textContent).toContain(ref);
        h.click('dashboardRetry'); await flush();
        expect(h.elements.dashboardStatus.textContent).not.toContain(ref);
        await h.open(selected);
        expect(h.status).toBe('ready');
        expect(h.requests.slice(3).every(request => request.init.method === 'GET')).toBe(true);
    });

    test.each([true, false])('requires secure UUID generation for initialization/selection (initial=%s)', async initial => {
        const h = harness({ noCrypto: true }); await flush();
        if (initial) await h.reply(0, 409, { code: 'dashboard_initialization_required' });
        else { await h.reply(0, 200, state(null)); await h.reply(1, 200, listing()); h.elements.dashboardChoices.children[0].click(); await flush(); }
        expect(h.status).toBe('unavailable'); expect(h.requests.some(r => r.init.method === 'POST')).toBe(false);
    });

    test('drops an acknowledged old receipt when current authority has changed and bounds repeated reconciliation', async () => {
        const h = harness(); await flush();
        for (let round = 0; round < 3; round += 1) {
            const i = round * 4;
            await h.reply(i, 200, state(A, GA)); await h.reply(i + 1, 200, listing()); await h.reply(i + 2, 200, projection('Obsolete'));
            h.load(round * 2); h.load(round * 2 + 1); await flush(); await h.reply(i + 3, 200, state(B, GB));
        }
        expect(h.status).toBe('unavailable'); expect(h.requests).toHaveLength(12); expect(h.mounts).toHaveLength(0);
    });

    test.each(registry.modules.map(m => '#' + m.route))('keeps only an exact known sign-in route %s', async hash => {
        const h = harness({ hash }); await flush();
        expect(h.elements.dashboardSignIn.href).toBe('/api/auth/login?returnTo=' + encodeURIComponent('/dashboard' + hash));
    });

    test.each(['#' + A, '#services?tenant=' + A, '#unknown', '#/services', '#services/child'])('discards unsafe sign-in navigation %s', async hash => {
        const h = harness({ hash }); await flush(); expect(h.elements.dashboardSignIn.href).toBe('/api/auth/login?returnTo=%2Fdashboard');
    });
});

describe('dashboard asynchronous ownership and sign-out', () => {
    test.each([
        [undefined, '/login'], ['auto', '/login'], ['unexpected', '/login'],
        ['legacy', '/login?provider=legacy'], ['external', '/login?provider=external'],
        ['staff', '/api/auth/login?returnTo=%2Fdashboard%23overview']
    ])('provider %s retains the correct entry after initial and returning session expiry', async (provider, expected) => {
        const h = harness({ provider, hash: '#overview' }); await flush();
        await h.reply(0, 401, { code: 'authentication_required' });
        expect(h.elements.dashboardSignIn.href).toBe(expected);
        h.click('dashboardRetry'); await flush(); await h.open();
        h.event('focus'); await flush(); await h.reply(5, 401, { code: 'authentication_required' });
        expect(h.status).toBe('expired'); expect(h.elements.dashboardApp.hidden).toBe(true);
        expect(h.elements.dashboardSignIn.href).toBe(expected);
        expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
    });
    test('external expired sessions and completed logout return to the external entry', async () => {
        const h = harness({ external: true }); await flush();
        expect(h.elements.dashboardSignIn.href).toBe('/login?provider=external');
        await h.open(); h.click('dashboardSignOut'); await flush();
        await h.reply(4, 200, { schemaVersion: 1, loggedOut: true });
        expect(h.window.location.assign).toHaveBeenCalledWith('/login?provider=external');
    });
    test.each(['focus', 'persisted page restoration', 'organisation selection'])('preserves the navigated view after %s revalidation', async trigger => {
        const h = harness({ hash: '#overview' }); await flush(); await h.open();
        h.elements.dashboardApp.querySelectorAll('a').find(link => link.href === '#services').click();
        expect(h.window.location.hash).toBe('#services');
        expect(h.elements.dashboardApp.querySelector('h1').textContent).toBe('Services');
        let next = state();
        if (trigger === 'organisation selection') {
            h.elements.dashboardChoices.children[1].click(); await flush();
            expect(JSON.parse(h.requests[4].init.body)).toMatchObject({ bindingId: B, expectedGeneration: GA });
            await h.reply(4, 200, { schemaVersion: 1, generation: GB, selectedBindingId: B });
            next = state(B, GB);
        } else if (trigger === 'persisted page restoration') {
            h.window.dispatch('pagehide'); h.event('pageshow', { persisted: true }); await flush();
        } else {
            h.window.dispatch('focus'); await flush();
            expect(h.mounts[0].destroy).not.toHaveBeenCalled();
            await h.reply(4, 200, next); await h.reply(5, 200, listing());
            await h.reply(6, 200, projection('Changed display requires fresh mount'));
        }
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        const first = h.requests.length - 1;
        expect(h.requests[first].url).toBe('/api/dashboard/session');
        await h.open(next, 'Fresh authorised organisation', first);
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(2);
        expect(h.window.location.hash).toBe('#services');
        expect(h.elements.dashboardApp.querySelector('h1').textContent).toBe('Services');
        expect(h.elements.dashboardApp.textContent).toContain('Fresh authorised organisation');
    });

    test('uses navigation changed while the final fresh session read is pending', async () => {
        const h = harness({ hash: '#overview' }); await flush();
        await h.reply(0, 200, state()); await h.reply(1, 200, listing()); await h.reply(2, 200, projection());
        h.load(0); h.load(1); await flush();
        expect(h.requests[3].url).toBe('/api/dashboard/session'); expect(h.mounts).toHaveLength(0);
        h.window.location.hash = '#services';
        await h.reply(3, 200, state());
        expect(h.status).toBe('ready');
        expect(h.elements.dashboardApp.querySelector('h1').textContent).toBe('Services');
        expect(h.window.location.hash).toBe('#services');
    });

    test.each(['#' + A, '#services?tenant=' + A, '#unknown', '#/services', '#services/child'])('falls back safely when the route changes to %s before remount', async hash => {
        const h = harness({ hash: '#services' }); await flush(); await h.open();
        expect(h.elements.dashboardApp.querySelector('h1').textContent).toBe('Services');
        h.window.location.hash = hash; h.window.dispatch('focus'); await flush();
        await h.reply(4, 200, state()); await h.reply(5, 200, listing());
        await h.reply(6, 200, projection('Changed display requires fresh mount'));
        await h.open(state(), 'Fresh authorised organisation', 7);
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(2);
        expect(h.elements.dashboardApp.querySelector('h1').textContent).toBe('Overview');
        expect(h.elements.dashboardApp.textContent).not.toContain(hash);
        expect(h.requests.every(request => !request.url.includes(hash.slice(1)))).toBe(true);
    });

    test('a held selection acknowledgement cannot reconcile after focus replacement, and retry preserves the original command', async () => {
        const h = harness(); await flush(); await h.reply(0, 200, state(null)); await h.reply(1, 200, listing());
        const oldButton = h.elements.dashboardChoices.children[0];
        oldButton.click(); oldButton.click(); await flush();
        const original = h.requests[2]; expect(h.requests).toHaveLength(3);
        h.window.dispatch('focus'); await flush();
        original.resolve(response(200, { schemaVersion: 1, generation: GB, selectedBindingId: A })); await flush();
        expect(h.status).toBe('unavailable'); expect(h.requests).toHaveLength(3); expect(h.mounts).toHaveLength(0);
        h.click('dashboardRetry'); await flush(); expect(h.requests[3].init.body).toBe(original.init.body);
        await h.reply(3, 200, { schemaVersion: 1, generation: GB, selectedBindingId: A });
        await h.open(state(B, GC), 'Newer selection after original commit', 4);
        expect(h.mounts[0].model.context.displayName).toBe('Newer selection after original commit');
        expect(h.requests[6].init.headers['X-NoFries-Dashboard-Generation']).toBe(GC);
    });

    test('an obsolete chooser click cannot issue a command after A to B to A cycles', async () => {
        const h = harness(); await flush(); await h.reply(0, 200, state(null)); await h.reply(1, 200, listing());
        const obsolete = h.elements.dashboardChoices.children[0];
        h.window.dispatch('focus'); await flush(); await h.reply(2, 200, state(B, GB));
        await h.open(state(B, GB), 'B', 3);
        h.window.dispatch('focus'); await flush(); await h.reply(7, 200, state(A, GA));
        await h.open(state(A, GA), 'A again', 8);
        obsolete.click(); await flush();
        expect(h.requests).toHaveLength(12); expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
        expect(h.elements.dashboardApp.textContent).toContain('A again');
    });

    test('a valid body that arrives after the request deadline cannot revive a failed cycle', async () => {
        const h = harness(); await flush();
        const body = deferred(); await h.reply(0, 200, null, { json: () => body.promise });
        jest.advanceTimersByTime(12000); await flush(); expect(h.status).toBe('unavailable');
        body.resolve(state()); await flush(); expect(h.requests).toHaveLength(1); expect(h.status).toBe('unavailable');
        expect(h.elements.dashboardApp.children).toHaveLength(0);
    });

    test.each(['directory', 'bootstrap'])('old %s completion cannot render after A to B to A replacement', async stage => {
        const h = harness(); await flush(); await h.reply(0, 200, state());
        if (stage === 'bootstrap') await h.reply(1, 200, listing());
        const old = h.requests[h.requests.length - 1];
        h.window.dispatch('pagehide'); h.event('pageshow', { persisted: true }); await flush();
        const b = h.requests.length - 1; await h.open(state(B, GB), 'B current', b);
        h.window.dispatch('focus'); await flush(); const a = h.requests.length - 1;
        await h.reply(a, 200, state(A, GA)); await h.open(state(A, GA), 'A current again', a + 1);
        const focus = h.document.activeElement;
        old.resolve(response(200, stage === 'directory' ? listing([C]) : projection('Obsolete A'))); await flush();
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(2);
        expect(h.elements.dashboardApp.textContent).toContain('A current again'); expect(h.elements.dashboardApp.textContent).not.toContain('Obsolete');
        expect(h.document.activeElement).toBe(focus); expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1); expect(h.mounts[1].destroy).not.toHaveBeenCalled();
    });

    test.each(['load', 'error', 'timeout'])('old native %s callbacks cannot mount, fail or clean up a newer cycle', async kind => {
        const h = harness(); await flush(); await h.reply(0, 200, state()); await h.reply(1, 200, listing()); await h.reply(2, 200, projection('Old'));
        const callbacks = h.native.slice().map(node => ({ load: node.onload, error: node.onerror }));
        h.window.dispatch('pagehide'); h.event('pageshow', { persisted: true }); await flush();
        await h.open(state(B, GB), 'B current', 3);
        h.window.dispatch('focus'); await flush(); await h.reply(7, 200, state(A, GA));
        await h.open(state(A, GA), 'A current again', 8);
        if (kind === 'timeout') jest.advanceTimersByTime(12000);
        else callbacks.forEach(callback => callback[kind]());
        await flush();
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(2);
        expect(h.elements.dashboardApp.textContent).toContain('A current again'); expect(h.mounts[1].destroy).not.toHaveBeenCalled();
        expect(h.document.head.children).toHaveLength(2);
    });

    test('a reload that clears the focused dashboard keeps focus on the announced loading heading', async () => {
        const h = harness(); await flush(); await h.open();
        expect(fs.readFileSync(path.join(__dirname, '../app/dashboard.html'), 'utf8')).toMatch(/<p id="dashboardMessage" aria-live="polite">/);
        h.elements.dashboardApp.querySelector('main').focus();
        h.event('pageshow', { persisted: true }); await flush();
        expect(h.status).toBe('loading');
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.document.activeElement).toBe(h.elements.dashboardHeading);
        expect(h.elements.dashboardMessage.textContent).toBe('Getting your dashboard ready. This can take up to 20 seconds.');
    });

    test('a reload does not move focus that was outside the dashboard', async () => {
        const h = harness(); await flush(); await h.open();
        const outside = h.document.createElement('a'); h.document.body.append(outside); outside.focus();
        h.event('pageshow', { persisted: true }); await flush();
        expect(h.status).toBe('loading'); expect(h.document.activeElement).toBe(outside);
    });

    test('a stale error and delayed focus revalidation cannot erase or focus over a current mount', async () => {
        const h = harness(); await flush(); await h.open();
        h.window.dispatch('focus'); await flush(); const old = h.requests[4];
        expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        h.window.dispatch('pagehide'); h.event('pageshow', { persisted: true }); await flush();
        await h.open(state(B, GB), 'Fresh B', 5);
        const focus = h.document.activeElement;
        old.reject(new Error('sensitive provider detail')); await flush();
        expect(h.status).toBe('ready'); expect(h.elements.dashboardApp.textContent).toContain('Fresh B'); expect(h.document.activeElement).toBe(focus);
    });

    test('expiry clears a mounted view and a later 401 is shown as expired', async () => {
        const h = harness(); await flush(); await h.open(state(A, GA, { expiresAt: '2026-09-08T23:30:02.000Z' }));
        jest.advanceTimersByTime(2000); await flush(); expect(h.status).toBe('expired');
        expect(h.elements.dashboardApp.children).toHaveLength(0); expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        h.window.dispatch('focus'); await flush(); await h.reply(4, 401, { code: 'authentication_required' });
        expect(h.status).toBe('expired'); expect(h.elements.dashboardSignIn.hidden).toBe(false);
    });

    test('pagehide destroys the view and persisted page restoration starts a fresh authority check', async () => {
        const h = harness(); await flush(); await h.open(); h.window.dispatch('pagehide');
        expect(h.elements.dashboardApp.children).toHaveLength(0); expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        h.event('pageshow', { persisted: true }); await flush(); expect(h.requests[4].url).toBe('/api/dashboard/session');
        await h.reply(4, 403, { code: 'access_denied' }); expect(h.status).toBe('denied'); expect(h.elements.dashboardApp.hidden).toBe(true);
    });

    test.each(['script', 'style', 'factory', 'integrity'])('keeps the mount empty after native %s failure', async kind => {
        const h = harness({ noFactory: kind === 'factory' }); await flush();
        if (kind === 'integrity') h.elements.dashboardStyleIntegrity.setAttribute('content', 'sha256-invalid');
        await h.reply(0, 200, state()); await h.reply(1, 200, listing()); await h.reply(2, 200, projection());
        if (kind !== 'integrity') { h.load(0, kind === 'script'); h.load(1, kind === 'style'); await flush(); }
        expect(h.status).toBe('unavailable'); expect(h.mounts).toHaveLength(0); expect(h.elements.dashboardApp.children).toHaveLength(0);
    });

    test('requires protected composition metadata before mounting ready Cyber', async () => {
        const h = harness(); await flush(); await h.reply(0, 200, state()); await h.reply(1, 200, listing());
        const model = JSON.parse(JSON.stringify(projection())); model.modules.find(m => m.key === 'cyber_security').state = 'ready';
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
        expect(h.requests[3].url).toBe('/api/dashboard/modules/cyber_security');
        await h.reply(3, 404, { code: 'dashboard_not_found' });
        expect(h.factory.validate).not.toHaveBeenCalled(); expect(h.mounts).toHaveLength(0); expect(h.status).toBe('unavailable');
    });

    test('preserves a genuine disabled Cyber projection while mounting its ready Overview', async () => {
        const h = harness(); await flush(); await h.reply(0, 200, state()); await h.reply(1, 200, listing());
        const model = projectDashboard(fixture({ now: NOW, enabled: { cyber_security: false } }));
        expect(model.modules.find(m => m.key === 'cyber_security').state).toBe('disabled');
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush(); await h.reply(3, 200, state());
        expect(h.status).toBe('ready'); expect(h.mounts[0].model.modules.find(m => m.key === 'cyber_security').state).toBe('disabled');
        expect(h.mounts[0].config).not.toHaveProperty('mountCyber');
    });

    test('sign-out clears immediately, retains uncertainty and navigates only after a valid acknowledgement', async () => {
        const h = harness(); await flush(); await h.open(); h.click('dashboardSignOut'); await flush();
        expect(h.elements.dashboardApp.children).toHaveLength(0); expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.requests[4].url).toBe('/api/dashboard/logout'); expect(h.requests[4].init.body).toBe('{}');
        await h.reply(4, 503, { code: 'dashboard_outcome_ambiguous' });
        expect(h.status).toBe('signout'); expect(h.window.location.assign).not.toHaveBeenCalled();
        h.click('dashboardRetry'); await flush(); expect(h.requests[5].init.body).toBe('{}');
        await h.reply(5, 200, { schemaVersion: 1, loggedOut: true });
        expect(h.window.location.assign).toHaveBeenCalledWith('/'); expect(h.mounts).toHaveLength(1);
    });

    test('a malformed sign-out acknowledgement never announces success and a genuine 401 shows expired', async () => {
        const h = harness(); await flush(); await h.open(); h.click('dashboardSignOut'); await flush();
        await h.reply(4, 200, { schemaVersion: 1, loggedOut: true, extra: true });
        expect(h.status).toBe('signout'); expect(h.window.location.assign).not.toHaveBeenCalled();
        h.click('dashboardRetry'); await flush(); await h.reply(5, 401, { code: 'authentication_required' });
        expect(h.status).toBe('expired'); expect(h.window.location.assign).not.toHaveBeenCalled();
    });
});


describe('ready Cyber composition', () => {
    async function ready(h, mode = 'editable', extra = {}, session = state(), prepareModel) {
        await flush(); await h.reply(0, 200, session); await h.reply(1, 200, listing());
        const model = JSON.parse(JSON.stringify(projection())); model.modules.find(item => item.key === 'cyber_security').state = 'ready';
        if (prepareModel) prepareModel(model);
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
        expect(h.requests[3].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        h.cyberProjection = { schemaVersion: 1, context: model.context, generatedAt: model.generatedAt, module: model.modules.find(item => item.key === 'cyber_security'), summary: { state: 'empty', attention: [], metrics: [] }, services: [], admissionGranted: false, providerAccessGranted: false, metadata: createNcscQuestionnaireMetadata(), presentationMode: mode, ...extra };
        await h.reply(3, 200, h.cyberProjection);
        await h.reply(4, 200, session);
    }
    const registry = require('../api/shared/protectedAssets/dashboardRegistry');
    const tuple = ({ moduleId, profileId, version }) => ({ moduleId, profileId, version });
    async function pick(grants, allowCollection = true, hash = '#cyber-security', mode = 'editable', paidPage) {
        const h = harness({ cyber: true, hash });
        h.paidScripts = [];
        h.window.NoFriesDashboardRegistry = registry;
        h.window.crypto.subtle = { digest: async (_algorithm, bytes) => crypto.createHash('sha256').update(bytes).digest() };
        const append = h.document.head.append;
        h.document.head.append = node => {
            append(node);
            if (node.src?.includes('/frameworks/')) h.paidScripts.push(node.src);
            if (!node.src?.includes('/assets/collection.js?')) return;
            expect(node.integrity).toBe(registry.rendererIntegrity.collection);
            if (!allowCollection) { node.onerror(); return; }
            h.window.NoFriesPaidCollection = require('../api/shared/protectedAssets/paidCollection');
            node.onload();
        };
        await ready(h, mode, grants ? { paidFrameworks: grants } : {});
        if (grants && hash === '#cyber-security' && mode === 'editable') {
            expect(h.requests[5].url).toBe('/api/dashboard/ncsc/assessments?limit=50');
            expect(h.requests[5].init.method).toBe('GET');
            expect(h.requests[5].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
            await ncscReply(h, 5, 200, { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null });
            // Each included paid card reads its saved progress; none is saved yet.
            if (allowCollection) await answerPaidStatus(h, grants.length, paidPage);
        }
        h.base = h.requests.length;
        return h;
    }
    const paidPath = ref => '/api/dashboard/frameworks/' + ref.profileId + '/' + ref.version + '/assessments';
    async function answerPaidStatus(h, count, page = ref => ({ schemaVersion: 1, publication: { status: 'published',
        profile: { id: ref.profileId, version: ref.version } }, assessments: [], nextAfterAssessmentId: null })) {
        await flush();
        const reads = h.requests.map((row, index) => [row, index]).filter(([row]) => row.url.includes('/frameworks/'));
        expect(reads).toHaveLength(count);
        for (const [row, index] of reads) {
            const ref = registry.paidFrameworks.find(item => row.url === paidPath(item));
            expect(ref).toBeTruthy(); expect(row.init.method).toBe('GET');
            expect(row.init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
            await h.reply(index, 200, page(ref));
        }
    }
    const pickButton = (h, text) => h.elements.dashboardApp.querySelectorAll('button').find(button => button.textContent === text);
    // A paid card's button reads Start, Continue or View results once its saved progress is known.
    const paidButton = (h, ref) => h.elements.dashboardApp.querySelectorAll('button')
        .find(button => button.getAttribute('aria-label')?.endsWith(' — ' + ref.label));
    const previewHref = '/fictional-iso-example.html';
    test('a read-only hub with a draft reports no submission and leaves the draft unread', async () => {
        const h = harness({ cyber: true, hash: '#cyber-security' });
        h.window.NoFriesDashboardRegistry = registry;
        const stored = await records();
        stored.execute(createCommand('private-draft', 'draft-create', 'Fictional workshop'));
        await ready(h, 'read-only', { paidFrameworks: [] });
        await ncscReply(h, 5, 200, stored.list());
        expect(h.elements.dashboardApp.textContent).toContain('No submitted result');
        expect(h.elements.dashboardApp.textContent).not.toMatch(/Not started|private-draft/);
        expect(h.requests).toHaveLength(6);
        h.window.dispatch('pagehide');
    });
    test('the hub uses the shared result headline and opens the same submitted NCSC assessment', async () => {
        const h = harness({ cyber: true, hash: '#cyber-security' });
        h.window.NoFriesDashboardRegistry = registry;
        const ncsc = jest.fn(() => ({ headline: 'Shared NCSC headline', note: '' }));
        h.window.NoFriesCheckHeadlines = { ncsc };
        const stored = await records();
        stored.execute(createCommand('hub-result', 'hub-create', 'Fictional workshop'));
        stored.execute(saveCommand('hub-result', 0, 'hub-save', allResponses('yes')));
        stored.execute(submitCommand('hub-result', 1, 'hub-submit'));
        await ready(h, 'editable', { paidFrameworks: [] });
        await ncscReply(h, 5, 200, stored.list());
        await ncscReply(h, 6, 200, stored.read('hub-result'));
        expect(ncsc).toHaveBeenCalledTimes(1);
        const button = pickButton(h, 'View results');
        expect(button.parentElement.textContent).toContain(' Shared NCSC headline');
        // Mockup match (#1474): the date is a small "Done" tag.
        expect(button.parentElement.querySelector('.check-hub-done').textContent).toMatch(/^Done \d+ \w+$/);
        // Design review 9 Dec (#1460): the card says what the check covers and how long it takes; done = mustard.
        expect(button.parentElement.textContent).toContain('16 questions · about 15 min');
        expect(button.parentElement.classList.contains('check-hub-card')).toBe(true);
        expect(button.className).toBe('dashboard-button');
        const start = pickButton(h, 'Start');
        if (start) expect(start.className).toBe('dashboard-button dashboard-button-secondary');
        button.click(); await flush();
        expect(h.requests[7].url).toBe('/api/dashboard/ncsc/assessments/hub-result');
        expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
        h.window.dispatch('pagehide');
    });
    test.each([
        ['flag off', undefined, 0], ['free only', [], 1], ['NIST', [0], 0], ['ISO', [1], 0], ['both', [0, 1], 0]
    ])('free comparison on Overview and submitted NCSC results: %s', async (_, included, count) => {
        const h = harness({ cyber: true, hash: '#overview' });
        h.window.NoFriesDashboardRegistry = registry;
        const projection = included ? { paidFrameworks: included.map(i => tuple(registry.paidFrameworks[i])) } : {};
        await ready(h, 'editable', projection);
        const root = h.elements.dashboardApp;
        const comparison = () => root.querySelectorAll('a').filter(link => link.textContent === 'Compare assessment options');
        expect(comparison()).toHaveLength(0);
        root.querySelectorAll('a').find(link => link.href === '#cyber-security').click();
        await flush();
        expect(comparison()).toHaveLength(0);
        if (included) {
            await ncscReply(h, 5, 200, { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null });
            pickButton(h, 'Start').click();
        }
        await flush();
        const stored = await records();
        stored.execute(createCommand('result', 'create-result', 'Fictional workshop'));
        stored.execute(saveCommand('result', 0, 'save-result', allResponses('yes')));
        stored.execute(submitCommand('result', 1, 'submit-result'));
        await ncscReply(h, included ? 6 : 5, 200, stored.list());
        expect(comparison()).toHaveLength(0);
        root.querySelector('.ncsc-assessment-list').querySelector('button').click();
        await flush(); await ncscReply(h, included ? 7 : 6, 200, stored.read('result'));
        expect(root.querySelector('.ncsc-results')).toBeTruthy();
        expect(comparison()).toHaveLength(count);
        if (count) {
            comparison()[0].click(); await flush();
            expect(root.textContent).toContain('Choose an assessment');
            expect(root.querySelectorAll('a').some(link => link.href === previewHref)).toBe(true);
            expect(comparison()).toHaveLength(0);
        }
        expect(h.requests.every(row => row.init.method === 'GET' && !row.url.includes('/frameworks/'))).toBe(true);
    });
    test.each([{ included: [] }, { included: [0] }, { included: [1] }, { included: [0, 1, 2] }])(
        'fictional example links appear only on locked cards (included indices $included)', async ({ included }) => {
            const h = await pick(included.map(index => tuple(registry.paidFrameworks[index])));
            const root = h.elements.dashboardApp;
            const previews = {
                'nf-nist-csf-2-0-core': ['/fictional-nist-example.html', 'View a fictional NIST CSF 2.0 example'],
                'nf-iso-27001-2022-readiness': [previewHref, 'View a fictional ISO 27001 example']
            };
            // Locked checks are tiles in one "Paid checks" panel with a single price and Request access.
            const paid = root.querySelectorAll('.dashboard-paid-checks');
            const anyLocked = included.length < registry.paidFrameworks.length;
            expect(paid).toHaveLength(anyLocked ? 1 : 0);
            if (anyLocked) {
                expect(paid[0].querySelectorAll('a').filter(link => link.href === '/contact.html?service=framework_readiness').map(link => link.textContent)).toEqual(['Request access']);
                expect(paid[0].textContent.match(/NZ\$9\.90 \+ GST a month unlocks NIST, ISO and Health Level 2\./g)).toHaveLength(1);
            }
            for (const [index, ref] of registry.paidFrameworks.entries()) {
                const locked = !included.includes(index);
                const card = locked ? root.querySelectorAll('.dashboard-paid-check-tile').find(tile => tile.querySelector('h3')?.textContent === ref.label)
                    : root.querySelectorAll('.dashboard-panel').find(panel => panel.querySelector('h2')?.textContent === ref.label);
                expect(card).toBeTruthy();
                if (!locked) expect(card.querySelectorAll('a').filter(link => link.href === '/contact.html?service=framework_readiness')).toHaveLength(0);
                const links = card.querySelectorAll('a').filter(link => link.href.startsWith('/fictional-'));
                expect(links).toHaveLength(included.includes(index) || !previews[ref.profileId] ? 0 : 1);
                if (links.length) expect([links[0].href, links[0].textContent]).toEqual(previews[ref.profileId]);
            }
            expect(root.querySelectorAll('a').filter(link => link.href?.startsWith('/fictional-'))).toHaveLength(2 - included.filter(index => index < 2).length);
            // Only the included checks read their own saved progress; locked ones read nothing.
            expect(h.requests.filter(row => row.url.includes('/frameworks/')).map(row => row.url).sort())
                .toEqual(included.map(index => paidPath(registry.paidFrameworks[index])).sort());
        });
    test('the flag-off Cyber Security view has no buyer example entry', async () => {
        const h = harness({ cyber: true, hash: '#cyber-security' });
        await ready(h, 'editable', {});
        expect(h.elements.dashboardApp.textContent).not.toContain('Choose an assessment');
        expect(h.elements.dashboardApp.textContent).not.toContain('Ask No Fries to set this up');
        expect(h.elements.dashboardApp.textContent).not.toMatch(/NZ\$(?:99|990|1,250)/);
        expect(h.elements.dashboardApp.querySelectorAll('a').some(link => link.href?.startsWith('/fictional-'))).toBe(false);
    });
    test('a consultant without a selected organisation cannot open an enquiry with client context', async () => {
        const h = harness({ cyber: true, hash: '#cyber-security' });
        await flush(); await h.reply(0, 200, state(null, GA, { purpose: 'customer', accountType: 'consultant' }));
        await h.reply(1, 200, listing([A, B]));
        expect(h.status).toBe('selection');
        expect(h.elements.dashboardApp.querySelector('dialog')).toBeNull();
        expect(h.requests.map(row => row.url)).toEqual(['/api/dashboard/session', '/api/dashboard/organisations?limit=50']);
    });
    test('locked choices open the contact form and the free choice opens the existing questionnaire', async () => {
        const h = await pick([]), root = h.elements.dashboardApp;
        expect(root.textContent.match(/Locked/g)).toHaveLength(3);
        // #1551 item 6: no caveat footer on dashboard pages.
        expect(root.textContent).not.toContain('not certification');
        const link = root.querySelectorAll('a').find(a => a.textContent === 'Request access');
        expect(link.href).toBe('/contact.html?service=framework_readiness'); expect(h.requests).toHaveLength(6);
        pickButton(h, 'Start').click(); await flush();
        expect(h.requests[6].url).toMatch(/^\/api\/dashboard\/ncsc\/assessments/);
        pickButton(h, 'Back to assessment choices').click(); await flush();
        expect(root.textContent).toContain('Choose an assessment');
        expect(h.requests.every(row => row.init.method === 'GET')).toBe(true);
    });
    test.each(registry.paidFrameworks)('only the selected $label collection can be opened', async ref => {
        const h = await pick([tuple(ref)]), root = h.elements.dashboardApp;
        expect(root.textContent.match(/Locked/g)).toHaveLength(2);
        expect(pickButton(h, 'Open ' + registry.paidFrameworks.find(other => other !== ref).label)).toBeUndefined();
        expect(paidButton(h, ref).textContent).toBe('Start');
        paidButton(h, ref).click(); await flush();
        const path = paidPath(ref), at = h.base;
        expect(h.requests[at].url).toBe(path);
        expect(h.requests[at].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        const page = { schemaVersion: 1, publication: { status: 'published', profile: { id: ref.profileId, version: ref.version } },
            assessments: [{ assessmentId: 'saved-1', status: 'submitted', revision: 3, updatedAt: NOW }], nextAfterAssessmentId: 'saved-1' };
        await h.reply(at, 200, page); expect(root.textContent).toContain('saved-1');
        pickButton(h, 'Load more assessments').click(); await flush();
        expect(h.requests[at + 1].url).toBe(path + '?afterAssessmentId=saved-1');
        await h.reply(at + 1, 403, {}); expect(root.textContent).not.toContain('saved-1');
        pickButton(h, 'Back to assessment choices').click(); await flush();
        expect(root.textContent).toContain('Choose an assessment');
        expect(h.requests.every(row => row.init.method === 'GET')).toBe(true);
    });
    // #1582: a submitted paid check reads as done, like the free checks, from its latest submission.
    const SUBMITTED_AT = '2026-12-10T22:30:00.000Z';
    const sealedPublication = ref => ({ status: 'published', profile: { id: ref.profileId, version: ref.version },
        catalogueSha256: 'a'.repeat(64), sourceCatalogueSha256: 'b'.repeat(64), questions: [{ id: 'q1' }, { id: 'q2' }],
        responseOptions: [{ id: 'yes', label: 'Yes', applicable: true, implementationFactor: 1 },
            { id: 'no', label: 'No', applicable: true, implementationFactor: 0 }] });
    const sealedPage = ref => ({ schemaVersion: 1, publication: sealedPublication(ref),
        assessments: [{ assessmentId: 'sealed-1', status: 'submitted', revision: 2, updatedAt: SUBMITTED_AT }], nextAfterAssessmentId: null });
    const sealedRecord = ref => ({ schemaVersion: 1, assessment: { assessmentId: 'sealed-1', revision: 2, status: 'submitted',
        moduleId: ref.moduleId, profileRef: { profileId: ref.profileId, profileVersion: ref.version,
            catalogueSha256: 'a'.repeat(64), sourceCatalogueSha256: 'b'.repeat(64) },
        responses: [{ itemId: 'q1', optionId: 'yes' }, { itemId: 'q2', optionId: 'no' }] } });
    test.each(registry.paidFrameworks)('a submitted $label shows as done on All checks and opens that submission', async ref => {
        const h = await pick([tuple(ref)], true, '#cyber-security', 'editable', sealedPage), root = h.elements.dashboardApp;
        expect(h.requests[h.base - 1].url).toBe(paidPath(ref) + '/sealed-1');
        await h.reply(h.base - 1, 200, sealedRecord(ref));
        const action = paidButton(h, ref), card = action.parentElement;
        expect(action.textContent).toBe('View results');
        expect(card.querySelector('h2').textContent).toBe(ref.label);
        // The NZ day, as on the free checks: 10 Dec 22:30 UTC is 11 Dec in Auckland.
        expect(card.querySelector('.check-hub-done').textContent).toBe('Done 11 Dec');
        const kind = { 'nf-iso-27001-2022-readiness': 'applicable controls', 'nf-health-level-2-readiness': 'practices' }[ref.profileId] || 'outcomes';
        expect(card.textContent).toContain('1 of 2 ' + kind + ' in place');
        expect(card.textContent).not.toContain('Included');
        action.click(); await flush();
        // The listing, then that same submission.
        expect(h.requests.slice(h.base).map(row => row.url)).toEqual([paidPath(ref)]);
        await h.reply(h.base, 200, sealedPage(ref)); await flush();
        expect(h.requests.at(-1).url).toBe(paidPath(ref) + '/sealed-1');
        expect(h.requests.every(row => row.init.method === 'GET')).toBe(true);
    });
    test('Overview shows a card for each submitted paid check', async () => {
        const grants = registry.paidFrameworks.map(tuple);
        const h = await pick(grants, true, '#overview'), root = h.elements.dashboardApp;
        await answerPaidStatus(h, grants.length, sealedPage);
        await flush();
        for (const ref of registry.paidFrameworks) {
            const index = h.requests.findIndex(row => row.url === paidPath(ref) + '/sealed-1');
            expect(index).toBeGreaterThan(4);
            await h.reply(index, 200, sealedRecord(ref));
        }
        const cards = root.querySelectorAll('.overview-check').filter(card => !card.hidden);
        for (const ref of registry.paidFrameworks) {
            const card = cards.find(item => item.querySelector('h3')?.textContent === ref.label);
            expect(card).toBeTruthy();
            expect(card.textContent).toContain('Saved 11 Dec 2026');
            expect(card.querySelector('a').textContent).toBe('View results');
        }
        expect(h.paidScripts.filter(src => src.includes('/assets/results.js'))).toHaveLength(0);
    });
    test('#948 extras: a refused live request keeps its framework error code, and only that', async () => {
        const ref = registry.paidFrameworks[0], h = harness({ cyber: true, hash: '#cyber-security' });
        h.window.NoFriesDashboardRegistry = registry;
        h.window.crypto.subtle = { digest: async (_algorithm, bytes) => crypto.createHash('sha256').update(bytes).digest() };
        let host;
        const append = h.document.head.append;
        h.document.head.append = node => {
            append(node);
            if (!node.src?.includes('/assets/collection.js?')) return;
            const real = require('../api/shared/protectedAssets/paidCollection');
            h.window.NoFriesPaidCollection = { ...real, mount: (root, input) => { host = input.host; return real.mount(root, input); } };
            node.onload();
        };
        await ready(h, 'editable', { paidFrameworks: [tuple(ref)] }, state(A, GA, { purpose: 'customer', liveAssessmentAvailable: true }));
        await ncscReply(h, 5, 200, { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null });
        pickButton(h, 'Open ' + ref.label).click(); await flush();
        expect(host.liveAssessment).toBe(true);
        const prefix = '/api/dashboard/frameworks/' + ref.profileId + '/' + ref.version + '/assessments';
        for (const [code, kept] of [['framework_quota_exceeded', 'framework_quota_exceeded'], ['dashboard_conflict', undefined]]) {
            const pending = host.request('/assessments/saved-1/confirm', { schemaVersion: 1, itemIds: ['q1'] }).then(() => null, error => error);
            await flush();
            const index = h.requests.findLastIndex(row => row.url === prefix + '/saved-1/confirm');
            expect(h.requests[index].init.method).toBe('POST');
            await h.reply(index, 409, { code });
            const error = await pending;
            expect(error).toMatchObject({ status: 409 });
            expect(error.code).toBe(kept);
        }
    });
    test('#1551 tool reads start the current assessment and first plan page beside the assessment list', async () => {
        const h = harness({ cyber: true, hash: '#cyber-security' });
        await ready(h, 'editable', {}, state(A, GA, { purpose: 'customer', liveAssessmentAvailable: true }));
        const json = value => ({ headers: { get: key => key.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null },
            text: async () => JSON.stringify(value) });
        const cyber = h.mounts[0].config.mountCyber, before = h.requests.length;
        const plans = deferred(), read = jest.fn(() => plans.promise);
        const result = cyber.readToolActions(read); await flush();
        expect(read.mock.calls).toEqual([['/api/dashboard/improvement/plans?limit=20']]);
        // Both are in flight together, before either answers.
        const LIST = '/api/dashboard/ncsc/assessments?limit=100', CURRENT = '/api/dashboard/ncsc/assessments?view=current';
        expect(h.requests.slice(before).map(row => row.url).sort()).toEqual([LIST, CURRENT].sort());
        const at = (url, from) => h.requests.findIndex((row, index) => index >= from && row.url === url);
        const list = { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null }, live = { schemaVersion: 1, current: null, draft: null, answeredAt: null };
        await h.reply(at(CURRENT, before), 200, live, json(live)); await h.reply(at(LIST, before), 200, list, json(list));
        await expect(result).resolves.toBeNull();
        expect(read).toHaveBeenCalledTimes(1);
        // A failed list still fails the read; the early current read is not used on its own.
        const again = cyber.readBoardChecks().then(() => null, error => error); await flush();
        const next = h.requests.length - 2;
        await h.reply(at(CURRENT, next), 200, live, json(live)); await h.reply(at(LIST, next), 503, { code: 'dashboard_unavailable' }, json({ code: 'dashboard_unavailable' }));
        expect(await again).toBeInstanceOf(Error);
    });
    test.each([['flag off', null], ['free only', []]])('Overview %s does not request a paid script or record', async (_label, grants) => {
        const h = await pick(grants, true, '#overview');
        expect(h.elements.dashboardApp.textContent).toContain('Overview');
        expect(h.requests.some(row => row.url.includes('/frameworks/'))).toBe(false);
        expect(h.paidScripts).toHaveLength(0);
        expect(h.elements.dashboardApp.textContent).not.toContain('Last saved draft');
    });
    test('Overview counts saved answers, follows the next page and resumes the exact draft with a fresh read', async () => {
        const ref = registry.paidFrameworks[0], h = await pick([tuple(ref)], true, '#overview');
        const root = h.elements.dashboardApp, prefix = '/api/dashboard/frameworks/' + ref.profileId + '/' + ref.version + '/assessments';
        const publication = { status: 'published', profile: { id: ref.profileId, version: ref.version },
            catalogueSha256: 'a'.repeat(64), sourceCatalogueSha256: 'b'.repeat(64), questions: [{ id: 'q1' }, { id: 'q2' }] };
        const list = (id, next) => ({ schemaVersion: 1, publication, assessments: [{ assessmentId: id, status: 'in-progress', revision: 2, updatedAt: NOW }], nextAfterAssessmentId: next });
        const detail = (id, responses) => ({ schemaVersion: 1, assessment: { assessmentId: id, revision: 2, status: 'in-progress',
            moduleId: ref.moduleId, profileRef: { profileId: ref.profileId, profileVersion: ref.version,
                catalogueSha256: publication.catalogueSha256, sourceCatalogueSha256: publication.sourceCatalogueSha256 }, responses } });
        async function reply(path, body) {
            const index = h.requests.findLastIndex(row => row.url === path);
            expect(index).toBeGreaterThan(4); expect(h.requests[index].init.method).toBe('GET');
            await h.reply(index, 200, body);
        }
        await reply(prefix, list('draft-a', 'draft-a'));
        await reply(prefix + '?afterAssessmentId=draft-a', list('draft-b', null));
        await reply(prefix + '/draft-b', detail('draft-b', [{ itemId: 'q2' }]));
        expect(root.textContent).toContain('1 of 2 answered'); expect(root.textContent).not.toContain('0 of 2 answered');
        root.querySelectorAll('a').find(link => link.textContent === 'Resume assessment').click(); await flush();
        await reply(prefix, list('draft-a', 'draft-a'));
        expect(h.requests.at(-1).url).toBe(prefix + '/draft-b');
        expect(h.requests.at(-1).init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
    });
    test('read-only Overview never fetches draft responses or offers resume', async () => {
        const ref = registry.paidFrameworks[1], h = await pick([tuple(ref)], true, '#overview', 'read-only');
        const root = h.elements.dashboardApp;
        const list = h.requests.findIndex(row => row.url.includes('/frameworks/'));
        await h.reply(list, 200, { schemaVersion: 1, publication: { status: 'published', profile: { id: ref.profileId, version: ref.version },
            questions: [{ id: 'q' }] }, assessments: [{ assessmentId: 'private-draft', status: 'in-progress', revision: 1, updatedAt: NOW }],
            nextAfterAssessmentId: null });
        expect(root.textContent).toMatch(/No checks started yet|Not started yet/);
        expect(root.textContent).not.toContain('Resume');
        expect(h.requests.some(row => row.url.includes('private-draft'))).toBe(false);
    });
    test('switching organisations while a paid Overview page is pending cannot paint its saved records', async () => {
        const ref = registry.paidFrameworks[0], h = await pick([tuple(ref)], true, '#overview');
        const pending = h.requests.findIndex(row => row.url.includes('/frameworks/'));
        expect(pending).toBeGreaterThan(4);
        expect(h.requests[pending].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        h.window.dispatch('focus'); await flush();
        const check = h.requests.findLastIndex(row => row.url === '/api/dashboard/session');
        await h.reply(check, 200, state(B, GB));
        await h.reply(pending, 200, { schemaVersion: 1, publication: { status: 'published',
            profile: { id: ref.profileId, version: ref.version }, questions: [{id:'q'}] },
            assessments: [{ assessmentId: 'prior-org-draft', status: 'in-progress', revision: 2, updatedAt: NOW }], nextAfterAssessmentId: null });
        expect(h.elements.dashboardApp.textContent).not.toContain(ref.label + ' progress');
        expect(h.requests.some(row => row.url.includes('prior-org-draft'))).toBe(false);
    });
    test('refused collection script cannot read or mount a paid screen', async () => {
        const ref = registry.paidFrameworks[0], h = await pick([tuple(ref)], false);
        pickButton(h, 'Open ' + ref.label).click(); await flush();
        expect(h.requests).toHaveLength(6);
        expect(h.elements.dashboardApp.textContent).toContain('This assessment is unavailable.');
    });
    test('paid renderer completion at session expiry cannot mount or start the collection read', async () => {
        const ref = registry.paidFrameworks[0], h = await pick([tuple(ref)]);
        const append = h.document.head.append;
        let complete;
        h.document.head.append = script => { complete = () => append(script); };
        paidButton(h, ref).click(); await flush();
        // Advance the wall clock without firing the scheduled session-expiry callback.
        jest.setSystemTime(new Date(state().expiresAt));
        complete(); await flush();
        expect(h.requests).toHaveLength(h.base);
        expect(h.window.NoFriesPaidCollection).toBeUndefined();
        expect(h.elements.dashboardApp.textContent).not.toContain('Saved assessments');
    });
    test('paid collection data delivered at session expiry stays out of the document', async () => {
        const ref = registry.paidFrameworks[0], h = await pick([tuple(ref)]);
        paidButton(h, ref).click(); await flush();
        expect(h.requests[h.base].url).toContain('/assessments');
        jest.setSystemTime(new Date(state().expiresAt));
        await h.reply(h.base, 200, { schemaVersion: 1, publication: { status: 'published', profile: { id: ref.profileId, version: ref.version } },
            assessments: [{ assessmentId: 'synthetic-expired', status: 'submitted', revision: 1, updatedAt: NOW }], nextAfterAssessmentId: null });
        expect(h.elements.dashboardApp.textContent).not.toContain('synthetic-expired');
        expect(h.requests).toHaveLength(h.base + 1);
    });
    test('a different publication cannot disclose saved assessment headers', async () => {
        const [nist, iso] = registry.paidFrameworks, h = await pick([tuple(nist)]);
        paidButton(h, nist).click(); await flush();
        await h.reply(h.base, 200, { schemaVersion: 1, publication: { status: 'published', profile: { id: iso.profileId, version: iso.version } },
            assessments: [{ assessmentId: 'wrong-profile', status: 'submitted', revision: 1, updatedAt: NOW }], nextAfterAssessmentId: null });
        expect(h.elements.dashboardApp.textContent).toContain('This assessment is unavailable.');
        expect(h.elements.dashboardApp.textContent).not.toContain('wrong-profile');
    });
    test('a late read after returning to the picker cannot paint the previous collection', async () => {
        const ref = registry.paidFrameworks[1], h = await pick([tuple(ref)]);
        paidButton(h, ref).click(); await flush();
        pickButton(h, 'Back to assessment choices').click(); await flush();
        await h.reply(h.base, 200, { schemaVersion: 1, publication: { status: 'published', profile: { id: ref.profileId, version: ref.version } },
            assessments: [], nextAfterAssessmentId: null });
        expect(h.elements.dashboardApp.textContent).toContain('Choose an assessment');
        expect(h.elements.dashboardApp.textContent).not.toContain('No saved assessments yet.');
    });
    test('a revoked grant on focus clears the selected paid collection', async () => {
        const ref = registry.paidFrameworks[0], h = await pick([tuple(ref)]);
        paidButton(h, ref).click(); await flush();
        h.window.dispatch('focus'); await flush(); await refreshToModule(h, h.base + 1);
        await h.reply(h.base + 4, 200, { ...h.cyberProjection, paidFrameworks: [] });
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.elements.dashboardApp.textContent).not.toContain(ref.label);
    });
    async function refreshToModule(h, first) {
        await h.reply(first, 200, state()); await h.reply(first + 1, 200, listing());
        await h.reply(first + 2, 200, h.mounts[0].model);
        expect(h.requests[first + 3].url).toBe('/api/dashboard/modules/cyber_security');
        expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.elements.dashboardApp.inert).toBe(false);
    }
    async function refresh(h, first) {
        await refreshToModule(h, first); await h.reply(first + 3, 200, h.cyberProjection);
        expect(h.requests[first + 4].url).toBe('/api/dashboard/session');
        expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.elements.dashboardApp.inert).toBe(false);
        await h.reply(first + 4, 200, state());
    }
    test.each([
        ['generation changed', 200, state(B, GB), 'loading'],
        ['revoked', 403, { code: 'dashboard_access_denied' }, 'denied'],
        ['signed out', 401, { code: 'authentication_required' }, 'expired'],
        ['expired', 200, state(A, GA, { expiresAt: NOW }), 'expired']
    ])('the final Cyber session check clears a retained draft when access is %s', async (_name, status, final, expected) => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h); unsavedScope(h);
        for (let index = 0; index < 10; index++) h.window.dispatch('focus');
        await flush(); expect(h.requests).toHaveLength(7);
        await refreshToModule(h, 6); await h.reply(9, 200, h.cyberProjection);
        expect(h.requests[10].url).toBe('/api/dashboard/session');
        expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.elements.dashboardApp.inert).toBe(false);
        expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        await h.reply(10, status, final);
        expect(h.status).toBe(expected); expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.requests.every(item => item.init.method === 'GET')).toBe(true);
    });
    test('connects the genuine organisation picture on Overview through the selected generation', async () => {
        const h = harness({ cyber: true, picture: true, hash: '#overview' }); await ready(h);
        expect(h.mounts[0].config.mountPicture).toEqual(expect.any(Function));
        expect(h.requests[5].url).toMatch(/^\/api\/dashboard\/ncsc\/assessments/);
        expect(h.requests[5].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        expect(h.requests[5].init.credentials).toBe('same-origin');
        const empty = { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null };
        await h.reply(5, 200, empty, { text: async () => JSON.stringify(empty) });
        expect(h.elements.dashboardApp.textContent).toContain('No checks started yet');
        h.window.dispatch('pagehide');
        expect(h.elements.dashboardApp.children).toHaveLength(0);
    });
    test('a successful saved-assessment read moves the footer information time forward', async () => {
        const h = harness({ cyber: true, picture: true, hash: '#overview' }); await ready(h);
        const stamp = () => h.elements.dashboardApp.querySelector('.dashboard-provenance').querySelector('time');
        const before = stamp().dateTime;
        jest.setSystemTime(new Date('2026-09-08T23:47:00.000Z'));
        const empty = { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null };
        await h.reply(5, 200, empty, { text: async () => JSON.stringify(empty) });
        expect(before).not.toBe('2026-09-08T23:47:00.000Z');
        expect(stamp().dateTime).toBe('2026-09-08T23:47:00.000Z');
        expect(stamp().textContent).toContain('NZ time');
        h.window.dispatch('pagehide');
    });
    test.each([['truncated', '{'], ['invalid', JSON.stringify({ schemaVersion: 2, assessments: [], nextAfterAssessmentId: null })]])
    ('a 2xx saved-assessment read with a %s body leaves the footer information time unchanged', async (_, body) => {
        const h = harness({ cyber: true, picture: true, hash: '#overview' }); await ready(h);
        const stamp = () => h.elements.dashboardApp.querySelector('.dashboard-provenance').querySelector('time');
        const before = stamp().dateTime;
        jest.setSystemTime(new Date('2026-09-08T23:48:00.000Z'));
        await h.reply(5, 200, {}, { text: async () => body });
        expect(stamp().dateTime).toBe(before);
        h.window.dispatch('pagehide');
    });
    test('Overview first-use action reaches the production questionnaire as a new-assessment start', async () => {
        const h = harness({ cyber: true, picture: true, hash: '#overview' }); await ready(h);
        const empty = { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null };
        await h.reply(5, 200, empty, { text: async () => JSON.stringify(empty) });
        expect(h.ncscMounts).toHaveLength(0);
        // #1551 item 9: one big start button; the first-use card hides the Do these next copy of it.
        expect(h.elements.dashboardApp.querySelector('.overview-priorities').hidden).toBe(true);
        control(h, 'Start your cyber check').click(); await flush();
        expect(h.ncscMounts).toHaveLength(1);
        expect(h.ncscMounts[0][1]).toMatchObject({ startNew: true, initialAssessmentId: undefined,
            organisationId: h.cyberProjection.context.organisationId });
        h.window.dispatch('pagehide');
    });
    test.each([200, 403])('Overview continues its exact saved record through a fresh generation-bound read (%s), without another list or write', async status => {
        const stored = await records();
        stored.execute(createCommand('assessment-direct', 'seed-direct', 'Synthetic Overview selected scope.'));
        const h = harness({ cyber: true, picture: true, hash: '#overview' }); await ready(h);
        await ncscReply(h, 5, 200, stored.list());
        await ncscReply(h, 6, 200, stored.read('assessment-direct'));
        expect(h.ncscMounts).toHaveLength(0);
        h.elements.dashboardApp.querySelectorAll('a').find(link => link.textContent === 'Continue saved assessment').click(); await flush();
        expect(h.requests).toHaveLength(8);
        expect(h.requests[7].url).toBe('/api/dashboard/ncsc/assessments/assessment-direct');
        expect(h.requests[7].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        expect(h.ncscMounts[0][1]).toMatchObject({ initialAssessmentId: 'assessment-direct',
            organisationId: h.cyberProjection.context.organisationId });
        await ncscReply(h, 7, status, status === 200 ? stored.read('assessment-direct') : { code: 'ncsc_access_denied' });
        if (status === 200) {
            expect(h.elements.dashboardApp.textContent).toContain('Synthetic Overview selected scope.');
            expect(h.elements.dashboardApp.querySelector('.ncsc-answer')).not.toBeNull();
        } else {
            expect(h.status).toBe('denied'); expect(h.elements.dashboardApp.children).toHaveLength(0);
        }
        expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
        expect(stored.versions.size).toBe(1);
        h.window.dispatch('pagehide');
    });
    describe('IT review asset inventory', () => {
        const saved = (kind, payload, overrides = {}) => ({ recordId: 'private-id', kind, archived: false,
            payload, updatedAt: NOW, ...overrides });
        const tools = (module, records = []) => ({ schemaVersion: 1, module, records, answers: null });
        const devices = tools('it_optimisation', [
            saved('device_group', { name: 'Studio laptops', count: 0, warranty: 'Expired', serial: 'private-serial' }),
            saved('licence', { name: 'Office', used: 1, paid: 2, perSeat: 99 }),
            saved('subscription', { name: 'Old app' }, { archived: true })
        ]);
        const ai = tools('ai_governance', [saved('ai_tool', { name: '=Office, "Lab"', owner: '@team', data: 'Project notes',
            approved: false, usedFor: 'Meeting notes', account: 'private-account' }),
            saved('ai_tool', { name: 'Draft assistant', approved: true }, { recordId: 'private-draft' }),
            saved('ai_tool', { name: 'Research assistant' }, { recordId: 'private-research' })]);
        const reviews = tools('supplier_review', [saved('supplier_review', { product: 'Office', vendor: 'Studio',
            instance: 'Lab', plan: 'Team', intendedUse: 'Filing', decision: 'needs_review', layers: 'private-layers' })]);
        async function start({ optional = false, enabled = true, purpose = 'customer' } = {}) {
            const h = harness({ cyber: true, hash: '#it-optimisation' });
            Object.defineProperty(Object.getPrototypeOf(h.elements.dashboardApp), 'isConnected', {
                get() { return h.elements.dashboardApp.contains(this); }
            });
            Object.assign(h.window, { NoFriesDashboardRegistry: registry, NoFriesItReview: require('../api/shared/protectedAssets/itReview'),
                NoFriesAssetInventory: require('../api/shared/protectedAssets/assetInventory'),
                NoFriesAiUseCheck: { mount: jest.fn() }, NoFriesAiToolRegister: { mount: jest.fn() },
                NoFriesSupplierReviewRegister: { mount: jest.fn() }, Blob,
                URL: { createObjectURL: jest.fn(() => 'blob:synthetic'), revokeObjectURL: jest.fn() } });
            await ready(h, 'editable', {}, state(A, GA, { purpose }), model => {
                model.modules.find(row => row.key === 'it_optimisation').state = enabled ? 'ready' : 'disabled';
                model.modules.find(row => row.key === 'ai_governance').state = optional ? 'ready' : 'disabled';
                if (optional) model.modules.push({ key: 'supplier_review', state: 'ready' });
            });
            if (enabled && purpose === 'customer') {
                expect(h.requests[5].url).toBe('/api/dashboard/tools/it-optimisation');
                await h.reply(5, 200, tools('it_optimisation'));
                expect(h.requests).toHaveLength(6);
                control(h, 'View asset inventory').click(); await flush();
            }
            return h;
        }
        test.each([{ enabled: false }, { purpose: 'operator_dashboard' }])('no IT inventory without a ready customer page %j', async opts => {
            const h = await start(opts);
            expect(control(h, 'View asset inventory')).toBeUndefined();
            expect(h.requests.some(r => r.url.includes('/tools/'))).toBe(false);
            h.window.dispatch('pagehide');
        });
        const twins = tools('it_optimisation', ['first', 'second'].map(recordId =>
            saved('device_group', { name: 'Studio laptops' }, { recordId })));
        async function linkFirst() {
            const h = await start();
            await h.reply(6, 200, twins);
            expect(h.elements.dashboardApp.textContent).toMatch(/do not prove.*Count unknown/);
            control(h, 'Link controls').click();
            const inputs = h.elements.dashboardApp.querySelectorAll('input').filter(input => input.type === 'checkbox');
            inputs[2].checked = inputs[4].checked = true;
            control(h, 'Done').click();
            expect(h.elements.dashboardApp.textContent).toContain('Assets and their Importance · Patching');
            control(h, 'Download CSV').click(); await flush();
            return h;
        }
        test('links only the chosen row to versioned controls for review, without saving them', async () => {
            const h = await linkFirst();
            await h.reply(7, 200, twins);
            expect(h.requests[8].url).toBe('/api/dashboard/modules/cyber_security');
            expect(h.requests[8].init.method).toBe('GET');
            expect(h.requests[8].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
            await h.reply(8, 200, h.cyberProjection);
            const file = await h.window.URL.createObjectURL.mock.calls[0][0].text();
            const [header, first, second] = file.split('\r\n');
            expect(header).toContain('Control IDs for review only');
            expect(file).not.toMatch(/first|second/);
            const [frameworkId, frameworkVersion, ids] = first.slice(1, -1).split('","').slice(-3);
            expect(ids).toBe('NF-NCSC-MCSS-AI-01 | NF-NCSC-MCSS-PA-01');
            expect(h.cyberProjection.metadata.profileRef).toMatchObject({ frameworkId, frameworkVersion });
            const controls = ids.split(' | ').map(controlId => ({ frameworkId, frameworkVersion, controlId }));
            require('../api/shared/obligations/catalogue').createObligationCatalogue({ editions: [], controls, mappings: [] });
            expect(second.endsWith(',"","",""')).toBe(true);
            control(h, 'Back to IT review').click();
            control(h, 'View asset inventory').click(); await flush();
            await h.reply(9, 200, twins);
            expect(control(h, 'Change controls')).toBeUndefined();
            h.window.dispatch('pagehide');
        });
        test.each(['replaced', 'organisation', 'edition', 'revoked', 'left'])('blocks a stale control link (%s)', async reason => {
            const h = await linkFirst();
            const rows = structuredClone(twins);
            if (reason === 'replaced') rows.records[0].recordId = 'replacement';
            await h.reply(7, 200, rows);
            const projection = structuredClone(h.cyberProjection);
            if (reason === 'organisation') projection.context.organisationId = B;
            if (reason === 'edition') projection.metadata.profileRef.frameworkVersion = 'other';
            if (reason === 'left') control(h, 'Back to IT review').click();
            await h.reply(8, reason === 'revoked' ? 403 : 200, projection);
            expect(h.window.URL.createObjectURL).not.toHaveBeenCalled();
            expect(control(h, 'Change controls')).toBeUndefined();
            if (reason === 'replaced') expect(h.elements.dashboardApp.textContent).toContain('links were cleared');
            h.window.dispatch('pagehide');
        });
        test('only ready sources, active rows and allowed fields reach the screen and freshly checked CSV', async () => {
            const h = await start({ optional: true });
            for (const offset of [6, 9]) {
                for (const [i, data] of [devices, ai, reviews].entries()) {
                    const request = h.requests[offset + i];
                    expect(request.url).toBe('/api/dashboard/tools/' + data.module.replaceAll('_', '-'));
                    expect(request.init.method).toBe('GET');
                    expect(request.init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
                    await h.reply(offset + i, 200, data);
                }
                expect(h.elements.dashboardApp.textContent).toMatch(/0 devices.*Warranty expired.*Not approved.*Draft assistant.*Approved.*Research assistant.*Approval unknown.*Needs review/);
                expect(h.elements.dashboardApp.textContent).not.toMatch(/private-|Old app/);
                if (offset === 6) { control(h, 'Download CSV').click(); await flush(); }
            }
            const url = h.window.URL;
            expect(url.createObjectURL).toHaveBeenCalledTimes(1);
            const file = await url.createObjectURL.mock.calls[0][0].text();
            expect(file.split('\r\n')).toHaveLength(7);
            expect(file).toContain('"Meeting notes","Not approved"');
            expect(file).toContain('"Draft assistant","AI tool","AI tool register","Not recorded","Approved"');
            expect(file).toContain('"Research assistant","AI tool","AI tool register","Not recorded","Approval unknown"');
            expect(file).toContain('"Current organisation","Studio laptops","Device group","IT review"');
            expect(file).toContain('"\'=Office, ""Lab"""');
            expect(file).toContain('"\'@team","Project notes","' + NOW + '"');
            expect(file).toContain('Studio · Team · Lab · Filing');
            expect(file).not.toMatch(/private-|Old app|99/);
            jest.advanceTimersByTime(1000);
            expect(url.revokeObjectURL).toHaveBeenCalledWith('blob:synthetic');
            h.window.dispatch('pagehide');
        });
        test('a lost supplier grant clears the entire preview before export', async () => {
            const h = await start({ optional: true });
            for (const [i, data] of [devices, ai, reviews, devices, ai].entries()) {
                if (i === 3) { control(h, 'Download CSV').click(); await flush(); }
                await h.reply(6 + i, 200, data);
            }
            await h.reply(11, 403, { code: 'dashboard_access_denied' });
            expect(h.window.URL.createObjectURL).not.toHaveBeenCalled();
            expect(h.elements.dashboardApp.children).toHaveLength(0);
            expect(h.status).toBe('denied');
            h.window.dispatch('pagehide');
        });
        test('IT-only read leaves unsaved entries alone and stops late replies after Back', async () => {
            const h = await start();
            await h.reply(6, 200, tools('it_optimisation'));
            expect(h.elements.dashboardApp.textContent).toContain('No saved assets');
            expect(control(h, 'Download CSV')).toBeUndefined();
            control(h, 'Back to IT review').click(); await flush();
            control(h, 'Add licence').click(); await flush();
            const field = h.elements.dashboardApp.querySelectorAll('input').find(el => el.name === 'name');
            field.value = 'Unsaved';
            inputEvent(field);
            control(h, 'View asset inventory').click(); await flush();
            control(h, 'Back to IT review').click(); await flush();
            await h.reply(7, 200, devices);
            expect(h.elements.dashboardApp.textContent).not.toContain('Studio laptops');
            expect(h.elements.dashboardApp.contains(field)).toBe(true);
            expect(field.value).toBe('Unsaved');
            expect(h.requests).toHaveLength(8);
            h.window.dispatch('pagehide');
        });
        test.each([ai, tools('it_optimisation', [saved('ai_tool', {})]),
            tools('it_optimisation', [saved('licence', {}, { updatedAt: null })])])('rejects unexpected sources or timestamps', async data => {
            const h = await start();
            await h.reply(6, 200, data);
            expect(control(h, 'Download CSV')).toBeUndefined();
            control(h, 'Retry').click(); await flush();
            await h.reply(7, 200, devices);
            expect(control(h, 'Download CSV')).toBeDefined();
            h.window.dispatch('pagehide');
        });
        test.each(['changed', 'revoked', 'left'])('no stale export when the selection or data changed (%s)', async reason => {
            const h = await start();
            await h.reply(6, 200, devices);
            control(h, 'Download CSV').click(); await flush();
            if (reason === 'left') h.window.dispatch('pagehide');
            if (reason === 'revoked') await h.reply(7, 403, { code: 'dashboard_access_denied' });
            else await h.reply(7, 200, reason === 'changed'
                ? tools('it_optimisation', [saved('subscription', { name: 'New storage' })]) : devices);
            expect(h.window.URL.createObjectURL).not.toHaveBeenCalled();
            expect(h.elements.dashboardApp.textContent).not.toContain('Studio laptops');
            if (reason === 'changed') expect(h.elements.dashboardApp.textContent).toMatch(/entries changed.*New storage/);
            h.window.dispatch('pagehide');
        });
    });
    test.each(['customer', 'operator_dashboard'])('Board Reports reads eligible saved checks in the selected %s session', async purpose => {
        const h = harness({ cyber: true, hash: '#board-reports' });
        const nz = registry.readinessChecks.find(tool => tool.key === 'nz_privacy');
        Object.assign(h.window, {
            NoFriesBoardReports: require('../api/shared/protectedAssets/boardReports'),
            NoFriesCheckHeadlines: require('../api/shared/protectedAssets/checkHeadlines'),
            NoFriesDashboardRegistry: registry,
            NoFriesNzPrivacyContent: require('../api/shared/tools/nzPrivacyContent'),
            [nz.component]: { mount: jest.fn() },
            NoFriesItReview: { mount: jest.fn() },
            NoFriesItReviewContent: require('../api/shared/tools/itReviewContent'),
            NoFriesAiUseCheck: { mount: jest.fn() }, NoFriesAiToolRegister: { mount: jest.fn() }
        });
        await ready(h, 'editable', {}, state(A, GA, { purpose }), model => {
            for (const item of model.modules) if (['board_reports', 'it_optimisation'].includes(item.key)) item.state = 'ready';
            model.modules.push({ key: nz.key, state: 'ready' });
        });
        const toolReads = h.requests.filter(req => req.url.startsWith('/api/dashboard/tools/'));
        expect(toolReads.map(req => req.url)).toEqual(purpose === 'customer'
            ? ['/api/dashboard/tools/nz-privacy', '/api/dashboard/tools/it-optimisation'] : []);
        for (const req of toolReads) {
            expect(req.init.method).toBe('GET');
            expect(req.init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        }
        const listIndex = h.requests.findIndex(req => req.url.startsWith('/api/dashboard/ncsc/assessments'));
        await ncscReply(h, listIndex, 200, { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null });
        if (purpose === 'customer') {
            await h.reply(h.requests.indexOf(toolReads[0]), 200, { schemaVersion: 1, module: nz.key, records: [],
                answers: { updatedAt: NOW, payload: { answers: { ipp1: 'yes' } } } });
            const device = { kind: 'device_group', recordId: 'sample', updatedAt: NOW, payload: { warranty: 'Expired' } };
            await h.reply(h.requests.indexOf(toolReads[1]), 200, { schemaVersion: 1, module: 'it_optimisation', answers: null,
                records: [{ ...device, archived: false }, { ...device, recordId: 'past', archived: true }] });
            expect(h.elements.dashboardApp.textContent).toContain('NZ Privacy check: 1 of 17 practices in place · 9 Sept 2026');
            expect(h.elements.dashboardApp.textContent).toContain('IT review: 1 thing to review · 9 Sept 2026');
        } else expect(h.elements.dashboardApp.textContent).toContain('Submit a cyber check');
        h.window.dispatch('pagehide');
    });
    test('#1582: with live assessment, Board Reports dates the current record and reads the daily trend for movement', async () => {
        const h = harness({ cyber: true, hash: '#board-reports' });
        Object.assign(h.window, { NoFriesBoardReports: require('../api/shared/protectedAssets/boardReports'),
            NoFriesCheckHeadlines: require('../api/shared/protectedAssets/checkHeadlines'), NoFriesDashboardRegistry: registry });
        const stored = await records();
        stored.execute(createCommand('assessment-live', 'create-live', 'Synthetic live scope.'));
        stored.execute(saveCommand('assessment-live', 0, 'save-live', allResponses('yes')));
        stored.execute(submitCommand('assessment-live', 1, 'submit-live'));
        await ready(h, 'editable', {}, state(A, GA, { purpose: 'customer', liveAssessmentAvailable: true }), model => {
            for (const item of model.modules) if (item.key === 'board_reports') item.state = 'ready';
        });
        const at = path => h.requests.findLastIndex(req => req.url === '/api/dashboard/ncsc/assessments' + path);
        await ncscReply(h, at('?limit=100'), 200, stored.list());
        const current = stored.read('assessment-live').assessment;
        await ncscReply(h, at('?view=current'), 200, { schemaVersion: 1, current, draft: null,
            answeredAt: Object.fromEntries(current.responses.map(row => [row.itemId, current.updatedAt])) });
        const trend = at('?view=trend');
        expect(h.requests[trend].init.method).toBe('GET');
        expect(h.requests[trend].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        await ncscReply(h, trend, 200, { schemaVersion: 1, points: [{ assessmentId: 'assessment-live', at: '2026-08-01T00:00:00.000Z', lower: 50, upper: 60 }] });
        const paper = h.elements.dashboardApp.querySelector('article');
        expect(paper.textContent).toContain('Answers as at');
        expect(paper.textContent).toMatch(/Up \d+ points since your answers on 1 Aug \(50% in place then\)/);
        expect(h.requests.every(req => req.init.method === 'GET')).toBe(true);
        h.window.dispatch('pagehide');
    });
    test('a Board Reports load failure offers Retry, which reloads only that panel (#1594)', async () => {
        const h = harness({ cyber: true, hash: '#board-reports' });
        Object.assign(h.window, { NoFriesBoardReports: require('../api/shared/protectedAssets/boardReports'),
            NoFriesCheckHeadlines: require('../api/shared/protectedAssets/checkHeadlines'), NoFriesDashboardRegistry: registry });
        await ready(h, 'editable', {}, state(A, GA, { purpose: 'customer' }), model => {
            for (const item of model.modules) if (item.key === 'board_reports') item.state = 'ready';
        });
        const first = h.requests.findIndex(req => req.url.startsWith('/api/dashboard/ncsc/assessments'));
        await ncscReply(h, first, 503, { code: 'synthetic_outage' });
        const app = h.elements.dashboardApp;
        expect(app.textContent).toContain('Board Reports could not load.');
        expect(app.textContent).not.toContain('Refresh the page');
        const retry = app.querySelectorAll('button').find(button => button.textContent === 'Retry');
        expect(retry).toBeTruthy();
        const count = h.requests.length;
        retry.click(); await flush();
        expect(h.requests.slice(count).map(req => req.url).some(url => url.startsWith('/api/dashboard/ncsc/assessments'))).toBe(true);
        expect(h.requests.slice(count).some(req => req.url === '/api/dashboard/session')).toBe(false);
        expect(app.textContent).toContain('Loading your board report');
        h.window.dispatch('pagehide');
    });
    test('Board Reports retains its existing module view without loading assessment records', async () => {
        const h = harness({ cyber: true, picture: true, hash: '#board-reports' }); await ready(h);
        expect(h.requests).toHaveLength(5);
        expect(h.elements.dashboardApp.querySelector('.organisation-picture')).toBeNull();
        expect(h.elements.dashboardApp.textContent).not.toContain('Draft assessment snapshot');
        h.window.dispatch('pagehide');
    });
    test.each([
        ['text/html; charset=utf-8', 'unavailable'],
        ['application/json', 'denied']
    ])('a company Overview record read returning a 403 %s clears the shell and offers the appropriate retry', async (type, expected) => {
        const h = harness({ cyber: true, picture: true, hash: '#overview' });
        h.window.location.reload = jest.fn();
        const owner = state(A, GA, { purpose: 'customer', accountType: 'company' });
        await ready(h, 'editable', {}, owner);
        await h.reply(5, 403, { code: 'ncsc_access_denied' }, { headers: { get: () => type } });
        expect(h.status).toBe(expected);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.elements.dashboardChoices.children).toHaveLength(0);
        const count = h.requests.length;
        if (expected === 'unavailable') {
            h.window.dispatch('focus'); await flush();
            expect(h.status).toBe('unavailable');
            expect(h.window.location.reload).not.toHaveBeenCalled();
        }
        h.click('dashboardRetry'); await flush();
        if (expected === 'unavailable') {
            expect(h.window.location.reload).toHaveBeenCalledTimes(1);
            expect(h.requests).toHaveLength(count);
        } else {
            expect(h.window.location.reload).not.toHaveBeenCalled();
            expect(h.requests[count].url).toBe('/api/dashboard/session');
        }
    });
    test('denied overview record access clears the full selected organisation view', async () => {
        const h = harness({ cyber: true, picture: true, hash: '#overview' }); await ready(h);
        await h.reply(5, 403, { code: 'ncsc_access_denied' });
        expect(h.status).toBe('denied'); expect(h.elements.dashboardApp.children).toHaveLength(0);
    });
    describe('Saved NCSC details Plan this', () => {
        async function planReady(h, stored, extra = {}) {
            await flush(); await h.reply(0, 200, state()); await h.reply(1, 200, listing());
            const model = JSON.parse(JSON.stringify(projection()));
            ['cyber_security', 'improvement_plan'].forEach(key => { model.modules.find(item => item.key === key).state = 'ready'; });
            await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
            h.cyberProjection = { schemaVersion: 1, context: model.context, generatedAt: model.generatedAt, module: model.modules.find(item => item.key === 'cyber_security'), summary: { state: 'empty', attention: [], metrics: [] }, services: [], admissionGranted: false, providerAccessGranted: false, metadata: createNcscQuestionnaireMetadata(), presentationMode: 'editable', ...extra };
            await h.reply(3, 200, h.cyberProjection); await h.reply(4, 200, state());
            await ncscReply(h, 5, 200, stored.list());
            h.elements.dashboardApp.querySelector('.ncsc-assessment-list').querySelector('button').click(); await flush();
            await ncscReply(h, 6, 200, stored.read('assessment-plan'));
            control(h, 'Explore saved NCSC details').click(); await flush();
            const index = h.requests.findIndex(item => item.url.includes('/improvement/plans'));
            const assessments = h.requests.findLastIndex(item => item.url.includes('/ncsc/assessments?'));
            await h.reply(index, 200, { schemaVersion: 1, scope: { tenantId: fixture().scope.tenantId, organisationId: model.context.organisationId },
                asOf: NOW, plans: [], nextAfterPlanId: null });
            await ncscReply(h, assessments, 200, stored.list()); await ncscReply(h, 9, 200, stored.read('assessment-plan'));
            const record = stored.read('assessment-plan').assessment;
            const itemId = h.elements.dashboardApp.querySelector('.picture-top-gap').dataset.gapItem;
            const planId = 'overview-plan-' + record.revisionSha256;
            const view = { schemaVersion: 1, scope: { planId }, planRevision: 2,
                source: { assessmentId: record.assessmentId, evaluationOutputSha256: record.submission.evaluation.outputSha256 },
                actions: [{ actionId: 'action:other', itemId: 'other-item' }, { actionId: 'action:gap', itemId }] };
            return { record, itemId, planId, view, model };
        }
        async function submitted() {
            const stored = await records();
            stored.execute(createCommand('assessment-plan', 'create-plan', 'Synthetic plan scope.'));
            stored.execute(saveCommand('assessment-plan', 0, 'save-plan', allResponses().map((row, index) => ({ ...row, optionId: index < 2 ? 'no' : 'yes' }))));
            stored.execute(submitCommand('assessment-plan', 1, 'submit-plan'));
            return stored;
        }
        test.each([['editable', 503], ['read-only', 200], ['editable', 200]])('Overview plan creation requires a submission, edit access and a confirmed empty index (%s, %s)', async (mode, status) => {
            const h = harness({ cyber: true, picture: true, improvement: true, hash: '#overview' }), stored = await submitted();
            await ready(h, mode, {}, state(), model => { model.modules.find(item => item.key === 'improvement_plan').state = 'ready'; });
            const request = path => h.requests.findIndex(row => row.url.includes(path));
            await ncscReply(h, request('/ncsc/assessments?'), 200, stored.list());
            await ncscReply(h, request('/ncsc/assessments/assessment-plan'), 200, stored.read('assessment-plan'));
            const create = () => control(h, 'Make your improvement plan');
            expect(create()).toBeUndefined();
            await h.reply(request('/improvement/plans?'), status, { plans: [], nextAfterPlanId: null });
            if (mode === 'editable' && status === 200) {
                create().click(); create().click(); await flush();
                await h.reply(request('/improvement/view?'), 404, { code: 'not_found' });
                const writes = h.requests.filter(row => row.init.method === 'POST');
                expect(writes).toHaveLength(1);
                expect(JSON.parse(writes[0].init.body).operationId).toBe('overview-plan-generate-' + stored.read('assessment-plan').assessment.revisionSha256);
            } else expect(create()).toBeUndefined();
            h.window.dispatch('pagehide');
        });
        const target = planId => ({ planId, actionId: 'action:gap', planRevision: 2 });
        test('is absent when improvement actions are off', async () => {
            const stored = await submitted();
            const h = harness({ cyber: true, picture: true, hash: '#cyber-security' }); await ready(h);
            await ncscReply(h, 5, 200, stored.list());
            h.elements.dashboardApp.querySelector('.ncsc-assessment-list').querySelector('button').click(); await flush();
            await ncscReply(h, 6, 200, stored.read('assessment-plan'));
            control(h, 'Explore saved NCSC details').click(); await flush();
            await ncscReply(h, 7, 200, stored.list()); await ncscReply(h, 8, 200, stored.read('assessment-plan'));
            expect(h.elements.dashboardApp.querySelector('.picture-top-gap')).not.toBeNull();
            expect(control(h, 'Plan this')).toBeUndefined();
            h.window.dispatch('pagehide');
        });
        async function emptyPlanTab() {
            const h = harness({ cyber: true, improvement: true, hash: '#improvement-plan' });
            await flush(); await h.reply(0, 200, state()); await h.reply(1, 200, listing());
            const model = JSON.parse(JSON.stringify(projection()));
            ['cyber_security', 'improvement_plan'].forEach(key => { model.modules.find(item => item.key === key).state = 'ready'; });
            await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
            await h.reply(3, 200, { schemaVersion: 1, context: model.context, generatedAt: model.generatedAt, module: model.modules.find(item => item.key === 'cyber_security'),
                summary: { state: 'empty', attention: [], metrics: [] }, services: [], admissionGranted: false, providerAccessGranted: false,
                metadata: createNcscQuestionnaireMetadata(), presentationMode: 'editable' });
            await h.reply(4, 200, state());
            const atUrl = pattern => h.requests.findIndex(item => pattern.test(item.url));
            await h.reply(atUrl(/^\/api\/dashboard\/improvement\/plans\?limit=/), 200, { schemaVersion: 1,
                scope: { tenantId: fixture().scope.tenantId, organisationId: model.context.organisationId }, asOf: NOW, plans: [], nextAfterPlanId: null });
            return { h, atUrl };
        }
        test('an empty Improvement Plan tab offers the latest submitted assessment from the validated list', async () => {
            const stored = await submitted();
            const { h, atUrl } = await emptyPlanTab();
            const list = atUrl(/^\/api\/dashboard\/ncsc\/assessments\?limit=100$/);
            expect(list).toBeGreaterThan(0);
            expect(h.requests[list].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
            await ncscReply(h, list, 200, stored.list()); await flush();
            expect(h.improvementMounts).toHaveLength(1);
            expect(h.elements.dashboardApp.textContent).toContain('No improvement plan yet');
            expect(h.elements.dashboardApp.textContent).toContain('From your check submitted');
            expect(control(h, 'Create improvement plan from latest assessment')).toBeDefined();
            h.window.dispatch('pagehide');
        });
        test('the empty Improvement Plan tab reads every assessment page before choosing the latest submitted one', async () => {
            const stored = await records();
            const drafts = [1, 2, 3, 4, 5, 6].map(n => {
                stored.execute(createCommand('assessment-a' + n, 'create-a' + n, 'Draft scope ' + n + '.'));
                return projectNcscSummary(stored.versions.get('assessment-a' + n));
            });
            stored.execute(createCommand('assessment-b', 'create-b', 'Submitted scope.'));
            stored.execute(saveCommand('assessment-b', 0, 'save-b', allResponses('yes')));
            stored.execute(submitCommand('assessment-b', 1, 'submit-b'));
            const submittedRow = projectNcscSummary(stored.versions.get('assessment-b'));
            const { h, atUrl } = await emptyPlanTab();
            let after = null;
            for (const draft of drafts) {
                const index = atUrl(new RegExp('^/api/dashboard/ncsc/assessments\\?limit=100' + (after ? '&afterAssessmentId=' + after : '') + '$'));
                expect(index).toBeGreaterThan(0);
                await ncscReply(h, index, 200, { schemaVersion: 1, assessments: [draft], nextAfterAssessmentId: draft.assessmentId });
                after = draft.assessmentId;
            }
            const last = atUrl(new RegExp('^/api/dashboard/ncsc/assessments\\?limit=100&afterAssessmentId=' + after + '$'));
            expect(last).toBeGreaterThan(0);
            await ncscReply(h, last, 200, { schemaVersion: 1, assessments: [submittedRow], nextAfterAssessmentId: null }); await flush();
            expect(h.elements.dashboardApp.textContent).toContain('From your check submitted');
            expect(h.elements.dashboardApp.textContent).not.toContain('Submit an assessment first');
            expect(control(h, 'Create improvement plan from latest assessment')).toBeDefined();
            h.window.dispatch('pagehide');
        });
        test('the empty Improvement Plan tab says it could not check when the assessment cursor does not advance', async () => {
            const stored = await records();
            stored.execute(createCommand('assessment-a', 'create-a', 'Draft scope only.'));
            const draft = projectNcscSummary(stored.versions.get('assessment-a'));
            const { h, atUrl } = await emptyPlanTab();
            await ncscReply(h, atUrl(/^\/api\/dashboard\/ncsc\/assessments\?limit=100$/), 200,
                { schemaVersion: 1, assessments: [draft], nextAfterAssessmentId: draft.assessmentId });
            const again = atUrl(new RegExp('^/api/dashboard/ncsc/assessments\\?limit=100&afterAssessmentId=' + draft.assessmentId + '$'));
            expect(again).toBeGreaterThan(0);
            await ncscReply(h, again, 200, { schemaVersion: 1, assessments: [], nextAfterAssessmentId: draft.assessmentId }); await flush();
            expect(h.elements.dashboardApp.textContent).toContain('We could not check your submitted assessments just now.');
            expect(h.elements.dashboardApp.textContent).not.toContain('Submit an assessment first');
            expect(control(h, 'Create improvement plan from latest assessment')).toBeUndefined();
            h.window.dispatch('pagehide');
        });
        test('creates the plan for the submitted revision, then opens the editor at that gap', async () => {
            const stored = await submitted();
            const h = harness({ cyber: true, picture: true, improvement: true, hash: '#cyber-security' });
            const { record, planId, view } = await planReady(h, stored);
            control(h, 'Plan this').click(); await flush();
            expect(h.elements.dashboardApp.textContent).toContain('Opening plan…');
            expect(h.requests[10].url).toBe('/api/dashboard/improvement/view?planId=' + planId);
            expect(h.requests[10].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
            await h.reply(10, 404, { code: 'improvement_not_found' });
            expect(h.requests[11].url).toBe('/api/dashboard/improvement/execute');
            expect(h.requests[11].init.method).toBe('POST');
            expect(JSON.parse(h.requests[11].init.body)).toEqual({ planId, type: 'generate', operationId: 'overview-plan-generate-' + record.revisionSha256,
                expectedRevision: null, actionId: null, payload: { assessmentId: record.assessmentId,
                    assessmentRevision: record.revision, assessmentRevisionSha256: record.revisionSha256 } });
            await h.reply(11, 200, { schemaVersion: 1, plan: { planId } });
            expect(h.requests[12].url).toBe('/api/dashboard/improvement/view?planId=' + planId);
            await h.reply(12, 200, view);
            expect(h.improvementMounts).toHaveLength(1);
            expect(h.improvementMounts[0].input.initialTarget).toEqual(target(planId));
            expect(h.improvementMounts[0].input.openOwnerForm).toBe(true);
            // Plain topic titles come from the same validated Cyber metadata.
            const titles = h.improvementMounts[0].input.controlTitles;
            h.cyberProjection.metadata.controls.forEach(item => expect(titles[item.id]).toBe(item.title));
            expect(Object.keys(titles)).toHaveLength(h.cyberProjection.metadata.controls.length);
            // Each topic's concrete follow-up uses the results page wording (F1-R10).
            const followUps = h.improvementMounts[0].input.itemFollowUps;
            h.cyberProjection.metadata.questions.forEach(question => expect(followUps[question.id]).toBe(question.smallBusiness
                ? question.smallBusiness.checks.join(' ') : question.guidance.startingActions[0]));
            // Without further profiles (flag off) there is no per-plan wording.
            expect(h.improvementMounts[0].input).not.toHaveProperty('planWording');
            expect(h.window.location.hash).toBe('#improvement-plan');
            expect(h.requests[13].url).toMatch(/^\/api\/dashboard\/improvement\/plans/);
            h.window.dispatch('pagehide');
        });
        test('scoring v2 (#399): with v2 metadata, plans get agreed wording and each plan\'s own profile wording', async () => {
            const v2 = require('../api/shared/ncscQuestionnaireMetadata').createNcscQuestionnaireMetadataV2();
            const stored = await submitted();
            const h = harness({ cyber: true, picture: true, improvement: true, hash: '#cyber-security' });
            const { record, planId, view } = await planReady(h, stored, { profileMetadata: [v2] });
            control(h, 'Plan this').click(); await flush();
            await h.reply(10, 404, { code: 'improvement_not_found' });
            await h.reply(11, 200, { schemaVersion: 1, plan: { planId } });
            await h.reply(12, 200, view);
            const input = h.improvementMounts[0].input, v1 = h.cyberProjection.metadata;
            const title = (metadata, id) => metadata.controls.find(item => item.id === id).title;
            // Until a plan's profile is known, only wording both profiles agree on is offered.
            expect(input.controlTitles['NF-NCSC-MCSS-RM-01']).toBe('Risk Management');
            expect(input.controlTitles['NF-NCSC-CC-SU-01']).toBe(title(v2, 'NF-NCSC-CC-SU-01'));
            expect(input.controlTitles['NF-NCSC-CC-AC-01']).toBe(title(v1, 'NF-NCSC-CC-AC-01'));
            ['NF-NCSC-CC-PM-01', 'NF-NCSC-CC-SV-01', 'NF-NCSC-CC-NS-01'].forEach(id => expect(input.controlTitles).not.toHaveProperty(id));
            expect(input.itemFollowUps['NF-NCSC-CC-EM-01-Q1']).toBe(v2.questions.find(item => item.id === 'NF-NCSC-CC-EM-01-Q1').guidance.startingActions[0]);
            expect(input.itemFollowUps).not.toHaveProperty('NF-NCSC-CC-SV-01-Q1');
            // The plan's own wording comes from its source assessment's stored profile, here the
            // accepted one. One read; a second call while it runs shares it.
            const reads = () => h.requests.filter(item => item.url === '/api/dashboard/ncsc/assessments/' + record.assessmentId);
            const before = reads().length;
            const pending = input.planWording(record.assessmentId), again = input.planWording(record.assessmentId); await flush();
            expect(again).toBe(pending);
            expect(reads()).toHaveLength(before + 1);
            await ncscReply(h, h.requests.indexOf(reads().at(-1)), 200, stored.read('assessment-plan'));
            const wording = await pending;
            v1.controls.forEach(item => expect(wording.controlTitles[item.id]).toBe(item.title));
            expect(Object.keys(wording.controlTitles)).toHaveLength(v1.controls.length);
            expect(wording.controlTitles).not.toHaveProperty('NF-NCSC-CC-SU-01');
            // #1551: with it, the Results gap order for that submission, tied to its evaluation output.
            const read = stored.read('assessment-plan').assessment, questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
            expect(wording.gapRanking).toEqual({ outputSha256: read.submission.evaluation.outputSha256,
                itemIds: questionnaire.topGaps(questionnaire.resultModel(read, v1, read.submission.evaluation.provenance.organisationId), v1, v1.questions.length).map(gap => gap.itemId) });
            expect(wording.gapRanking.itemIds.length).toBeGreaterThan(0);
            // Known after one read.
            const count = h.requests.length;
            expect(await input.planWording(record.assessmentId)).toBe(wording);
            expect(h.requests).toHaveLength(count);
            h.window.dispatch('pagehide');
        });
        test('Plan this and the older create button create the same revision-derived plan ID', async () => {
            const stored = await submitted();
            const first = harness({ cyber: true, picture: true, improvement: true, hash: '#cyber-security' });
            const { record, planId } = await planReady(first, stored);
            control(first, 'Plan this').click(); await flush();
            await first.reply(10, 404, { code: 'improvement_not_found' });
            const fromGap = JSON.parse(first.requests[11].init.body);
            first.window.dispatch('pagehide');
            const second = harness({ cyber: true, picture: true, improvement: true, hash: '#cyber-security' });
            const { model } = await planReady(second, stored);
            control(second, 'Plan improvements for this assessment').click(); await flush();
            expect(second.requests[10].url).toMatch(/^\/api\/dashboard\/improvement\/plans/);
            await second.reply(10, 200, { schemaVersion: 1, scope: { tenantId: fixture().scope.tenantId,
                organisationId: model.context.organisationId }, asOf: NOW, plans: [], nextAfterPlanId: null });
            control(second, 'Create improvement plan for this assessment').click(); await flush();
            expect(second.requests[11].url).toBe('/api/dashboard/improvement/execute');
            const fromButton = JSON.parse(second.requests[11].init.body);
            expect(fromButton.planId).toBe(planId); expect(fromGap.planId).toBe(planId);
            expect(fromButton.operationId).toBe(fromGap.operationId);
            expect(planId).toBe('overview-plan-' + record.revisionSha256);
            second.window.dispatch('pagehide');
        });
        test.each([404, 200])('a selection change while Plan this is pending (%s) creates and opens nothing', async status => {
            const stored = await submitted();
            stored.execute(createCommand('assessment-zeta', 'create-zeta', 'Synthetic second scope.'));
            stored.execute(saveCommand('assessment-zeta', 0, 'save-zeta', allResponses().map((row, index) => ({ ...row, optionId: index < 3 ? 'partial' : 'yes' }))));
            stored.execute(submitCommand('assessment-zeta', 1, 'submit-zeta'));
            const h = harness({ cyber: true, picture: true, improvement: true, hash: '#cyber-security' });
            const { view } = await planReady(h, stored);
            control(h, 'Plan this').click(); await flush();
            const picker = h.elements.dashboardApp.querySelector('.picture-toolbar').querySelector('select');
            picker.value = 'assessment-zeta'; for (const callback of picker.events.change) callback(); await flush();
            expect(h.requests[11].url).toBe('/api/dashboard/ncsc/assessments/assessment-zeta');
            await h.reply(10, status, status === 200 ? view : { code: 'improvement_not_found' });
            await ncscReply(h, 11, 200, stored.read('assessment-zeta'));
            expect(h.requests.filter(item => item.init.method === 'POST')).toHaveLength(0);
            expect(h.requests).toHaveLength(12);
            expect(h.improvementMounts).toHaveLength(0);
            expect(h.window.location.hash).toBe('#cyber-security');
            expect(h.elements.dashboardApp.textContent).not.toContain('Couldn\'t open the plan');
            h.window.dispatch('pagehide');
        });
        test('opens an existing plan at that gap without creating another', async () => {
            const stored = await submitted();
            const h = harness({ cyber: true, picture: true, improvement: true, hash: '#cyber-security' });
            const { planId, view } = await planReady(h, stored);
            control(h, 'Plan this').click(); await flush();
            await h.reply(10, 200, view);
            expect(h.requests.filter(item => item.init.method === 'POST')).toHaveLength(0);
            expect(h.improvementMounts).toHaveLength(1);
            expect(h.improvementMounts[0].input.initialTarget).toEqual(target(planId));
            h.window.dispatch('pagehide');
        });
        test.each([[503, null], [404, 403], [200, 'mismatch']])('a failed open (%s, %s) keeps Overview and offers a retry', async (first, second) => {
            const stored = await submitted();
            const h = harness({ cyber: true, picture: true, improvement: true, hash: '#cyber-security' });
            const { view } = await planReady(h, stored);
            control(h, 'Plan this').click(); await flush();
            await h.reply(10, first, second === 'mismatch' ? { ...view, source: { ...view.source, assessmentId: 'other' } } : { code: 'improvement_unavailable' });
            if (first === 404) { expect(h.requests[11].init.method).toBe('POST'); await h.reply(11, second, { code: 'improvement_access_denied' }); }
            expect(h.improvementMounts).toHaveLength(0);
            expect(h.status).toBe('ready');
            expect(h.window.location.hash).toBe('#cyber-security');
            expect(h.elements.dashboardApp.textContent).toContain('Couldn\'t open the plan. Try again.');
            expect(h.elements.dashboardApp.querySelector('.picture-priority')).not.toBeNull();
            expect(control(h, 'Plan this').disabled).toBe(false);
            h.window.dispatch('pagehide');
        });
    });
    const control = (h, label) => h.elements.dashboardApp.querySelectorAll('button').find(button => button.textContent === label);
    function inputEvent(input, event = 'input') { for (const callback of input.events[event] || []) callback(); }
    function unsavedScope(h) {
        control(h, 'Change scope').click();
        const input = h.elements.dashboardApp.querySelector('textarea'); input.value = 'Synthetic unsaved scope';
        inputEvent(input); input.focus(); return input;
    }
    async function ncscReply(h, index, status, value) {
        await h.reply(index, status, value, { headers: { get: key => key.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null }, text: async () => JSON.stringify(value) });
    }
    // Keep synthetic durable state separate from the browser draft. Genuine
    // domain transitions and DTO projection supply acknowledgements; this does
    // not establish PostgreSQL durability or exercise a deployed customer.
    async function records() {
        const source = ncscFixture({ now: NOW, organisationId: 'synthetic-workshop' });
        const context = await createContext(source.scope, createClock(NOW));
        const versions = new Map();
        return { versions,
            execute(input) {
                const command = normaliseNcscCommand(input);
                const version = makeVersion(stableIntent(context, command), command.idempotencyKey,
                    versions.get(command.assessmentId) || null, source.state.tenantAggregate, NOW);
                versions.set(command.assessmentId, version);
                return { schemaVersion: 1, action: command.action, assessment: projectNcscDetail(version) };
            },
            command(request) {
                const body = JSON.parse(request.init.body);
                const parts = request.url.split('/');
                return parts.at(-1) === 'assessments' ? { ...body, action: 'create' }
                    : { ...body, assessmentId: decodeURIComponent(parts.at(-2)), action: parts.at(-1) };
            },
            list() { return { schemaVersion: 1, assessments: [...versions.values()].map(projectNcscSummary), nextAfterAssessmentId: null }; },
            read(id) { return { schemaVersion: 1, assessment: projectNcscDetail(versions.get(id)) }; }
        };
    }
    test('the coming-next plan follows a later assessment page before saying there is no baseline', async () => {
        const h = harness({ cyber: true, hash: '#improvement-plan' });
        const stored = await records();
        stored.execute(createCommand('assessment-a', 'create-a', 'Draft scope only.'));
        stored.execute(createCommand('assessment-b', 'create-b', 'Submitted scope.'));
        stored.execute(saveCommand('assessment-b', 0, 'save-b', allResponses('yes')));
        stored.execute(submitCommand('assessment-b', 1, 'submit-b'));
        const draft = projectNcscSummary(stored.versions.get('assessment-a'));
        const submitted = projectNcscSummary(stored.versions.get('assessment-b'));
        await ready(h);
        expect(h.requests[5].url).toBe('/api/dashboard/ncsc/assessments?limit=50');
        await ncscReply(h, 5, 200, { schemaVersion: 1, assessments: [draft], nextAfterAssessmentId: draft.assessmentId });
        expect(h.requests[6].url).toBe('/api/dashboard/ncsc/assessments?limit=50&afterAssessmentId=' + draft.assessmentId);
        await ncscReply(h, 6, 200, { schemaVersion: 1, assessments: [submitted], nextAfterAssessmentId: null });
        expect(h.elements.dashboardApp.textContent).toContain('Review the gaps in your submitted assessment');
        expect(h.elements.dashboardApp.textContent).not.toContain('There is no submitted assessment yet');
        const review = h.elements.dashboardApp.querySelectorAll('button').find(button => button.textContent === 'Review gaps in your results');
        expect(review).toBeDefined();
        review.click();
        expect(h.ncscMounts.at(-1)[1].initialAssessmentId).toBe('assessment-b');
    });
    async function openedRecord(h, stored) {
        await ready(h); await ncscReply(h, 5, 200, stored.list());
        const row = h.elements.dashboardApp.querySelector('.ncsc-assessment-list').querySelector('button');
        row.click(); await flush(); await ncscReply(h, 6, 200, stored.read('assessment-home'));
    }
    function selectAnswer(h, option = 'no') {
        const input = h.elements.dashboardApp.querySelectorAll('input').find(item => item.type === 'radio' && item.value === option);
        input.checked = true; inputEvent(input, 'change');
    }
    const footerTargets = [
        [false, 0, '/roadmap.html'],
        [true, 0, '/'], [true, 1, '/pricing.html'], [true, 2, '/managed-it.html'], [true, 3, '/roadmap.html'],
        [true, 4, '/contact.html'], [true, 5, '/about.html'], [true, 6, '/security.html'], [true, 7, '/faq.html'],
        [true, 8, '/help.html'], [true, 9, '/privacy.html'], [true, 10, '/terms.html'], [true, 11, '/invoice-scams']
    ];
    test.each(footerTargets)('footer gateway=%s link=%s preserves draft, focus and first destination %s', async (gateway, index, target) => {
        const h = harness({ gateway, cyber: true, hash: '#cyber-security' }); await ready(h);
        const input = unsavedScope(h), link = h.footerLinks[index];
        expect(link.href).toBe(target);
        for (const cancel of ['Stay here', 'Escape']) {
            link.focus(); expect(h.linkClick(link, { detail: 0 }).defaultPrevented).toBe(true);
            const dialog = h.elements.dashboardApp.querySelector('dialog'); expect(dialog).not.toBeNull();
            if (cancel === 'Stay here') control(h, cancel).click();
            else for (const callback of dialog.events.keydown) callback({ key: 'Escape', preventDefault() {} });
            await flush();
            expect(h.document.activeElement).toBe(h.elements.dashboardApp.querySelector('h2'));
            expect(h.document.activeElement.tabIndex).toBe(-1); expect(input.value).toBe('Synthetic unsaved scope');
            expect(h.elements.dashboardApp.querySelector('dialog')).toBeNull();
            expect(h.window.location.assign).not.toHaveBeenCalled(); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        }
        h.linkClick(link);
        const discard = control(h, 'Discard unsent changes');
        h.homeClick(); h.linkClick(h.footerLinks[(index + 1) % h.footerLinks.length]); h.linkClick(link);
        expect(h.elements.dashboardApp.querySelectorAll('dialog')).toHaveLength(1);
        discard.click(); discard.click(); await flush();
        expect(h.window.location.assign.mock.calls).toEqual([[target]]);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1); expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.requests.filter(request => request.init.method === 'POST')).toHaveLength(0);
    });
    test.each(footerTargets)('clean footer gateway=%s link=%s navigates once to %s', async (gateway, index, target) => {
        const h = harness({ gateway, cyber: true, hash: '#cyber-security' }); await ready(h);
        h.linkClick(h.footerLinks[index]); h.linkClick(h.footerLinks[index]); await flush();
        expect(h.window.location.assign.mock.calls).toEqual([[target]]);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.requests[5].init.signal.aborted).toBe(true);
    });
    test.each([false, true])('anonymous footer gateway=%s retains ordinary native navigation', async gateway => {
        const h = harness({ gateway }); await flush(); await h.reply(0, 401, { code: 'authentication_required' });
        h.footerLinks.forEach(link => expect(h.linkClick(link).defaultPrevented).toBe(false));
        expect(h.window.location.assign.mock.calls).toEqual(h.footerLinks.map(link => [link.href]));
        expect(h.mounts).toHaveLength(0);
    });
    test.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 },
        { defaultPrevented: true }, { target: '_blank' }, { target: 'other-window' }, { download: '' }])
        ('footer native activation %j retains the current draft', async attributes => {
            const h = harness({ gateway: true, cyber: true, hash: '#cyber-security' }); await ready(h);
            const input = unsavedScope(h), link = h.footerLinks.find(link => link.href === '/terms.html'), extra = { ...attributes };
            for (const name of ['target', 'download']) if (Object.hasOwn(extra, name)) { link.setAttribute(name, extra[name]); delete extra[name]; }
            const event = h.linkClick(link, extra); await flush();
            expect(event.defaultPrevented).toBe(Boolean(attributes.defaultPrevented));
            expect(h.window.location.assign).not.toHaveBeenCalled(); expect(h.elements.dashboardApp.querySelector('dialog')).toBeNull();
            expect(input.value).toBe('Synthetic unsaved scope'); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        });
    test('footer Save waits for a create acknowledgement and retains the original target across repeated exits', async () => {
        const stored = await records();
        const h = harness({ gateway: true, cyber: true, hash: '#cyber-security' }); await ready(h);
        await ncscReply(h, 5, 200, stored.list()); unsavedScope(h); h.linkClick(h.footerLinks.find(link => link.href === '/terms.html'));
        control(h, 'Save and leave').click(); control(h, 'Save and leave').click(); await flush();
        h.linkClick(h.footerLinks[0]); h.homeClick(); control(h, 'Discard unsent changes').click(); await flush();
        expect(h.requests).toHaveLength(7); expect(h.window.location.assign).not.toHaveBeenCalled();
        const result = stored.execute(stored.command(h.requests[6])); await ncscReply(h, 6, 201, result);
        expect(h.window.location.assign.mock.calls).toEqual([['/terms.html']]);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(stored.read(result.assessment.assessmentId).assessment.scopePopulation.description).toBe('Synthetic unsaved scope');
    });
    test.each(['rejected', 'invalid acknowledgement', 400, 503])('footer Save %s remains in place with its draft', async outcome => {
        const h = harness({ gateway: true, cyber: true, hash: '#cyber-security' }); await ready(h); unsavedScope(h);
        h.linkClick(h.footerLinks[2]); control(h, 'Save and leave').click(); await flush();
        if (outcome === 'rejected') { h.requests[6].reject(new Error('Synthetic lost response')); await flush(); }
        else await ncscReply(h, 6, typeof outcome === 'number' ? outcome : 201,
            { code: outcome === 400 ? 'ncsc_input_invalid' : 'ncsc_unavailable' });
        expect(h.window.location.assign).not.toHaveBeenCalled(); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        expect(h.elements.dashboardApp.querySelector('textarea').value).toBe('Synthetic unsaved scope');
        expect(h.elements.dashboardApp.textContent).not.toContain('Your progress is saved.');
        h.linkClick(h.footerLinks[0]); await flush();
        expect(Boolean(h.elements.dashboardApp.querySelector('dialog'))).toBe(outcome === 400);
        expect(h.requests).toHaveLength(7);
    });
    test.each([false, true])('footer discards unsent answer only, preserving saved record (gateway=%s)', async gateway => {
        const stored = await records(); stored.execute(createCommand('assessment-home'));
        stored.execute(saveCommand('assessment-home', 0, 'saved-footer', allResponses('yes')));
        const saved = stored.read('assessment-home');
        const h = harness({ gateway, cyber: true, hash: '#cyber-security' }); await openedRecord(h, stored); selectAnswer(h);
        h.linkClick(h.footerLinks[0]); control(h, 'Discard unsent changes').click(); await flush();
        expect(stored.read('assessment-home')).toEqual(saved);
        expect(h.requests.filter(request => request.init.method === 'POST')).toHaveLength(0);
        expect(h.window.location.assign.mock.calls).toEqual([[h.footerLinks[0].href]]);
    });
    test('footer blocks a running answer save and allows the chosen target only after acknowledgement', async () => {
        const stored = await records(); stored.execute(createCommand('assessment-home'));
        const h = harness({ gateway: true, cyber: true, hash: '#cyber-security' }); await openedRecord(h, stored); selectAnswer(h);
        control(h, 'Save progress').click(); await flush();
        h.footerLinks.forEach(link => h.linkClick(link)); await flush();
        expect(h.window.location.assign).not.toHaveBeenCalled(); expect(h.elements.dashboardApp.querySelector('dialog')).toBeNull();
        expect(h.elements.dashboardApp.textContent).toContain('Resolve the running or unconfirmed operation');
        const result = stored.execute(stored.command(h.requests[7])); await ncscReply(h, 7, 200, result);
        h.linkClick(h.footerLinks.find(link => link.href === '/privacy.html')); await flush(); expect(h.window.location.assign.mock.calls).toEqual([['/privacy.html']]);
    });
    test('footer retains draft and leave decisions through a quiet access refresh', async () => {
        const h = harness({ gateway: true, cyber: true, hash: '#cyber-security' }); await ready(h); const input = unsavedScope(h);
        h.window.dispatch('focus'); await flush(); h.footerLinks.forEach(link => h.linkClick(link)); await flush();
        expect(h.requests[6].url).toBe('/api/dashboard/session');
        expect(h.window.location.assign).not.toHaveBeenCalled(); expect(h.elements.dashboardApp.querySelectorAll('dialog')).toHaveLength(1);
        control(h, 'Stay here').click(); await flush();
        await refresh(h, 6); expect(h.elements.dashboardApp.querySelector('textarea')).toBe(input);
        h.linkClick(h.footerLinks[2]); expect(h.elements.dashboardApp.querySelector('dialog')).not.toBeNull();
    });
    test.each(['denial', 'pagehide'])('stale footer decision cannot navigate after %s', async invalidation => {
        const h = harness({ gateway: true, cyber: true, hash: '#cyber-security' }); await ready(h); unsavedScope(h);
        h.linkClick(h.footerLinks[2]); const discard = control(h, 'Discard unsent changes');
        if (invalidation === 'denial') { h.window.dispatch('focus'); await flush(); await h.reply(6, 403, { code: 'dashboard_access_denied' }); }
        else h.window.dispatch('pagehide');
        await flush(); discard.click(); await flush(); expect(h.window.location.assign).not.toHaveBeenCalled();
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
    });
    test.each([1, 2])('gateway explicit header link %s uses the same target-preserving guard', async index => {
        const h = harness({ gateway: true, cyber: true, hash: '#cyber-security' }); await ready(h); unsavedScope(h);
        h.linkClick(h.headerLinks[index]); control(h, 'Discard unsent changes').click(); await flush();
        expect(h.window.location.assign.mock.calls).toEqual([[h.headerLinks[index].href]]);
    });
    test('the actual root gateway brand retains Stay, then Discard restores public home and tears down', async () => {
        const h = harness({ page: 'managed-it', gateway: true, cyber: true, hash: '#cyber-security' });
        await ready(h); const input = unsavedScope(h);
        expect(h.homeLinks).toHaveLength(1);
        expect(h.homeLinks[0].getAttribute('data-dashboard-home')).toBe('');
        expect(h.elements.gatewayPublic.hidden).toBe(true);
        expect(h.homeClick().defaultPrevented).toBe(true);
        control(h, 'Stay here').click(); await flush();
        expect(input.value).toBe('Synthetic unsaved scope');
        expect(h.elements.gatewayPublic.hidden).toBe(true);
        expect(h.window.location.assign).not.toHaveBeenCalled();
        expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        h.homeClick(); control(h, 'Discard unsent changes').click(); await flush();
        expect(h.window.location.assign.mock.calls).toEqual([['/']]);
        expect(h.elements.gatewayPublic.hidden).toBe(false);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.requests.every(request => request.init.method !== 'POST')).toBe(true);
    });
    test.each([201, 503])('the actual root gateway Save waits for acknowledgement %s before leaving', async status => {
        const stored = await records();
        const h = harness({ page: 'managed-it', gateway: true, cyber: true, hash: '#cyber-security' });
        await ready(h); await ncscReply(h, 5, 200, stored.list());
        const input = unsavedScope(h); h.homeClick(); control(h, 'Save and leave').click(); await flush();
        expect(h.requests).toHaveLength(7);
        expect(h.window.location.assign).not.toHaveBeenCalled();
        expect(h.elements.gatewayPublic.hidden).toBe(true);
        const result = status === 201 ? stored.execute(stored.command(h.requests[6])) : { code: 'ncsc_unavailable' };
        await ncscReply(h, 6, status, result);
        if (status === 201) {
            expect(h.window.location.assign.mock.calls).toEqual([['/']]);
            expect(h.elements.gatewayPublic.hidden).toBe(false);
            expect(h.elements.dashboardApp.children).toHaveLength(0);
            expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        } else {
            expect(h.window.location.assign).not.toHaveBeenCalled();
            expect(h.elements.gatewayPublic.hidden).toBe(true);
            expect(input.value).toBe('Synthetic unsaved scope');
            expect(h.mounts[0].destroy).not.toHaveBeenCalled();
            expect(h.elements.dashboardApp.textContent).toContain('This operation is unconfirmed.');
            h.homeClick(); await flush();
            expect(h.elements.dashboardApp.textContent).toContain('Resolve the running or unconfirmed operation');
            expect(h.requests).toHaveLength(7);
            expect(h.window.location.assign).not.toHaveBeenCalled();
            expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        }
    });
    test.each([0, 1])('Home link %s guards an unsaved questionnaire scope until an explicit decision', async index => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h);
        const app = h.elements.dashboardApp;
        const input = unsavedScope(h);
        h.homeClick(index); await flush();
        expect(h.window.location.assign).not.toHaveBeenCalled();
        expect(app.querySelector('dialog').textContent).toContain('Leave with unsaved changes?');
        app.querySelectorAll('button').find(button => button.textContent === 'Stay here').click();
        expect(input.value).toBe('Synthetic unsaved scope');
        expect(h.mounts[0].destroy).not.toHaveBeenCalled();
    });
    test.each(['Stay here', 'Escape', 'cancel'])('Home dialog traps keyboard focus and %s retains the draft', async choice => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h);
        const input = unsavedScope(h); h.homeClick(); await flush();
        const dialog = h.elements.dashboardApp.querySelector('dialog');
        const [save, discard, stay] = dialog.querySelectorAll('button');
        expect(h.document.activeElement).toBe(stay);
        const key = (value, shiftKey = false) => {
            const event = { key: value, shiftKey, preventDefault: jest.fn() };
            for (const callback of dialog.events.keydown) callback(event);
            expect(event.preventDefault).toHaveBeenCalled();
        };
        key('Tab'); expect(h.document.activeElement).toBe(save);
        key('Tab', true); expect(h.document.activeElement).toBe(stay);
        key('Tab', true); expect(h.document.activeElement).toBe(discard);
        h.homeClick(0); h.homeClick(1); await flush();
        expect(h.elements.dashboardApp.querySelectorAll('dialog')).toEqual([dialog]);
        if (choice === 'Stay here') stay.click();
        else if (choice === 'Escape') key('Escape');
        else { const event = { preventDefault: jest.fn() }; for (const callback of dialog.events.cancel) callback(event); expect(event.preventDefault).toHaveBeenCalled(); }
        await flush(); expect(h.document.activeElement).toBe(input);
        expect(input.value).toBe('Synthetic unsaved scope'); expect(h.window.location.assign).not.toHaveBeenCalled();
        expect(h.elements.dashboardApp.querySelector('dialog')).toBeNull();
        h.homeClick(1); expect(h.elements.dashboardApp.querySelector('dialog')).not.toBeNull();
    });
    test.each(['editable', 'read-only'])('clean %s questionnaire permits one ordinary Home navigation and tears down', async mode => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h, mode);
        h.homeClick(1); h.homeClick(0); await flush();
        expect(h.window.location.assign.mock.calls).toEqual([['/']]);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.requests[5].init.signal.aborted).toBe(true);
    });
    test('discarding an unsaved new scope leaves no create command and clears protected content', async () => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h); unsavedScope(h);
        h.homeClick(); control(h, 'Discard unsent changes').click(); await flush();
        expect(h.requests).toHaveLength(6); expect(h.requests.every(request => request.init.method !== 'POST')).toBe(true);
        expect(h.window.location.assign.mock.calls).toEqual([['/']]);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1); expect(h.elements.dashboardApp.children).toHaveLength(0);
    });
    test('Save and leave waits for an actual create acknowledgement and repeats neither save nor navigation', async () => {
        const stored = await records();
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h);
        await ncscReply(h, 5, 200, stored.list()); unsavedScope(h); h.homeClick();
        control(h, 'Save and leave').click(); await flush();
        expect(h.requests).toHaveLength(7); expect(h.window.location.assign).not.toHaveBeenCalled();
        expect(control(h, 'Save and leave').disabled).toBe(true);
        expect(control(h, 'Discard unsent changes').disabled).toBe(true);
        h.homeClick(0); h.homeClick(1); control(h, 'Discard unsent changes').click(); await flush();
        expect(h.requests).toHaveLength(7); expect(h.window.location.assign).not.toHaveBeenCalled();
        const result = stored.execute(stored.command(h.requests[6]));
        await ncscReply(h, 6, 201, result);
        expect(h.window.location.assign.mock.calls).toEqual([['/']]);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(stored.read(result.assessment.assessmentId).assessment.scopePopulation.description).toBe('Synthetic unsaved scope');
        expect(h.elements.dashboardApp.children).toHaveLength(0);
    });
    test.each([400, 503])('failed or ambiguous Save and leave %s keeps the scope and never claims saved progress', async status => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h); unsavedScope(h);
        h.homeClick(); control(h, 'Save and leave').click(); await flush();
        await ncscReply(h, 6, status, { code: status === 400 ? 'ncsc_input_invalid' : 'ncsc_unavailable' });
        expect(h.window.location.assign).not.toHaveBeenCalled(); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        expect(h.elements.dashboardApp.querySelector('textarea').value).toBe('Synthetic unsaved scope');
        expect(h.elements.dashboardApp.textContent).not.toContain('Your progress is saved.');
        h.homeClick(1); await flush();
        expect(Boolean(h.elements.dashboardApp.querySelector('dialog'))).toBe(status === 400);
        expect(h.requests).toHaveLength(7);
        if (status === 503) expect(h.elements.dashboardApp.textContent).toContain('Resolve the running or unconfirmed operation');
    });
    test('discard removes only the local answer; the existing saved assessment can be reopened unchanged', async () => {
        const stored = await records(); stored.execute(createCommand('assessment-home'));
        stored.execute(saveCommand('assessment-home', 0, 'saved-home', allResponses('yes')));
        const saved = stored.read('assessment-home');
        const h = harness({ cyber: true, hash: '#cyber-security' }); await openedRecord(h, stored);
        selectAnswer(h);
        // Automatic saving is on here, so the short wait before it sends reads as saving.
        expect(h.document.getElementById('ncsc-save-status').textContent).toBe('Saving…');
        expect(h.document.getElementById('ncsc-draft-progress').textContent).not.toMatch(/sav/i);
        h.homeClick(); control(h, 'Discard unsent changes').click(); await flush();
        expect(h.requests.filter(request => request.init.method === 'POST')).toHaveLength(0);
        expect(stored.read('assessment-home')).toEqual(saved); expect(h.window.location.assign.mock.calls).toEqual([['/']]);
        const reopened = harness({ cyber: true, hash: '#cyber-security' }); await openedRecord(reopened, stored);
        expect(reopened.elements.dashboardApp.querySelectorAll('input').find(item => item.type === 'radio' && item.checked).value).toBe('yes');
        expect(reopened.elements.dashboardApp.textContent).toMatch(/Last saved .+ NZ time\./);
        expect(reopened.elements.dashboardApp.querySelector('.ncsc-status').textContent).not.toContain('not saved yet');
        expect(reopened.document.getElementById('ncsc-draft-progress').textContent).not.toContain('unsaved changes');
        reopened.homeClick(); await flush();
        expect(reopened.elements.dashboardApp.querySelector('dialog')).toBeNull();
        expect(reopened.window.location.assign.mock.calls).toEqual([['/']]);
        expect(reopened.requests.filter(request => request.init.method === 'POST')).toHaveLength(0);
        expect(stored.read('assessment-home')).toEqual(saved);
    });
    test('Home is blocked during a normal answer save, then permits navigation after its saved acknowledgement', async () => {
        const stored = await records(); stored.execute(createCommand('assessment-home'));
        const h = harness({ cyber: true, hash: '#cyber-security' }); await openedRecord(h, stored); selectAnswer(h);
        control(h, 'Save progress').click(); await flush();
        h.homeClick(0); h.homeClick(1); await flush();
        expect(h.window.location.assign).not.toHaveBeenCalled(); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        expect(h.elements.dashboardApp.querySelector('dialog')).toBeNull();
        expect(h.elements.dashboardApp.textContent).toContain('Resolve the running or unconfirmed operation');
        const result = stored.execute(stored.command(h.requests[7])); await ncscReply(h, 7, 200, result);
        expect(h.elements.dashboardApp.textContent).toContain('Your progress is saved.');
        h.homeClick(1); await flush(); expect(h.window.location.assign.mock.calls).toEqual([['/']]);
        expect(stored.read('assessment-home').assessment).toMatchObject({ revision: 1, progress: { answered: 1 } });
    });
    test.each([false, true])('Save and leave records answer progress; cancellation during save retains the view: %s', async cancel => {
        const stored = await records(); stored.execute(createCommand('assessment-home'));
        const h = harness({ cyber: true, hash: '#cyber-security' }); await openedRecord(h, stored); selectAnswer(h);
        h.homeClick(1, { button: undefined, detail: 0 }); control(h, 'Save and leave').click(); await flush();
        const dialog = h.elements.dashboardApp.querySelector('dialog');
        h.homeClick(0); h.homeClick(1); await flush(); expect(h.requests).toHaveLength(8);
        expect(h.window.location.assign).not.toHaveBeenCalled();
        if (cancel) for (const callback of dialog.events.keydown) callback({ key: 'Escape', preventDefault() {} });
        const result = stored.execute(stored.command(h.requests[7])); await ncscReply(h, 7, 200, result);
        expect(stored.read('assessment-home').assessment).toMatchObject({ revision: 1, progress: { answered: 1 },
            responses: [{ itemId: createNcscQuestionnaireMetadata().questions[0].id, optionId: 'no' }] });
        if (cancel) {
            expect(h.window.location.assign).not.toHaveBeenCalled(); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
            expect(h.elements.dashboardApp.textContent).toContain('Your progress is saved.');
            h.homeClick(); await flush();
        }
        expect(h.window.location.assign.mock.calls).toEqual([['/']]);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
    });
    test.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])
        ('modified Home activation %j leaves the current draft and native event untouched', async extra => {
            const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h); const input = unsavedScope(h);
            expect(h.homeClick(0, extra).defaultPrevented).toBe(false); await flush();
            expect(h.window.location.assign).not.toHaveBeenCalled(); expect(h.elements.dashboardApp.querySelector('dialog')).toBeNull();
            expect(input.value).toBe('Synthetic unsaved scope'); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        });
    test('Home retains a draft while authority is rechecked, then still offers the explicit leave decision', async () => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h); const input = unsavedScope(h);
        h.window.dispatch('focus'); await flush();
        expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.elements.dashboardApp.inert).toBe(false);
        expect(h.homeClick(0).defaultPrevented).toBe(true); h.homeClick(1); await flush();
        expect(h.window.location.assign).not.toHaveBeenCalled(); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        await refresh(h, 6);
        expect(h.elements.dashboardApp.querySelector('textarea')).toBe(input);
        h.homeClick(1); expect(h.elements.dashboardApp.querySelector('dialog')).not.toBeNull();
    });
    test.each(['denial', 'pagehide'])('a stale Home leave decision cannot navigate after %s clears protected content', async invalidation => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h); unsavedScope(h); h.homeClick();
        const discard = control(h, 'Discard unsent changes');
        if (invalidation === 'denial') { h.window.dispatch('focus'); await flush(); await h.reply(6, 403, { code: 'dashboard_access_denied' }); }
        else h.window.dispatch('pagehide');
        await flush(); discard.click(); await flush();
        expect(h.elements.dashboardApp.children).toHaveLength(0); expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.window.location.assign).not.toHaveBeenCalled();
    });
    test.each([false, true])('ready-state document skip link focuses main without changing Cyber route or opening a leave dialog (gateway=%s)', async gateway => {
        const h = harness({ gateway, cyber: true, hash: '#cyber-security' }); await ready(h);
        const before = h.window.location.hash, skip = h.elements.dashboardSkipLink;
        expect(skip.href).toBe('#dashboard-content');
        const event = { preventDefault: jest.fn() };
        for (const callback of skip.events.click) callback(event);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);
        expect(h.document.activeElement).toBe(h.elements.dashboardApp.querySelector('main'));
        expect(h.window.location.hash).toBe(before);
        expect(h.elements.dashboardApp.querySelector('dialog')).toBeNull();
    });
    test.each(['editable', 'read-only'])('mounts the genuine questionnaire with server %s presentation and generation-bound list', async mode => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h, mode);
        expect(h.ncscMounts).toHaveLength(1);
        expect(h.ncscMounts[0][1]).toMatchObject({ organisationId: h.cyberProjection.context.organisationId });
        expect(h.status).toBe('ready');
        expect(h.elements.dashboardApp.textContent).toContain('assessment');
        expect(h.elements.dashboardApp.querySelectorAll('button').some(button => button.textContent === 'Start an assessment')).toBe(mode === 'editable');
        expect(h.requests[5].url).toMatch(/^\/api\/dashboard\/ncsc\/assessments/);
        expect(h.requests[5].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        expect(h.requests[5].init.credentials).toBe('same-origin');
        // Denial clears the whole protected view, not only the child.
        await h.reply(5, 403, { code: 'ncsc_access_denied' });
        expect(h.status).toBe('denied'); expect(h.elements.dashboardApp.children).toHaveLength(0);
    });
    test('same-generation focus preserves the mounted questionnaire; changed selection clears it', async () => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h);
        h.window.dispatch('focus'); await flush();
        expect(h.elements.dashboardApp.hidden).toBe(false);
        await refresh(h, 6);
        expect(h.mounts).toHaveLength(1); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        h.window.dispatch('focus'); await flush(); await h.reply(11, 200, state(B, GB));
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.elements.dashboardApp.hidden).toBe(true);
        await h.reply(5, 403, { code: 'ncsc_access_denied' });
        expect(h.status).toBe('loading');
    });
    test.each(['sign-out', 'organisation selection'])('unsaved scope is retained until explicit leave on %s', async action => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h);
        const values = { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null };
        await h.reply(5, 200, values, { headers: { get: key => key.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null }, text: async () => JSON.stringify(values) });
        const app = h.elements.dashboardApp;
        const prototype = Object.getPrototypeOf(app);
        prototype.showModal = function () { this.open = true; };
        prototype.close = function () { this.open = false; };
        prototype.removeChild = function (node) { this.children = this.children.filter(item => item !== node); node.parentElement = null; };
        const button = label => app.querySelectorAll('button').find(item => item.textContent === label);
        button('Change scope').click();
        const input = app.querySelector('textarea'); input.value = 'Synthetic HQ scope';
        for (const callback of input.events.input) callback();
        if (action === 'sign-out') h.click('dashboardSignOut');
        else h.elements.dashboardChoices.children[1].click();
        await flush();
        expect(app.textContent).toContain('Leave with unsaved changes?'); expect(h.requests).toHaveLength(6);
        button('Stay here').click(); await flush();
        expect(input.value).toBe('Synthetic HQ scope'); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        h.window.dispatch('focus'); await flush(); await refresh(h, 6);
        expect(app.querySelector('textarea').value).toBe('Synthetic HQ scope');
        if (action === 'sign-out') h.click('dashboardSignOut');
        else h.elements.dashboardChoices.children[1].click();
        button('Discard unsent changes').click(); await flush();
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.requests[11].url).toBe(action === 'sign-out' ? '/api/dashboard/logout' : '/api/dashboard/selection');
    });
    test.each(['network', '503', 'timeout'])('uncertain focus %s hides and locks draft until same-generation retry', async failure => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h);
        const app = h.elements.dashboardApp;
        app.querySelectorAll('button').find(item => item.textContent === 'Change scope').click();
        const input = app.querySelector('textarea'); input.value = 'Retained synthetic scope';
        for (const callback of input.events.input) callback();
        h.window.dispatch('focus'); await flush();
        if (failure === 'network') { h.requests[6].reject(new Error('network')); await flush(); }
        else if (failure === '503') await h.reply(6, 503, { code: 'dashboard_unavailable' });
        else { jest.advanceTimersByTime(12000); await flush(); }
        expect(app.hidden).toBe(false); expect(app.inert).toBe(false);
        expect(h.status).toBe('ready'); expect(h.elements.dashboardStatus.textContent).toContain('Could not refresh access');
        expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        expect(h.requests).toHaveLength(7);
        h.click('dashboardRetry'); await flush(); await refresh(h, 7);
        expect(app.hidden).toBe(false); expect(app.inert).toBe(false);
        expect(app.querySelector('textarea').value).toBe('Retained synthetic scope');
        expect(h.mounts).toHaveLength(1);
        h.window.dispatch('focus'); await flush(); await h.reply(12, 401, { code: 'authentication_required' });
        expect(app.children).toHaveLength(0); expect(h.status).toBe('expired');
    });
    test('unconfirmed mutation survives focus outage and retries exactly after authority recovery', async () => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h);
        const app = h.elements.dashboardApp;
        const button = label => app.querySelectorAll('button').find(item => item.textContent === label);
        button('Change scope').click();
        const input = app.querySelector('textarea'); input.value = 'Synthetic scope with uncertain save';
        for (const callback of input.events.input) callback();
        button('Create assessment').click(); await flush();
        const bytes = h.requests[6].init.body;
        const unavailable = { code: 'ncsc_unavailable' };
        await h.reply(6, 503, unavailable, { headers: { get: key => key.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null }, text: async () => JSON.stringify(unavailable) });
        expect(app.textContent).toContain('We could not confirm the save');
        h.window.dispatch('focus'); await flush(); await h.reply(7, 503, { code: 'dashboard_unavailable' });
        expect(app.hidden).toBe(false); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        h.click('dashboardRetry'); await flush(); await refresh(h, 8);
        expect(app.textContent).toContain('We could not confirm the save');
        button('Try the save again').click(); await flush();
        expect(h.requests[13].init.body).toBe(bytes);
        expect(h.requests[13].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
    });
    test.each(['denied', 'read-only', 'metadata', 'disabled'])('focus rechecks module authority and clears changed %s contract', async change => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h);
        h.window.dispatch('focus'); await flush(); await refreshToModule(h, 6);
        expect(h.requests[9].url).toBe('/api/dashboard/modules/cyber_security');
        expect(h.requests[9].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        expect(h.elements.dashboardApp.hidden).toBe(false);
        const changed = JSON.parse(JSON.stringify(h.cyberProjection));
        if (change === 'read-only') changed.presentationMode = 'read-only';
        if (change === 'metadata') changed.metadata.title = 'Changed accepted display';
        if (change === 'disabled') changed.module.state = 'disabled';
        await h.reply(9, change === 'denied' ? 403 : 200, changed);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.status).toBe(change === 'denied' ? 'denied' : 'loading');
    });
    test('transient module-authority recheck failure keeps content hidden for retry', async () => {
        const h = harness({ cyber: true, hash: '#cyber-security' }); await ready(h);
        h.window.dispatch('focus'); await flush(); await refreshToModule(h, 6);
        await h.reply(9, 503, { code: 'dashboard_unavailable' });
        expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        h.click('dashboardRetry'); await flush(); await refresh(h, 10);
        expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.mounts).toHaveLength(1);
    });
    test.each([null, { organisationId: 'another-organisation' }])('mismatched Cyber organisation context %s cannot mount', async context => {
        const h = harness({ cyber: true }); await flush();
        await h.reply(0, 200, state()); await h.reply(1, 200, listing());
        const model = JSON.parse(JSON.stringify(projection())); model.modules.find(item => item.key === 'cyber_security').state = 'ready';
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
        await h.reply(3, 200, { schemaVersion: 1, context, generatedAt: model.generatedAt,
            module: model.modules.find(item => item.key === 'cyber_security'), summary: { state: 'empty', attention: [], metrics: [] },
            services: [], admissionGranted: false, providerAccessGranted: false, metadata: createNcscQuestionnaireMetadata(), presentationMode: 'editable' });
        expect(h.status).toBe('unavailable'); expect(h.mounts).toHaveLength(0);
        expect(h.requests).toHaveLength(4);
    });
    test('malformed metadata/edit presentation cannot mount Cyber', async () => {
        const h = harness({ cyber: true }); await flush();
        await h.reply(0, 200, state()); await h.reply(1, 200, listing());
        const model = JSON.parse(JSON.stringify(projection())); model.modules.find(item => item.key === 'cyber_security').state = 'ready';
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
        await h.reply(3, 200, { schemaVersion: 1, metadata: createNcscQuestionnaireMetadata(), presentationMode: 'admin' });
        expect(h.status).toBe('unavailable'); expect(h.mounts).toHaveLength(0);
    });
});


describe('root dashboard gateway', () => {
    test('anonymous entry preserves organisation setup without fetching private assets', async () => {
        const h = harness({ page: 'managed-it', gateway: true }); await flush();
        const skip = h.elements.dashboardSkipLink;
        expect(skip.href).toBe('#main-content'); expect(skip.textContent).toBe('Skip to content');
        const activation = { preventDefault: jest.fn() };
        for (const callback of skip.events.click) callback(activation);
        expect(activation.preventDefault).not.toHaveBeenCalled();
        await h.reply(0, 401, { code: 'dashboard_authentication_required' });
        expect(h.status).toBe('unauthenticated'); expect(h.elements.gatewayPublic.hidden).toBe(false);
        expect(h.elements.dashboardStatusPanel.hidden).toBe(true); expect(h.native).toHaveLength(0);
        expect(skip.href).toBe('#main-content'); expect(skip.textContent).toBe('Skip to content');
        for (const callback of skip.events.click) callback(activation);
        expect(activation.preventDefault).not.toHaveBeenCalled();
    });
    test('admission mounts the genuine protected dashboard at root and expiry clears it', async () => {
        const h = harness({ page: 'managed-it', gateway: true }); await flush();
        await h.open(state(A, GA, { expiresAt: '2026-09-08T23:30:02.000Z' }));
        expect(h.elements.gatewayPublic.hidden).toBe(true); expect(h.mounts).toHaveLength(1);
        jest.advanceTimersByTime(2000); await flush();
        expect(h.status).toBe('expired'); expect(h.elements.dashboardApp.hidden).toBe(true);
        expect(h.elements.gatewayPublic.hidden).toBe(false);
        expect(h.elements.dashboardSkipLink.href).toBe('#dashboardHeading');
    });
});

test.each(['button', 'hash'])('consultant completion opens the portfolio first, selects a client and returns via %s', async entry => {
    const h = harness({ hash: '#organisations' }); await flush();
    const customer = state(A, GA, { purpose: 'customer', accountType: 'consultant' });
    await h.reply(0, 200, customer); await h.reply(1, 200, listing());
    expect(h.status).toBe('selection'); expect(h.elements.dashboardHeading.textContent).toBe('Your consultant account');
    expect(h.elements.dashboardMessage.textContent).toBe('Choose an organisation you can access.');
    expect(h.elements.dashboardStatus.textContent).not.toContain('Account owner');
    expect(h.mounts).toHaveLength(0); expect(h.requests).toHaveLength(2);
    h.elements.dashboardChoices.children[1].click(); await flush();
    expect(JSON.parse(h.requests[2].init.body).bindingId).toBe(B);
    await h.reply(2, 200, { schemaVersion: 1, generation: GB, selectedBindingId: B });
    const selected = state(B, GB, { purpose: 'customer', accountType: 'consultant' });
    await h.open(selected, 'Selected client', 3);
    expect(h.status).toBe('ready'); expect(h.elements.dashboardApp.textContent).toContain('Selected client');
    expect(h.elements.dashboardMessage.textContent).toContain('this organisation’s saved assessment');
    expect(h.elements.dashboardMessage.textContent).toContain('Return to organisations');
    expect(h.window.location.hash).toBe('#overview');
    h.event('focus'); await flush(); await h.open(selected, 'Selected client', 7);
    expect(h.status).toBe('ready'); expect(h.elements.dashboardApp.textContent).toContain('Selected client');
    const back = h.elements.dashboardStatusPanel.children.find(node => node.id === 'consultantPortfolioControls');
    expect(back.hidden).toBe(false);
    if (entry === 'button') back.onclick();
    else h.mounts.at(-1).config.onOpenOrganisations();
    await flush();
    await h.reply(11, 200, selected); await h.reply(12, 200, listing());
    expect(h.status).toBe('selection'); expect(h.elements.dashboardApp.hidden).toBe(true);
    expect(back.hidden).toBe(true); expect(String(h.window.location.hash)).toMatch(/#organisations$/);
    h.event('pageshow', { persisted: true }); await flush();
    await h.reply(13, 200, selected); await h.reply(14, 200, listing());
    expect(h.status).toBe('selection'); expect(h.elements.dashboardApp.hidden).toBe(true);
});
test('company completion opens its organisation and an operator cannot claim a consultant account type', async () => {
    const h = harness(); await flush();
    await h.open(state(A, GA, { purpose: 'customer', accountType: 'company' }));
    expect(h.status).toBe('ready');
    expect(h.elements.dashboardMessage.textContent).toBe('View your organisation’s saved assessment and next actions.');
    const invalid = harness(); await flush();
    await invalid.reply(0, 200, state(A, GA, { accountType: 'consultant' }));
    expect(invalid.status).toBe('unavailable'); expect(invalid.requests).toHaveLength(1);
});

test.each(['return', 'navigation'])('a consultant resumes the selected organisation and keeps the module through %s', async path => {
    const h = harness({ accountMenu: true }); await flush();
    const selected = state(A, GA, { purpose: 'customer', accountType: 'consultant', accountLabel: 'switch-test@example.invalid' });
    await h.open(selected, 'First client');
    expect(h.status).toBe('ready');
    h.window.location.hash = '#cyber-security';
    const back = h.elements.dashboardStatusPanel.children.find(node => node.id === 'consultantPortfolioControls');
    const first = h.requests.length;
    if (path === 'return') back.onclick();
    else h.elements.dashboardStatusPanel.querySelector('.consultant-navigation').querySelector('button').click();
    await flush();
    await h.reply(first, 200, selected); await h.reply(first + 1, 200, listing());
    expect(h.status).toBe('selection');
    h.elements.dashboardChoices.children[1].click(); await flush();
    // #1551: a signed-in switch shows one small line, not the full opening screen.
    expect(h.elements.dashboardHeading.textContent).toBe('Opening Organisation 2');
    expect(h.elements.dashboardMessage.textContent).toBe('Loading…');
    expect(h.document.body.dataset.dashboardLoading).toBe('inline');
    const accountMenu = h.document.getElementById('dashboardAccountMenu');
    expect(accountMenu.hidden).toBe(false);
    expect(h.document.getElementById('dashboardAccountIdentity').textContent).toContain('switch-test@example.invalid');
    expect(h.document.getElementById('dashboardAccountToggle').hidden).toBe(true);
    await h.reply(first + 2, 200, { schemaVersion: 1, generation: GB, selectedBindingId: B });
    await h.open(state(B, GB, { purpose: 'customer', accountType: 'consultant', accountLabel: 'switch-test@example.invalid' }), 'Second client', first + 3);
    expect(h.status).toBe('ready');
    expect(h.window.location.hash).toBe('#cyber-security');
    expect(h.mounts.at(-1).config.initialRoute).toBe('#cyber-security');
});


describe('unmounted authority refresh coalescing', () => {
    const paths = ['/api/dashboard/session', '/api/dashboard/organisations?limit=50',
        '/api/dashboard/bootstrap', '/api/dashboard/modules/cyber_security', '/api/dashboard/session'];
    function cyberProjection() {
        const model = JSON.parse(JSON.stringify(projection()));
        model.modules.find(item => item.key === 'cyber_security').state = 'ready';
        return model;
    }
    function moduleProjection(model) {
        return { schemaVersion: 1, context: model.context, generatedAt: model.generatedAt,
            module: model.modules.find(item => item.key === 'cyber_security'),
            summary: { state: 'empty', attention: [], metrics: [] }, services: [], admissionGranted: false,
            providerAccessGranted: false, metadata: createNcscQuestionnaireMetadata(), presentationMode: 'editable' };
    }
    test.each(['metadata first', 'assets first', 'metadata denied'])('startup overlaps independent asset and metadata reads: %s', async order => {
        const h = harness({ hash: '#cyber-security', cyber: true }); await flush();
        const model = cyberProjection();
        await h.reply(0, 200, state()); await h.reply(1, 200, listing()); await h.reply(2, 200, model);
        // Neither asset has loaded, but metadata is already in flight.
        expect(h.native).toHaveLength(2);
        expect(h.requests[3].url).toBe('/api/dashboard/modules/cyber_security');
        expect(h.requests[3].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        expect(h.mounts).toHaveLength(0);
        if (order === 'metadata denied') {
            await h.reply(3, 403, { code: 'dashboard_access_denied' });
            expect(h.status).toBe('denied'); expect(h.mounts).toHaveLength(0);
            h.load(0); h.load(1); await flush(); expect(h.mounts).toHaveLength(0);
            return;
        }
        if (order === 'metadata first') {
            await h.reply(3, 200, moduleProjection(model));
            expect(h.requests).toHaveLength(4); expect(h.mounts).toHaveLength(0);
            h.load(0); h.load(1); await flush();
        } else {
            h.load(0); h.load(1); await flush();
            expect(h.requests).toHaveLength(4); expect(h.mounts).toHaveLength(0);
            await h.reply(3, 200, moduleProjection(model));
        }
        expect(h.requests[4].url).toBe('/api/dashboard/session');
        expect(h.mounts).toHaveLength(0);
        await h.reply(4, 200, state());
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(1);
        expect(h.requests.filter(item => item.url === '/api/dashboard/modules/cyber_security')).toHaveLength(1);
    });

    test.each([['absent', undefined, true], ['one v2 profile', 'v2', true], ['empty', [], false], ['not a list', {}, false]])
    ('scoring v2 (#399): optional profileMetadata %s', async (_, extra, accepted) => {
        const v2 = require('../api/shared/ncscQuestionnaireMetadata').createNcscQuestionnaireMetadataV2();
        const h = harness({ hash: '#cyber-security', cyber: true }); await flush();
        const model = cyberProjection();
        await h.reply(0, 200, state()); await h.reply(1, 200, listing()); await h.reply(2, 200, model);
        h.load(0); h.load(1); await flush();
        await h.reply(3, 200, { ...moduleProjection(model), ...(extra === undefined ? {} : { profileMetadata: extra === 'v2' ? [v2] : extra }) });
        if (!accepted) { expect(h.status).not.toBe('ready'); expect(h.ncscMounts).toHaveLength(0); return; }
        await h.reply(4, 200, state());
        expect(h.status).toBe('ready'); await flush();
        expect(h.ncscMounts).toHaveLength(1);
        if (extra === undefined) expect(h.ncscMounts[0][1]).not.toHaveProperty('profileMetadata');
        else expect(h.ncscMounts[0][1].profileMetadata).toEqual([v2]);
        h.window.dispatch('pagehide');
    });

    test('the Cyber Security read starts once the projection lists it ready, before the directory answers', async () => {
        // F1 / D-013: the module read no longer waits for the directory. Protected
        // assets still wait for both reads, and nothing mounts before the witness.
        const h = harness({ hash: '#cyber-security', cyber: true }); await flush();
        const model = cyberProjection();
        await h.reply(0, 200, state());
        expect(h.requests.map(item => item.url)).toEqual(paths.slice(0, 3));
        await h.reply(2, 200, model);
        expect(h.requests[3].url).toBe('/api/dashboard/modules/cyber_security');
        expect(h.requests[3].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        await h.reply(3, 200, moduleProjection(model));
        expect(h.native).toHaveLength(0); expect(h.requests).toHaveLength(4); expect(h.mounts).toHaveLength(0);
        await h.reply(1, 200, listing());
        expect(h.native.map(n => n.src || n.href)).toEqual(['/api/dashboard/app.js?v=' + crypto.createHash('sha256').update('approved bytes').digest('base64url'), '/api/dashboard/dashboard.css?v=' + crypto.createHash('sha256').update('approved bytes').digest('base64url')]);
        h.load(0); h.load(1); await flush();
        expect(h.requests[4].url).toBe('/api/dashboard/session'); expect(h.mounts).toHaveLength(0);
        await h.reply(4, 200, state());
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(1);
        expect(h.requests.filter(item => item.url === '/api/dashboard/modules/cyber_security')).toHaveLength(1);
    });
    test('a projection without a ready Cyber Security module sends no module read', async () => {
        const h = harness({ hash: '#overview' }); await flush();
        await h.reply(0, 200, state()); await h.reply(2, 200, projection()); await h.reply(1, 200, listing());
        h.load(0); h.load(1); await flush();
        expect(h.requests.map(item => item.url)).toEqual([...paths.slice(0, 3), '/api/dashboard/session']);
        await h.reply(3, 200, state());
        expect(h.status).toBe('ready');
    });
    test('a directory failure cancels a module read already started from the projection', async () => {
        const h = harness({ hash: '#cyber-security', cyber: true }); await flush();
        await h.reply(0, 200, state()); await h.reply(2, 200, cyberProjection());
        expect(h.requests[3].url).toBe('/api/dashboard/modules/cyber_security');
        await h.reply(1, 503, { code: 'synthetic_failure' });
        expect(h.requests[3].init.signal.aborted).toBe(true);
        expect(h.status).toBe('unavailable'); expect(h.native).toHaveLength(0); expect(h.mounts).toHaveLength(0);
    });

    async function finish(h, first, asset, model) {
        await h.reply(first, 200, state()); await h.reply(first + 1, 200, listing());
        await h.reply(first + 2, 200, model);
        h.load(asset); h.load(asset + 1); await flush();
        await h.reply(first + 3, 200, moduleProjection(model)); await h.reply(first + 4, 200, state());
    }
    test.each(['initial load', 'cached return'].flatMap(origin =>
        ['session', 'directory', 'bootstrap', 'script', 'style', 'module', 'final session'].map(stage => [origin, stage])))
        ('%s shares the pending %s check across overlapping focus and pageshow', async (origin, stage) => {
            const h = harness({ cyber: true, hash: '#services' }), model = cyberProjection();
            await flush();
            if (origin === 'cached return') {
                await finish(h, 0, 0, model);
                h.window.dispatch('pagehide'); h.event('pageshow', { persisted: true }); await flush();
            }
            const first = origin === 'initial load' ? 0 : 5;
            const asset = origin === 'initial load' ? 0 : 2;
            if (stage !== 'session') await h.reply(first, 200, state());
            if (!['session', 'directory'].includes(stage)) await h.reply(first + 1, 200, listing());
            if (!['session', 'directory', 'bootstrap'].includes(stage)) await h.reply(first + 2, 200, model);
            if (['style', 'module', 'final session'].includes(stage)) h.load(asset);
            if (['module', 'final session'].includes(stage)) { h.load(asset + 1); await flush(); }
            if (stage === 'final session') await h.reply(first + 3, 200, moduleProjection(model));
            const count = h.requests.length, natives = h.native.length;
            for (let index = 0; index < 12; index++) h.window.dispatch('focus');
            h.event('pageshow', { persisted: true }); await flush();
            expect(h.requests).toHaveLength(count); expect(h.native).toHaveLength(natives);
            expect(h.requests.slice(first).every(item => item.init.signal.aborted === false)).toBe(true);
            expect(h.status).toBe('loading'); expect(h.elements.dashboardApp.hidden).toBe(true);
            expect(h.mounts).toHaveLength(origin === 'initial load' ? 0 : 1);
            await finish(h, first, asset, model);
            expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(origin === 'initial load' ? 1 : 2);
            expect(h.requests.slice(first).map(item => item.url)).toEqual(paths);
            expect(h.requests.slice(first).every(item => item.init.method === 'GET')).toBe(true);
            expect(h.window.location.hash).toBe('#services');
        });

    test('each distinct completed focus return still performs both fresh session witnesses', async () => {
        const h = harness({ hash: '#services' }); await flush(); await h.open();
        const main = h.elements.dashboardApp.querySelector('main');
        for (const first of [4, 8]) {
            h.window.dispatch('focus'); await flush();
            expect(h.requests[first].url).toBe('/api/dashboard/session');
            await h.reply(first, 200, state()); await h.reply(first + 1, 200, listing());
            await h.reply(first + 2, 200, projection());
            expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.elements.dashboardApp.inert).toBe(false);
            await h.reply(first + 3, 200, state());
            expect(h.status).toBe('ready'); expect(h.requests).toHaveLength(first + 4);
            expect(h.elements.dashboardApp.querySelector('main')).toBe(main);
        }
        expect(h.requests.slice(4).map(item => item.url)).toEqual([
            paths[0], paths[1], paths[2], paths[4], paths[0], paths[1], paths[2], paths[4]
        ]);
    });

    test('failed initial reconciliation releases sharing so the next focus can retry fresh reads', async () => {
        const h = harness(); await flush(); await h.reply(0, 503, { code: 'dashboard_unavailable' });
        for (const delay of [1000, 2000, 4000]) {
            expect(h.status).toBe('loading');
            jest.advanceTimersByTime(delay); await flush();
            await h.reply(h.requests.length - 1, 503, { code: 'dashboard_unavailable' });
        }
        expect(h.status).toBe('unavailable');
        const next = h.requests.length;
        h.window.dispatch('focus'); await flush(); await h.open(state(), 'Recovered after unavailable', next);
        expect(h.status).toBe('ready'); expect(h.requests).toHaveLength(next + 4);
    });

    test('pagehide invalidates a pending chain and overlapping return events share the new tenant checks', async () => {
        const h = harness({ hash: '#services' }); await flush(); await h.reply(0, 200, state());
        const old = h.requests[1];
        h.window.dispatch('pagehide'); h.window.dispatch('focus'); await flush();
        h.event('pageshow', { persisted: true }); await flush();
        expect(old.init.signal.aborted).toBe(true);
        expect(h.requests).toHaveLength(4); expect(h.requests[3].url).toBe('/api/dashboard/session');
        await h.open(state(B, GB), 'Current organisation B', 3);
        old.resolve(response(200, listing())); await flush();
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(1);
        expect(h.elements.dashboardApp.textContent).toContain('Current organisation B');
        expect(h.requests.slice(3).every(item => item.init.method === 'GET')).toBe(true);
    });
});

describe('concurrent mounted authority refresh', () => {
    async function mounted(cyber, value = state()) {
        const h = harness({ cyber, hash: '#services' }); await flush();
        const model = JSON.parse(JSON.stringify(projection()));
        if (cyber) model.modules.find(item => item.key === 'cyber_security').state = 'ready';
        await h.reply(0, 200, value); await h.reply(1, 200, listing()); await h.reply(2, 200, model);
        h.load(0); h.load(1); await flush();
        h.refreshModel = model;
        if (cyber) {
            h.refreshModule = { schemaVersion: 1, context: model.context, generatedAt: model.generatedAt,
                module: model.modules.find(item => item.key === 'cyber_security'), summary: { state: 'empty', attention: [], metrics: [] },
                services: [], admissionGranted: false, providerAccessGranted: false,
                metadata: createNcscQuestionnaireMetadata(), presentationMode: 'editable' };
            await h.reply(3, 200, h.refreshModule);
        }
        await h.reply(cyber ? 4 : 3, 200, value);
        expect(h.status).toBe('ready'); return h;
    }
    function paths(cyber) {
        return ['/api/dashboard/organisations?limit=50', '/api/dashboard/bootstrap',
            ...(cyber ? ['/api/dashboard/modules/cyber_security'] : [])];
    }
    function payload(h, offset) { return offset === 1 ? listing() : offset === 2 ? h.refreshModel : h.refreshModule; }
    async function beginRefresh(h, cyber) {
        const first = h.requests.length;
        h.window.dispatch('focus'); await flush(); await h.reply(first, 200, state());
        expect(h.requests.slice(first + 1).map(item => item.url)).toEqual(paths(cyber));
        expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.elements.dashboardApp.inert).toBe(false);
        return first;
    }
    async function finishRefresh(h, first, cyber) {
        await h.reply(first, 200, state());
        for (let offset = cyber ? 3 : 2; offset > 0; offset--) await h.reply(first + offset, 200, payload(h, offset));
        expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.elements.dashboardApp.inert).toBe(false);
        const final = first + (cyber ? 4 : 3);
        expect(h.requests[final].url).toBe('/api/dashboard/session'); await h.reply(final, 200, state());
        expect(h.status).toBe('ready');
    }
    test('a confirmed return-to-tab refresh moves the footer information time forward', async () => {
        const h = await mounted(false);
        const stamp = () => h.elements.dashboardApp.querySelector('.dashboard-provenance').querySelector('time');
        const before = stamp().dateTime;
        jest.setSystemTime(new Date('2026-09-08T23:50:00.000Z'));
        const first = await beginRefresh(h, false);
        await h.reply(first + 2, 200, payload(h, 2)); await h.reply(first + 1, 200, payload(h, 1));
        expect(stamp().dateTime).toBe(before);
        await h.reply(first + 3, 200, state());
        expect(h.status).toBe('ready');
        expect(stamp().dateTime).toBe('2026-09-08T23:50:00.000Z');
    });
    test.each([false, true])('parallel middle GETs accept reverse completion with Cyber=%s and retain the final witness fence', async cyber => {
        const h = await mounted(cyber), main = h.elements.dashboardApp.querySelector('main');
        const first = await beginRefresh(h, cyber), middleCount = cyber ? 3 : 2;
        expect(h.requests).toHaveLength(first + 1 + middleCount);
        for (let offset = middleCount; offset > 0; offset--) {
            await h.reply(first + offset, 200, payload(h, offset));
            expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.elements.dashboardApp.inert).toBe(false);
            if (offset > 1) expect(h.requests).toHaveLength(first + 1 + middleCount);
        }
        const final = first + 1 + middleCount;
        expect(h.requests[final].url).toBe('/api/dashboard/session');
        for (let index = 0; index < 12; index++) h.window.dispatch('focus'); await flush();
        expect(h.requests).toHaveLength(final + 1);
        await h.reply(final, 200, state());
        expect(h.status).toBe('ready'); expect(h.elements.dashboardApp.querySelector('main')).toBe(main);
        expect(h.requests.slice(first).every(item => item.init.method === 'GET' && !item.init.signal.aborted)).toBe(true);
        for (const item of h.requests.slice(first + 2, final)) expect(item.init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
    });

    test.each([false, true])('Cyber=%s keeps the controlled60ms GET critical path to three witnessed rounds', async cyber => {
        const h = await mounted(cyber), first = h.requests.length, started = Date.now();
        const delayed = (index, value) => {
            expect(h.requests[index]).toBeDefined();
            setTimeout(() => h.requests[index].resolve(response(200, value)), 60);
        };
        h.window.dispatch('focus'); await flush(); delayed(first, state());
        jest.advanceTimersByTime(60); await flush();
        for (let offset = 1; offset <= (cyber ? 3 : 2); offset++) delayed(first + offset, payload(h, offset));
        jest.advanceTimersByTime(60); await flush();
        expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.elements.dashboardApp.inert).toBe(false);
        delayed(first + (cyber ? 4 : 3), state());
        jest.advanceTimersByTime(60); await flush();
        expect(h.status).toBe('ready'); expect(Date.now() - started).toBe(180);
        expect(h.requests.slice(first)).toHaveLength(cyber ? 5 : 4);
        expect(h.requests.slice(first).every(item => item.init.method === 'GET')).toBe(true);
    });

    const failures = [false, true].flatMap(cyber => Array.from({ length: cyber ? 3 : 2 }, (_, index) => index + 1)
        .flatMap(offset => ['success', 'denial'].map(late => [cyber, offset, late])));
    test.each(failures)('Cyber=%s failed middle%s cancels held siblings; late %s cannot affect a completed retry', async (cyber, offset, late) => {
        const h = await mounted(cyber), main = h.elements.dashboardApp.querySelector('main');
        const first = await beginRefresh(h, cyber), held = h.requests.slice(first + 1).filter(item => item !== h.requests[first + offset]);
        await h.reply(first + offset, 503, { code: 'dashboard_unavailable' });
        expect(h.status).toBe('ready'); expect(held.every(item => item.init.signal.aborted)).toBe(true);
        expect(h.elements.dashboardApp.querySelector('main')).toBe(main); expect(h.elements.dashboardApp.hidden).toBe(false);
        const retry = h.requests.length; h.click('dashboardRetry'); await flush(); await finishRefresh(h, retry, cyber);
        const count = h.requests.length, chooser = h.elements.dashboardChoices.textContent;
        for (const item of held) item.resolve(response(late === 'denial' ? 403 : 200,
            late === 'denial' ? { code: 'dashboard_access_denied' } : payload(h, h.requests.indexOf(item) - first)));
        await flush();
        expect(h.status).toBe('ready'); expect(h.requests).toHaveLength(count);
        expect(h.elements.dashboardApp.querySelector('main')).toBe(main); expect(h.elements.dashboardChoices.textContent).toBe(chooser);
        expect(h.mounts[0].destroy).not.toHaveBeenCalled();
    });

    const denials = [false, true].flatMap(cyber => Array.from({ length: cyber ? 3 : 2 }, (_, index) => index + 1)
        .flatMap(offset => [401, 403].map(status => [cyber, offset, status])));
    test.each(denials)('Cyber=%s current middle%s returning%s clears immediately and cancels siblings', async (cyber, offset, status) => {
        const h = await mounted(cyber), first = await beginRefresh(h, cyber);
        const held = h.requests.slice(first + 1).filter(item => item !== h.requests[first + offset]);
        await h.reply(first + offset, status, { code: 'dashboard_access_denied' });
        expect(h.status).toBe(status === 401 ? 'expired' : 'denied');
        expect(h.elements.dashboardApp.children).toHaveLength(0); expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(held.every(item => item.init.signal.aborted)).toBe(true);
        const count = h.requests.length;
        for (const item of held) item.resolve(response(200, payload(h, h.requests.indexOf(item) - first)));
        await flush(); expect(h.requests).toHaveLength(count); expect(h.elements.dashboardApp.children).toHaveLength(0);
    });

    test.each(['pagehide', 'expiry'])('%s closes all parallel reads and stale denial cannot clear a new tenant', async reason => {
        const h = await mounted(true, state(A, GA, { expiresAt: '2026-09-08T23:30:02.000Z' }));
        const first = await beginRefresh(h, true), held = h.requests.slice(first + 1);
        if (reason === 'expiry') { jest.advanceTimersByTime(2000); await flush(); expect(h.status).toBe('expired'); }
        else h.window.dispatch('pagehide');
        expect(held.every(item => item.init.signal.aborted)).toBe(true); expect(h.elements.dashboardApp.children).toHaveLength(0);
        const next = h.requests.length; h.event('pageshow', { persisted: true }); await flush();
        await h.open(state(B, GB), 'New authorised tenant', next);
        for (const item of held) item.resolve(response(403, { code: 'dashboard_access_denied' }));
        await flush(); expect(h.status).toBe('ready'); expect(h.elements.dashboardApp.textContent).toContain('New authorised tenant');
        expect(h.mounts).toHaveLength(2);
    });

    test('a late bootstrap JSON body from a cancelled group cannot replace a successful retry', async () => {
        const h = await mounted(true), first = await beginRefresh(h, true), body = deferred();
        await h.reply(first + 2, 200, null, { json: () => body.promise });
        await h.reply(first + 1, 503, { code: 'dashboard_unavailable' });
        expect(h.status).toBe('ready'); expect(h.requests[first + 2].init.signal.aborted).toBe(true);
        const next = h.requests.length; h.click('dashboardRetry'); await flush(); await finishRefresh(h, next, true);
        body.resolve(projection('Obsolete response')); await flush();
        expect(h.status).toBe('ready'); expect(h.elements.dashboardApp.textContent).not.toContain('Obsolete response');
        expect(h.mounts[0].destroy).not.toHaveBeenCalled();
    });
});

describe('retained non-Cyber focus refresh', () => {
    async function mounted(value = state(), options = {}) {
        const h = harness({ hash: '#services', ...options });
        await flush(); await h.open(value);
        expect(h.status).toBe('ready');
        return h;
    }
    function locked(h) {
        expect(h.elements.dashboardApp.hidden).toBe(false);
        expect(h.elements.dashboardApp.inert).toBe(false);
        expect(h.elements.dashboardChooser.hidden).toBe(false);
        expect(h.mounts[0].destroy).not.toHaveBeenCalled();
    }
    async function finishRefresh(h, first, value = state(), model = projection(), final = value) {
        expect(h.requests[first].url).toBe('/api/dashboard/session');
        await h.reply(first, 200, value);
        expect(h.requests[first + 1].url).toBe('/api/dashboard/organisations?limit=50');
        await h.reply(first + 1, 200, listing());
        expect(h.requests[first + 2].url).toBe('/api/dashboard/bootstrap');
        expect(h.requests[first + 2].init.headers['X-NoFries-Dashboard-Generation']).toBe(value.generation);
        await h.reply(first + 2, 200, model);
        expect(h.requests[first + 3].url).toBe('/api/dashboard/session');
        locked(h);
        await h.reply(first + 3, 200, final);
    }
    // Leave exactly one of the four authority reads pending.
    async function pendingStage(h, stage) {
        const first = h.requests.length;
        h.window.dispatch('focus'); await flush();
        locked(h);
        if (stage === 'session') return first;
        await h.reply(first, 200, state());
        locked(h);
        if (stage === 'directory') return first + 1;
        await h.reply(first + 1, 200, listing());
        locked(h);
        if (stage === 'bootstrap') return first + 2;
        await h.reply(first + 2, 200, projection());
        locked(h);
        expect(h.requests[first + 3].url).toBe('/api/dashboard/session');
        return first + 3;
    }

    test('focus storms coalesce while retaining the genuine route, main and listeners until both session checks pass', async () => {
        const h = await mounted(state(), { hash: '#overview' });
        h.elements.dashboardApp.querySelectorAll('a').find(link => link.href === '#services').click();
        const main = h.elements.dashboardApp.querySelector('main');
        const heading = h.elements.dashboardApp.querySelector('h1');
        const listeners = ['hashchange', 'popstate'].map(name => h.window.listenerCount(name));
        const fresh = state(A, GA, { expiresAt: '2026-09-09T01:30:00.000Z' });
        const later = JSON.parse(JSON.stringify(projection()));
        later.generatedAt = '2026-09-08T23:30:01.000Z';
        for (let index = 0; index < 12; index++) h.window.dispatch('focus');
        await flush(); expect(h.requests).toHaveLength(5); locked(h);
        await h.reply(4, 200, fresh);
        for (let index = 0; index < 12; index++) h.window.dispatch('focus');
        await flush(); expect(h.requests).toHaveLength(7); locked(h);
        await h.reply(5, 200, listing());
        for (let index = 0; index < 12; index++) h.window.dispatch('focus');
        await flush(); expect(h.requests).toHaveLength(7); locked(h);
        await h.reply(6, 200, later);
        for (let index = 0; index < 12; index++) h.window.dispatch('focus');
        await flush(); expect(h.requests).toHaveLength(8); locked(h);
        expect(h.requests[7].url).toBe('/api/dashboard/session');
        await h.reply(7, 200, fresh);
        expect(h.status).toBe('ready');
        expect(h.elements.dashboardApp.hidden).toBe(false);
        expect(h.elements.dashboardApp.inert).toBe(false);
        expect(h.elements.dashboardApp.querySelector('main')).toBe(main);
        expect(h.elements.dashboardApp.querySelector('h1')).toBe(heading);
        expect(heading.textContent).toBe('Services'); expect(h.window.location.hash).toBe('#services');
        expect(h.mounts).toHaveLength(1); expect(h.native).toHaveLength(2);
        expect(['hashchange', 'popstate'].map(name => h.window.listenerCount(name))).toEqual(listeners);
        expect(h.requests.slice(4).map(item => item.url)).toEqual([
            '/api/dashboard/session', '/api/dashboard/organisations?limit=50',
            '/api/dashboard/bootstrap', '/api/dashboard/session'
        ]);
        for (const item of h.requests.slice(4)) {
            expect(item.init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
            expect(item.init).not.toHaveProperty('body');
        }
    });

    test('a fresh directory replaces cross-tab organisation labels without replacing an unchanged mount', async () => {
        const h = await mounted(); const main = h.elements.dashboardApp.querySelector('main');
        h.window.dispatch('focus'); await flush(); await h.reply(4, 200, state());
        const changed = listing([A, C]); changed.bindings[0].organisationLabel = 'Renamed authorised organisation';
        await h.reply(5, 200, changed); await h.reply(6, 200, projection()); locked(h);
        await h.reply(7, 200, state());
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(1);
        expect(h.elements.dashboardApp.querySelector('main')).toBe(main);
        expect(h.elements.dashboardChoices.children.map(item => item.textContent)).toEqual([
            'Renamed authorised organisation', 'Organisation 3'
        ]);
        expect(h.elements.dashboardChoices.textContent).not.toContain('Organisation 2');
        h.elements.dashboardChoices.children[1].click(); await flush();
        expect(JSON.parse(h.requests[8].init.body)).toMatchObject({ bindingId: C, expectedGeneration: GA });
    });

    test.each([
        ['generation', state(), state(A, GB)],
        ['binding', state(), state(B, GA)],
        ['purpose', state(), state(A, GA, { purpose: 'customer' })],
        ['activation capability added', state(), state(A, GA, { activationAvailable: true })],
        ['activation capability removed', state(A, GA, { activationAvailable: true }), state()],
        ['account type', state(A, GA, { purpose: 'customer', accountType: 'company' }), state(A, GA, { purpose: 'customer', accountType: 'consultant' })],
        ['client setup capability added', state(A, GA, { purpose: 'customer', accountType: 'consultant' }), state(A, GA, { purpose: 'customer', accountType: 'consultant', clientSetupAvailable: true })],
        ['client setup capability removed', state(A, GA, { purpose: 'customer', accountType: 'consultant', clientSetupAvailable: true }), state(A, GA, { purpose: 'customer', accountType: 'consultant' })]
    ])('changed %s starts full reconciliation rather than revealing the retained mount', async (_name, initial, fresh) => {
        const h = await mounted(initial); h.window.dispatch('focus'); await flush(); locked(h);
        await h.reply(4, 200, fresh);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.elements.dashboardApp.hidden).toBe(true); expect(h.status).toBe('loading');
        expect(h.requests[5].url).toBe('/api/dashboard/session');
        expect(h.requests.every(item => item.init.method === 'GET')).toBe(true);
    });

    test.each([
        ['organisation', model => { model.context.organisationId = 'another-authorised-organisation'; }],
        ['display name', model => { model.context.displayName = 'Renamed current organisation'; }],
        ['audience', model => { model.audience = 'Executive / board'; }],
        ['subscription', model => { model.subscription = 'Score'; }],
        ['module permission removed', model => { model.modules = model.modules.filter(item => item.key !== 'it_optimisation'); }],
        ['module disabled', model => { model.modules.find(item => item.key === 'it_optimisation').state = 'disabled'; }],
        ['service state', model => { model.services[0].state = 'disabled'; }],
        ['summary state', model => { model.summary.state = 'stale'; }],
        ['attention display', model => { model.summary.attention[0].title = 'New current action'; }],
        ['metric display', model => { model.summary.metrics[0].value = '65%'; }]
    ])('changed validated %s display contract clears the old mount and starts full reconciliation', async (_name, change) => {
        const h = await mounted(); const index = await pendingStage(h, 'bootstrap');
        const model = JSON.parse(JSON.stringify(projection())); change(model);
        // Keep this a valid server projection so the case proves comparison,
        // rather than merely proving that invalid input is rejected.
        expect(() => shell.validate(model)).not.toThrow();
        await h.reply(index, 200, model);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.elements.dashboardApp.hidden).toBe(true); expect(h.status).toBe('loading');
        expect(h.requests[index + 1].url).toBe('/api/dashboard/session');
    });

    test.each([
        ['invalid organisation', model => { model.context.organisationId = ''; }],
        ['duplicate module', model => { model.modules.push({ ...model.modules[0] }); }],
        ['invalid summary', model => { model.summary.metrics[0].asAt = 'invalid'; }],
        ['admission claim', model => { model.admissionGranted = true; }],
        ['provider access claim', model => { model.providerAccessGranted = true; }]
    ])('invalid refresh %s fails closed and cannot reveal a previously valid mount', async (_name, change) => {
        const h = await mounted(); const index = await pendingStage(h, 'bootstrap');
        const model = JSON.parse(JSON.stringify(projection())); change(model);
        await h.reply(index, 200, model);
        expect(h.status).toBe('unavailable'); expect(h.elements.dashboardApp.hidden).toBe(true);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.requests).toHaveLength(index + 1);
    });

    test.each([
        ['generation', state(A, GB)], ['binding', state(B, GA)],
        ['purpose', state(A, GA, { purpose: 'customer' })]
    ])('changed final-session %s cannot reveal the matching earlier projection', async (_name, final) => {
        const h = await mounted(); const index = await pendingStage(h, 'final session');
        await h.reply(index, 200, final);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.elements.dashboardApp.hidden).toBe(true); expect(h.status).toBe('loading');
        expect(h.requests[index + 1].url).toBe('/api/dashboard/session');
    });

    test.each([
        ['401', 401, { code: 'authentication_required' }, 'expired'],
        ['403', 403, { code: 'dashboard_access_denied' }, 'denied'],
        ['expired value', 200, state(A, GA, { expiresAt: NOW }), 'expired']
    ])('final-session %s clears the retained mount after matching earlier reads', async (_name, status, value, expected) => {
        const h = await mounted(); const index = await pendingStage(h, 'final session');
        await h.reply(index, status, value);
        expect(h.status).toBe(expected); expect(h.elements.dashboardApp.hidden).toBe(true);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        expect(h.requests).toHaveLength(index + 1);
    });

    test.each(['session', 'directory', 'bootstrap', 'final session'].flatMap(stage =>
        ['network', '503', 'timeout'].map(outcome => [stage, outcome])))
        ('%s %s retains its unexpired view until an explicit fresh retry', async (stage, outcome) => {
            const h = await mounted(); const main = h.elements.dashboardApp.querySelector('main');
            const index = await pendingStage(h, stage);
            if (outcome === 'network') { h.requests[index].reject(new Error('synthetic network failure')); await flush(); }
            else if (outcome === '503') await h.reply(index, 503, { code: 'dashboard_unavailable' });
            else { jest.advanceTimersByTime(12000); await flush(); }
            expect(h.status).toBe('ready'); locked(h);
            expect(h.elements.dashboardStatus.textContent).toContain('Could not refresh access');
            const count = h.requests.length;
            expect(h.requests).toHaveLength(count);
            h.click('dashboardRetry'); await flush();
            await finishRefresh(h, count);
            expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(1);
            expect(h.elements.dashboardApp.querySelector('main')).toBe(main);
            expect(h.elements.dashboardApp.hidden).toBe(false); expect(h.elements.dashboardApp.inert).toBe(false);
            expect(h.requests.every(item => item.init.method === 'GET')).toBe(true);
        });

    test('a focus after an outage performs fresh reads and can reuse only after the final session check', async () => {
        const h = await mounted(); h.window.dispatch('focus'); await flush();
        await h.reply(4, 503, { code: 'dashboard_unavailable' }); locked(h);
        h.window.dispatch('focus'); await flush(); await finishRefresh(h, 5);
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(1);
    });

    test('local expiry clears a retained mount and a late successful read cannot extend its expired authority', async () => {
        const h = await mounted(state(A, GA, { expiresAt: '2026-09-08T23:30:02.000Z' }));
        h.window.dispatch('focus'); await flush(); const old = h.requests[4]; locked(h);
        jest.advanceTimersByTime(2000); await flush();
        expect(h.status).toBe('expired'); expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        old.resolve(response(200, state())); await flush();
        expect(h.status).toBe('expired'); expect(h.requests).toHaveLength(5);
        expect(h.elements.dashboardApp.hidden).toBe(true);
    });

    test('only completed fresh checks replace the old expiry timer with the server-confirmed expiry', async () => {
        const h = await mounted(state(A, GA, { expiresAt: '2026-09-08T23:30:02.000Z' }));
        const renewed = state(A, GA, { expiresAt: '2026-09-08T23:30:05.000Z' });
        h.window.dispatch('focus'); await flush(); await finishRefresh(h, 4, renewed);
        jest.advanceTimersByTime(2000); await flush();
        expect(h.status).toBe('ready'); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        jest.advanceTimersByTime(3000); await flush();
        expect(h.status).toBe('expired'); expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
    });

    test('JSON arriving after a refresh deadline cannot unlock content or replace the current retry', async () => {
        const h = await mounted(); const index = await pendingStage(h, 'final session');
        const body = deferred(); await h.reply(index, 200, null, { json: () => body.promise });
        jest.advanceTimersByTime(12000); await flush(); expect(h.status).toBe('ready'); locked(h);
        h.click('dashboardRetry'); await flush(); const retry = h.requests.length - 1;
        body.resolve(state(B, GB)); await flush(); locked(h);
        expect(h.requests).toHaveLength(retry + 1);
        await finishRefresh(h, retry);
        expect(h.status).toBe('ready'); expect(h.mounts).toHaveLength(1);
    });

    test.each(['bootstrap', 'final session'].flatMap(stage => ['success', 'error'].map(outcome => [stage, outcome])))
        ('late %s %s after pagehide cannot affect the newer BFCache-return mount', async (stage, outcome) => {
            const h = await mounted(); const index = await pendingStage(h, stage); const old = h.requests[index];
            h.window.dispatch('pagehide');
            expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
            expect(h.elements.dashboardApp.children).toHaveLength(0);
            h.event('pageshow', { persisted: true }); await flush(); const first = h.requests.length - 1;
            expect(h.requests[first].url).toBe('/api/dashboard/session');
            await h.open(state(B, GB), 'Fresh organisation after cached return', first);
            const main = h.elements.dashboardApp.querySelector('main'), focus = h.document.activeElement;
            if (outcome === 'error') old.reject(new Error('obsolete response'));
            else old.resolve(response(200, stage === 'bootstrap' ? projection('Obsolete organisation') : state()));
            await flush();
            expect(h.status).toBe('ready'); expect(h.elements.dashboardApp.hidden).toBe(false);
            expect(h.elements.dashboardApp.inert).toBe(false);
            expect(h.elements.dashboardApp.querySelector('main')).toBe(main);
            expect(h.document.activeElement).toBe(focus); expect(h.mounts).toHaveLength(2);
            expect(h.mounts[1].destroy).not.toHaveBeenCalled();
            expect(h.elements.dashboardApp.textContent).toContain('Fresh organisation after cached return');
            expect(h.elements.dashboardApp.textContent).not.toContain('Obsolete organisation');
        });

    test.each(['selection', 'logout'])('focus storms during pending %s never retry its mutation automatically', async kind => {
        const h = await mounted();
        if (kind === 'selection') h.elements.dashboardChoices.children[1].click();
        else h.click('dashboardSignOut');
        await flush(); const original = h.requests[4]; expect(original.init.method).toBe('POST');
        for (let index = 0; index < 12; index++) h.window.dispatch('focus');
        await flush(); expect(h.requests).toHaveLength(5);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        original.resolve(response(200, kind === 'selection'
            ? { schemaVersion: 1, generation: GB, selectedBindingId: B }
            : { schemaVersion: 1, loggedOut: true }));
        await flush(); expect(h.requests).toHaveLength(5);
        expect(h.window.location.assign).not.toHaveBeenCalled();
        h.click('dashboardRetry'); await flush();
        expect(h.requests[5].url).toBe(original.url);
        expect(h.requests[5].init.body).toBe(original.init.body);
    });
});

describe('consultant directory refresh pagination', () => {
    const portfolioId = number => '20000000-0000-4000-8000-' + number.toString(16).padStart(12, '0');
    const portfolioRow = number => ({ bindingId: portfolioId(number), organisationLabel: 'Portfolio organisation ' + number });
    const portfolioRows = Array.from({ length: 105 }, (_, index) => portfolioRow((index + 1) * 2));
    const account = extra => state(null, GA, { purpose: 'customer', accountType: 'consultant', ...extra });
    const page = (rows, nextAfterBindingId = null) => ({ schemaVersion: 1, bindings: rows, nextAfterBindingId });
    const pages = (rows = portfolioRows, hasMore = false) => [
        page(rows.slice(0, 50), rows[49].bindingId),
        page(rows.slice(50, 100), rows[99].bindingId),
        page(rows.slice(100), hasMore ? rows[rows.length - 1].bindingId : null)
    ];
    const readyChoices = h => h.elements.dashboardChoices.children.filter(node => node.tagName === 'BUTTON');
    const labels = h => readyChoices(h).map(node => node.textContent);
    const savedClients = { csrfToken: 'c'.repeat(43), state: { status: 'clients', remaining: 2,
        clients: [{ requestId: portfolioId(999), organisationName: 'Retained saved setup', status: 'pending' }] } };

    async function loadedPortfolio(options = {}) {
        const value = account(options.account), loadedPages = pages(portfolioRows, options.hasMore);
        const h = harness({ hash: '#organisations' }); await flush();
        await h.reply(0, 200, value);
        for (let index = 0; index < loadedPages.length; index++) {
            if (index) { h.click('dashboardMore'); await flush(); }
            const next = h.requests.length - 1;
            expect(h.requests[next].url).toBe('/api/dashboard/organisations?limit=50' +
                (index ? '&afterBindingId=' + loadedPages[index - 1].nextAfterBindingId : ''));
            await h.reply(next, 200, loadedPages[index]);
            if (value.clientSetupAvailable) {
                expect(h.requests[h.requests.length - 1].url).toBe('/api/customer-signup/clients');
                await h.reply(h.requests.length - 1, 200, savedClients);
            }
        }
        expect(h.status).toBe('selection'); expect(readyChoices(h)).toHaveLength(105);
        return { h, value, loadedPages };
    }
    async function startRefresh(h, value) {
        h.event('focus'); await flush();
        const first = h.requests.length - 1;
        expect(h.requests[first].url).toBe('/api/dashboard/session');
        await h.reply(first, 200, value);
        return first;
    }
    async function refreshedPages(h, freshPages, first) {
        for (let index = 0; index < freshPages.length; index++) {
            expect(h.requests[first + index].url).toBe('/api/dashboard/organisations?limit=50' +
                (index ? '&afterBindingId=' + freshPages[index - 1].nextAfterBindingId : ''));
            await h.reply(first + index, 200, freshPages[index]);
        }
        const witness = first + freshPages.length;
        expect(h.requests[witness].url).toBe('/api/dashboard/session');
        return witness;
    }

    test('refreshes all three explicitly loaded pages and stages 105 rows until the final session witness', async () => {
        const { h, value, loadedPages } = await loadedPortfolio();
        const original = readyChoices(h), focused = original[104]; focused.focus();
        const first = await startRefresh(h, value);
        for (let index = 0; index < loadedPages.length; index++) {
            expect(h.requests[first + 1 + index].url).toBe('/api/dashboard/organisations?limit=50' +
                (index ? '&afterBindingId=' + loadedPages[index - 1].nextAfterBindingId : ''));
            await h.reply(first + 1 + index, 200, loadedPages[index]);
            expect(readyChoices(h).length).toBe(original.length);
            expect(readyChoices(h).every((node, position) => node === original[position])).toBe(true);
            expect(h.document.activeElement).toBe(focused);
        }
        expect(h.requests[first + 4].url).toBe('/api/dashboard/session');
        await h.reply(first + 4, 200, value);
        expect(labels(h)).toEqual(portfolioRows.map(row => row.organisationLabel));
        expect(readyChoices(h).every((node, position) => node === original[position])).toBe(true);
        expect(h.document.activeElement).toBe(focused);
        expect(h.elements.dashboardMore.hidden).toBe(true);
        expect(h.requests.slice(first).filter(request => request.url.startsWith('/api/dashboard/organisations'))).toHaveLength(3);
        expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
    });

    test('follows fresh page cursors after insertion and deletion instead of replaying old page boundaries', async () => {
        const { h, value, loadedPages } = await loadedPortfolio();
        const updated = [portfolioRow(1), ...portfolioRows.filter(row => row.bindingId !== portfolioId(140))];
        updated[80] = { ...updated[80], organisationLabel: 'Renamed authorised organisation' };
        const freshPages = pages(updated), before = labels(h);
        expect(freshPages[0].nextAfterBindingId).not.toBe(loadedPages[0].nextAfterBindingId);
        const first = await startRefresh(h, value);
        const witness = await refreshedPages(h, freshPages, first + 1);
        expect(labels(h)).toEqual(before);
        await h.reply(witness, 200, value);
        expect(labels(h)).toEqual(updated.map(row => row.organisationLabel));
        expect(labels(h)).not.toContain('Portfolio organisation 140');
        expect(h.elements.dashboardMore.hidden).toBe(true);
    });

    test('stops at an early end and remembers the smaller loaded page count for the next focus', async () => {
        const { h, value } = await loadedPortfolio();
        const shortened = page([portfolioRow(2)]);
        let first = await startRefresh(h, value);
        let witness = await refreshedPages(h, [shortened], first + 1);
        await h.reply(witness, 200, value);
        expect(labels(h)).toEqual(['Portfolio organisation 2']);
        expect(h.elements.dashboardMore.hidden).toBe(true);
        const newlyExtended = page([portfolioRow(2)], portfolioId(2));
        first = await startRefresh(h, value);
        witness = await refreshedPages(h, [newlyExtended], first + 1);
        await h.reply(witness, 200, value);
        expect(h.requests).toHaveLength(witness + 1);
        expect(labels(h)).toEqual(['Portfolio organisation 2']);
        expect(h.elements.dashboardMore.hidden).toBe(false);
    });

    test('never speculatively requests a fourth page and coalesces focus through later pages and the witness', async () => {
        const { h, value, loadedPages } = await loadedPortfolio({ hasMore: true });
        const first = await startRefresh(h, value);
        for (let index = 0; index < loadedPages.length; index++) {
            for (let focus = 0; focus < 20; focus++) h.event('focus');
            await flush(); expect(h.requests).toHaveLength(first + 2 + index);
            await h.reply(first + 1 + index, 200, loadedPages[index]);
        }
        for (let focus = 0; focus < 20; focus++) h.event('focus');
        await flush(); expect(h.requests).toHaveLength(first + 5);
        expect(h.requests[first + 4].url).toBe('/api/dashboard/session');
        await h.reply(first + 4, 200, value);
        expect(h.requests).toHaveLength(first + 5); expect(readyChoices(h)).toHaveLength(105);
        expect(h.elements.dashboardMore.hidden).toBe(false);
    });

    test.each([2, 3].flatMap(laterPage => [401, 403, 'malformed'].map(outcome => [laterPage, outcome])))
        ('a page %s %s result clears every old label without starting a later read', async (laterPage, outcome) => {
            const { h, value, loadedPages } = await loadedPortfolio();
            const first = await startRefresh(h, value);
            for (let index = 0; index < laterPage - 1; index++) await h.reply(first + 1 + index, 200, loadedPages[index]);
            const failed = first + laterPage;
            expect(h.requests[failed].url).toContain('/api/dashboard/organisations?limit=50&afterBindingId=');
            if (outcome === 'malformed') await h.reply(failed, 200, page([portfolioRows[0]]));
            else await h.reply(failed, outcome, { code: 'dashboard_binding_denied' });
            expect(h.status).toBe(outcome === 401 ? 'expired' : outcome === 403 ? 'denied' : 'unavailable');
            expect(h.elements.dashboardChoices.children).toHaveLength(0);
            expect(h.requests).toHaveLength(failed + 1);
            expect(h.requests.every(request => request.init.method === 'GET')).toBe(true);
        });

    test.each([2, 3])('page %s outage retains the complete old list and retry refreshes the same loaded horizon', async laterPage => {
        const { h, value, loadedPages } = await loadedPortfolio();
        const before = labels(h), first = await startRefresh(h, value);
        for (let index = 0; index < laterPage - 1; index++) await h.reply(first + 1 + index, 200, loadedPages[index]);
        await h.reply(first + laterPage, 503, { code: 'dashboard_unavailable' });
        expect(h.status).toBe('selection'); expect(labels(h)).toEqual(before);
        expect(h.elements.dashboardRetry.hidden).toBe(false);
        expect(h.requests).toHaveLength(first + laterPage + 1);
        h.click('dashboardRetry'); await flush();
        const retry = h.requests.length - 1;
        expect(h.requests[retry].url).toBe('/api/dashboard/session'); await h.reply(retry, 200, value);
        const witness = await refreshedPages(h, loadedPages, retry + 1);
        expect(labels(h)).toEqual(before); await h.reply(witness, 200, value);
        expect(labels(h)).toEqual(before); expect(h.elements.dashboardRetry.hidden).toBe(true);
    });

    test('selection during a slow second page aborts refresh and late data cannot restore the old list', async () => {
        const { h, value, loadedPages } = await loadedPortfolio();
        const choice = readyChoices(h)[104], first = await startRefresh(h, value);
        await h.reply(first + 1, 200, loadedPages[0]);
        const held = h.requests[first + 2];
        expect(held.url).toContain('&afterBindingId='); choice.click(); await flush();
        expect(held.init.signal.aborted).toBe(true);
        const selection = h.requests.length - 1;
        expect(h.requests[selection].url).toBe('/api/dashboard/selection');
        expect(JSON.parse(h.requests[selection].init.body)).toMatchObject({ bindingId: portfolioRows[104].bindingId, expectedGeneration: GA });
        await h.reply(selection, 403, { code: 'dashboard_binding_denied' });
        held.resolve(response(200, loadedPages[1])); await flush();
        expect(h.status).toBe('denied'); expect(h.elements.dashboardChoices.children).toHaveLength(0);
        expect(h.requests).toHaveLength(selection + 1);
    });

    test('the original expiry aborts a slow later page and late success cannot extend authority', async () => {
        const { h, value, loadedPages } = await loadedPortfolio({ account: { expiresAt: '2026-09-08T23:30:02.000Z' } });
        const first = await startRefresh(h, value); await h.reply(first + 1, 200, loadedPages[0]);
        const held = h.requests[first + 2]; expect(held.url).toContain('&afterBindingId=');
        jest.advanceTimersByTime(2000); await flush();
        expect(held.init.signal.aborted).toBe(true); expect(h.status).toBe('expired');
        held.resolve(response(200, loadedPages[1])); await flush();
        expect(h.status).toBe('expired'); expect(h.elements.dashboardChoices.children).toHaveLength(0);
        expect(h.requests).toHaveLength(first + 3);
    });

    test('a changed final session discards all staged pages and starts a fresh authority cycle', async () => {
        const { h, value, loadedPages } = await loadedPortfolio();
        const published = [], originalReplace = h.elements.dashboardChoices.replaceChildren;
        h.elements.dashboardChoices.replaceChildren = function (...nodes) {
            published.push(nodes.filter(node => node.tagName === 'BUTTON').map(node => node.textContent));
            return originalReplace.apply(this, nodes);
        };
        const staged = loadedPages.map(entry => page(entry.bindings.map(row =>
            ({ ...row, organisationLabel: 'Staged ' + row.organisationLabel })), entry.nextAfterBindingId));
        const first = await startRefresh(h, value);
        const witness = await refreshedPages(h, staged, first + 1);
        expect(published).toHaveLength(0);
        const changed = state(null, GB, { purpose: 'customer', accountType: 'consultant' });
        await h.reply(witness, 200, changed);
        expect(h.status).toBe('loading'); expect(readyChoices(h)).toHaveLength(0);
        expect(published.every(rows => rows.length === 0)).toBe(true);
        expect(h.requests[witness + 1].url).toBe('/api/dashboard/session');
        await h.reply(witness + 1, 200, changed);
        await h.reply(witness + 2, 200, page([portfolioRow(500)]));
        expect(labels(h)).toEqual(['Portfolio organisation 500']);
        expect(published.flat().some(label => label.startsWith('Staged '))).toBe(false);
    });

    test.each(['pending action', 'unsaved form'])('all loaded pages refresh while retaining the same %s and focus', async focusedTarget => {
        const { h, value, loadedPages } = await loadedPortfolio({ account: { clientSetupAvailable: true } });
        const section = h.document.getElementById('clientSetupControls');
        const savedRow = h.elements.dashboardChoices.querySelector('.client-workspace-row');
        const savedAction = savedRow.querySelector('button');
        let form = null, focused = savedAction;
        if (focusedTarget === 'unsaved form') {
            section.querySelectorAll('button').find(button => button.textContent === 'Add organisation').click();
            form = section.querySelector('form'); focused = form.querySelector('input'); focused.value = 'Retained draft organisation';
        }
        focused.focus(); const first = await startRefresh(h, value);
        const refreshed = loadedPages.map((entry, index) => index ? entry : page(entry.bindings.map((row, rowIndex) =>
            rowIndex ? row : { ...row, organisationLabel: 'Renamed own consultancy' }), entry.nextAfterBindingId));
        const witness = await refreshedPages(h, refreshed, first + 1);
        expect(readyChoices(h)).toHaveLength(105); expect(h.document.activeElement).toBe(focused);
        await h.reply(witness, 200, value);
        expect(readyChoices(h)).toHaveLength(105);
        expect(h.document.getElementById('clientSetupControls')).toBe(section);
        expect(h.elements.dashboardChoices.querySelector('.client-workspace-row')).toBe(savedRow);
        expect(savedRow.querySelector('button')).toBe(savedAction); expect(h.document.activeElement).toBe(focused);
        if (form) { expect(section.querySelector('form')).toBe(form); expect(focused.value).toBe('Retained draft organisation'); }
        expect(labels(h)[0]).toBe('Renamed own consultancy');
        expect(h.requests.slice(first).every(request => request.init.method === 'GET')).toBe(true);
    });
});

describe('More keyboard continuation', () => {
    const binding = number => '30000000-0000-4000-8000-' + String(number).padStart(12, '0');
    const rows = Array.from({ length: 105 }, (_, index) => ({ bindingId: binding(index + 1), organisationLabel: 'Keyboard organisation ' + (index + 1) }));
    const account = extra => state(null, GA, { purpose: 'customer', accountType: 'consultant', ...extra });
    const page = (bindings, nextAfterBindingId = null) => ({ schemaVersion: 1, bindings, nextAfterBindingId });
    const ready = h => h.elements.dashboardChoices.children.filter(node => node.tagName === 'BUTTON');
    async function initial(extra) {
        const h = harness({ hash: '#organisations' }); await flush();
        await h.reply(0, 200, account(extra)); await h.reply(1, 200, page(rows.slice(0, 50), binding(50)));
        expect(h.status).toBe('selection'); expect(ready(h)).toHaveLength(50);
        h.headingFocus = jest.spyOn(h.elements.dashboardHeading, 'focus');
        return h;
    }
    async function more(h, focused = true) {
        if (focused) h.elements.dashboardMore.focus();
        h.headingFocus.mockClear();
        const index = h.requests.length; h.click('dashboardMore'); await flush();
        expect(h.requests[index].url).toMatch(/^\/api\/dashboard\/organisations\?limit=50&afterBindingId=/);
        return index;
    }
    // The shared minimal DOM does not synthesize bubbling native focus events.
    // Deliver those events explicitly here; the independent browser probe owns
    // actual Tab/Space order and focus loss when More becomes hidden.
    function focused(h, target) {
        target.focus(); h.event('focusin', { type: 'focusin', target });
    }

    test.each(['retained control', 'automatic body fallback'])('continues directly at rows51 and101 without H1 double focus (%s)', async fallback => {
        const h = await initial();
        expect(h.document.activeElement === h.elements.dashboardHeading).toBe(true);
        let next = await more(h);
        if (fallback === 'automatic body fallback') focused(h, h.document.body);
        await h.reply(next, 200, page(rows.slice(50, 100), binding(100)));
        expect(ready(h)).toHaveLength(100); expect(h.document.activeElement === ready(h)[50]).toBe(true);
        expect(h.document.activeElement.getAttribute('data-binding-id')).toBe(binding(51));
        expect(h.headingFocus).not.toHaveBeenCalled();
        expect(h.window.listenerCount('focusin')).toBe(0);
        next = await more(h);
        if (fallback === 'automatic body fallback') focused(h, h.document.body);
        await h.reply(next, 200, page(rows.slice(100)));
        expect(ready(h)).toHaveLength(105); expect(h.document.activeElement === ready(h)[100]).toBe(true);
        expect(h.document.activeElement.getAttribute('data-binding-id')).toBe(binding(101));
        expect(h.elements.dashboardMore.hidden).toBe(true); expect(h.headingFocus).not.toHaveBeenCalled();
    });
    test('respects native focus movement to another control during the pending page', async () => {
        const h = await initial(), index = await more(h);
        focused(h, h.elements.dashboardSkipLink);
        await h.reply(index, 200, page(rows.slice(50, 100), binding(100)));
        expect(ready(h)).toHaveLength(100); expect(h.document.activeElement === h.elements.dashboardSkipLink).toBe(true);
        expect(h.headingFocus).not.toHaveBeenCalled();
    });
    test('latches deliberate focus movement even when focus subsequently returns to the body', async () => {
        const h = await initial(), index = await more(h);
        focused(h, h.elements.dashboardSkipLink); focused(h, h.document.body);
        await h.reply(index, 200, page(rows.slice(50, 100), binding(100)));
        expect(h.document.activeElement === h.document.body).toBe(true); expect(h.headingFocus).not.toHaveBeenCalled();
    });
    test.each(['pointerdown', 'keydown', 'blur'])('respects %s while More is pending even without a new focus target', async type => {
        const h = await initial(), index = await more(h);
        focused(h, h.document.body);
        h.event(type, { type, key: 'Tab', target: h.document.body });
        await h.reply(index, 200, page(rows.slice(50, 100), binding(100)));
        expect(h.document.activeElement === h.document.body).toBe(true); expect(h.headingFocus).not.toHaveBeenCalled();
        expect(h.window.listenerCount(type)).toBe(0);
    });
    test('does not invent focus ownership for a programmatic More activation', async () => {
        const h = await initial(); focused(h, h.elements.dashboardSkipLink);
        const index = await more(h, false);
        await h.reply(index, 200, page(rows.slice(50, 100), binding(100)));
        expect(h.document.activeElement === h.elements.dashboardSkipLink).toBe(true); expect(h.headingFocus).not.toHaveBeenCalled();
    });
    test('uses the last retained ready row when the final page is empty and More becomes hidden', async () => {
        const h = await initial(), index = await more(h); focused(h, h.document.body);
        await h.reply(index, 200, page([]));
        expect(ready(h)).toHaveLength(50); expect(h.elements.dashboardMore.hidden).toBe(true);
        expect(h.document.activeElement === ready(h)[49]).toBe(true); expect(h.headingFocus).not.toHaveBeenCalled();
    });
    test('a disposed cycle removes focus listeners and a late page cannot move current focus', async () => {
        const h = await initial(), index = await more(h);
        h.event('pagehide'); await flush(); focused(h, h.elements.dashboardSignIn);
        expect(h.window.listenerCount('focusin')).toBe(0); expect(h.requests[index].init.signal.aborted).toBe(true);
        await h.reply(index, 200, page(rows.slice(50, 100), binding(100)));
        expect(ready(h)).toHaveLength(0); expect(h.document.activeElement === h.elements.dashboardSignIn).toBe(true);
        expect(h.headingFocus).not.toHaveBeenCalled();
    });
    test('a replacement cycle wins over a stale More response and retains ordinary entry heading focus', async () => {
        const h = await initial(), index = await more(h);
        h.event('focus'); await flush();
        expect(h.requests[index].init.signal.aborted).toBe(true);
        await h.reply(index + 1, 200, account()); await h.reply(index + 2, 200, page(rows.slice(0, 50), binding(50)));
        expect(h.status).toBe('selection'); expect(h.document.activeElement === h.elements.dashboardHeading).toBe(true);
        const headingCalls = h.headingFocus.mock.calls.length;
        await h.reply(index, 200, page(rows.slice(50, 100), binding(100)));
        expect(ready(h)).toHaveLength(50); expect(h.headingFocus).toHaveBeenCalledTimes(headingCalls);
        expect(h.document.activeElement === h.elements.dashboardHeading).toBe(true);
    });
    test.each([[401, 'expired'], [403, 'denied'], [503, 'unavailable']])('page status%s preserves the %s heading focus', async (status, expected) => {
        const h = await initial(), index = await more(h); focused(h, h.elements.dashboardSkipLink);
        await h.reply(index, status, { code: 'synthetic_page_failure' });
        expect(h.status).toBe(expected); expect(ready(h)).toHaveLength(0);
        expect(h.document.activeElement === h.elements.dashboardHeading).toBe(true); expect(h.headingFocus).toHaveBeenCalledTimes(1);
        expect(h.window.listenerCount('focusin')).toBe(0);
    });
    test('a request timeout keeps the error heading and a late valid page cannot focus a row', async () => {
        const h = await initial(), index = await more(h);
        jest.advanceTimersByTime(12000); await flush();
        expect(h.status).toBe('unavailable'); expect(h.document.activeElement === h.elements.dashboardHeading).toBe(true);
        await h.reply(index, 200, page(rows.slice(50, 100), binding(100)));
        expect(ready(h)).toHaveLength(0); expect(h.document.activeElement === h.elements.dashboardHeading).toBe(true);
        expect(h.headingFocus).toHaveBeenCalledTimes(1);
    });
    test.each(['expiry timer', 'clock advanced before timer'])('original session expiry prevents a late focus handoff (%s)', async mode => {
        const h = await initial({ expiresAt: '2026-09-08T23:30:02.000Z' }), index = await more(h);
        if (mode === 'expiry timer') jest.advanceTimersByTime(2000);
        else jest.setSystemTime(new Date('2026-09-08T23:30:02.000Z'));
        await flush(); await h.reply(index, 200, page(rows.slice(50, 100), binding(100)));
        expect(h.status).toBe('expired'); expect(ready(h)).toHaveLength(0);
        expect(h.document.activeElement === h.elements.dashboardHeading).toBe(true); expect(h.headingFocus).toHaveBeenCalledTimes(1);
    });
    test('an invalid page retains ordinary unavailable heading focus', async () => {
        const h = await initial(), index = await more(h);
        await h.reply(index, 200, page([rows[49]]));
        expect(h.status).toBe('unavailable'); expect(ready(h)).toHaveLength(0);
        expect(h.document.activeElement === h.elements.dashboardHeading).toBe(true); expect(h.headingFocus).toHaveBeenCalledTimes(1);
    });
});

describe('Consultant paging view', () => {
    const binding = number => '40000000-0000-4000-8000-' + number.toString(16).padStart(12, '0');
    const rows = Array.from({ length: 100 }, (_, index) => ({ bindingId: binding(index + 1), organisationLabel: 'Workspace ' + (index + 1) }));
    const page = (bindings, nextAfterBindingId = null) => ({ schemaVersion: 1, bindings, nextAfterBindingId });
    const account = extra => state(A, GA, { purpose: 'customer', accountType: 'consultant', ...extra });
    const readyRows = h => h.elements.dashboardChoices.children.filter(node => node.tagName === 'BUTTON');
    const button = (h, label) => h.elements.dashboardApp.querySelectorAll('button').find(node => node.textContent === label);

    async function mounted(hash = '#overview', value = account()) {
        const h = harness({ hash, cyber: hash === '#cyber-security' }); await flush();
        await h.reply(0, 200, value); await h.reply(1, 200, page(rows.slice(0, 50), binding(50)));
        const model = JSON.parse(JSON.stringify(projection()));
        if (hash === '#cyber-security') model.modules.find(item => item.key === 'cyber_security').state = 'ready';
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
        let witness = 3;
        if (hash === '#cyber-security') {
            await h.reply(3, 200, { schemaVersion: 1, context: model.context, generatedAt: model.generatedAt,
                module: model.modules.find(item => item.key === 'cyber_security'), summary: { state: 'empty', attention: [], metrics: [] },
                services: [], admissionGranted: false, providerAccessGranted: false,
                metadata: createNcscQuestionnaireMetadata(), presentationMode: 'editable' });
            witness = 4;
        }
        await h.reply(witness, 200, value);
        if (hash === '#cyber-security') await h.reply(5, 200, { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null },
            { headers: { get: () => 'application/json; charset=utf-8' }, text: async () => JSON.stringify({ schemaVersion: 1, assessments: [], nextAfterAssessmentId: null }) });
        expect(h.status).toBe('ready'); expect(readyRows(h)).toHaveLength(50);
        return { h, value };
    }
    async function expanded(h) {
        const first = h.requests.length;
        h.elements.dashboardMore.focus(); h.click('dashboardMore'); await flush();
        expect(h.requests[first].url).toBe('/api/dashboard/organisations?limit=50&afterBindingId=' + binding(50));
        await h.reply(first, 200, page(rows.slice(50)));
        expect(h.status).toBe('selection'); expect(readyRows(h)).toHaveLength(100);
        expect(h.mounts[0].destroy).toHaveBeenCalledTimes(1);
        return first;
    }
    function editScope(h) {
        button(h, 'Change scope').click();
        const input = h.elements.dashboardApp.querySelector('textarea'); input.value = 'Synthetic retained scope';
        for (const callback of input.events.input) callback();
        return input;
    }

    test.each(['#overview', '#cyber-security'])('mounted %s More adopts the list route and quietly refreshes both loaded pages', async hash => {
        const { h, value } = await mounted(hash); await expanded(h);
        expect(String(h.window.location.hash)).toMatch(/#organisations$/);
        expect(h.document.activeElement === readyRows(h)[50]).toBe(true);
        const retained = readyRows(h), focused = retained[80]; focused.focus();
        const first = h.requests.length; h.event('focus'); await flush();
        expect(h.status).toBe('selection'); expect(readyRows(h).every((node, index) => node === retained[index])).toBe(true);
        expect(h.requests[first].url).toBe('/api/dashboard/session'); await h.reply(first, 200, value);
        expect(h.requests[first + 1].url).toBe('/api/dashboard/organisations?limit=50');
        await h.reply(first + 1, 200, page(rows.slice(0, 50), binding(50)));
        expect(h.requests[first + 2].url).toBe('/api/dashboard/organisations?limit=50&afterBindingId=' + binding(50));
        await h.reply(first + 2, 200, page(rows.slice(50)));
        expect(h.requests[first + 3].url).toBe('/api/dashboard/session');
        expect(h.status).toBe('selection'); expect(h.document.activeElement === focused).toBe(true);
        await h.reply(first + 3, 200, value);
        expect(h.requests.slice(first).map(item => item.url)).toEqual(['/api/dashboard/session',
            '/api/dashboard/organisations?limit=50', '/api/dashboard/organisations?limit=50&afterBindingId=' + binding(50), '/api/dashboard/session']);
        expect(h.status).toBe('selection'); expect(readyRows(h)).toHaveLength(100);
        expect(h.document.activeElement === focused).toBe(true); expect(h.mounts).toHaveLength(1);
        expect(String(h.window.location.hash)).toMatch(/#organisations$/);

        const selection = h.requests.length; readyRows(h)[80].click(); await flush();
        expect(h.requests[selection].url).toBe('/api/dashboard/selection');
        expect(JSON.parse(h.requests[selection].init.body).bindingId).toBe(binding(81));
        await h.reply(selection, 200, { schemaVersion: 1, generation: GB, selectedBindingId: binding(81) });
        await h.reply(selection + 1, 200, state(binding(81), GB, { purpose: 'customer', accountType: 'consultant' }));
        expect(h.window.location.hash).toBe('#overview');
        expect(h.requests.slice(selection + 2).some(item => item.url === '/api/dashboard/bootstrap')).toBe(true);
    });

    test('operator paging retains its existing dashboard route', async () => {
        const { h } = await mounted('#overview', state()); await expanded(h);
        expect(h.window.location.hash).toBe('#overview');
    });
    test('Company dashboard retains its own workspace controls and route', async () => {
        const { h } = await mounted('#overview', state(A, GA, { purpose: 'customer', accountType: 'company' }));
        expect(h.window.location.hash).toBe('#overview');
        expect(h.document.getElementById('consultantPortfolioControls')).toBeNull();
        expect(h.elements.dashboardMessage.textContent).toBe('View your organisation’s saved assessment and next actions.');
        expect(h.document.getElementById('clientSetupControls')).toBeNull();
    });
    test.each(['Stay here', 'cancel'])('%s preserves the Cyber route, draft and mounted dashboard before More', async choice => {
        const { h } = await mounted('#cyber-security'); const draft = editScope(h), count = h.requests.length;
        h.click('dashboardMore'); await flush();
        expect(h.elements.dashboardApp.querySelector('dialog')).not.toBeNull();
        if (choice === 'Stay here') button(h, choice).click();
        else for (const callback of h.elements.dashboardApp.querySelector('dialog').events.cancel) callback({ preventDefault() {} });
        await flush();
        expect(h.window.location.hash).toBe('#cyber-security'); expect(h.requests).toHaveLength(count);
        expect(h.status).toBe('ready'); expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        expect(h.elements.dashboardApp.querySelector('textarea') === draft).toBe(true);
        expect(draft.value).toBe('Synthetic retained scope');
    });
    test('accepted Cyber discard changes the route only when the guarded navigation commits', async () => {
        const { h } = await mounted('#cyber-security'); editScope(h); const first = h.requests.length;
        h.click('dashboardMore'); await flush(); expect(h.window.location.hash).toBe('#cyber-security');
        h.elements.dashboardMore.focus(); button(h, 'Discard unsent changes').click(); await flush();
        expect(String(h.window.location.hash)).toMatch(/#organisations$/);
        await h.reply(first, 200, page(rows.slice(50)));
        expect(h.status).toBe('selection'); expect(readyRows(h)).toHaveLength(100);
        expect(h.document.activeElement === readyRows(h)[50]).toBe(true);
    });
    test('a stale accepted leave callback cannot change the route or issue a directory request', async () => {
        const { h } = await mounted('#cyber-security'); let accept;
        jest.spyOn(h.mounts[0].controller, 'requestLeave').mockImplementation(commit => { accept = commit; return Promise.resolve(false); });
        const count = h.requests.length; h.click('dashboardMore'); await flush();
        expect(typeof accept).toBe('function'); h.event('pagehide'); accept(); await flush();
        expect(h.window.location.hash).toBe('#cyber-security'); expect(h.requests).toHaveLength(count);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
    });
    test.each([401, 403])('More %s denial still clears the list and focuses the ordinary error heading', async status => {
        const { h } = await mounted(); const first = h.requests.length;
        h.click('dashboardMore'); await flush(); await h.reply(first, status, { code: 'dashboard_access_denied' });
        expect(h.status).toBe(status === 401 ? 'expired' : 'denied'); expect(readyRows(h)).toHaveLength(0);
        expect(h.document.activeElement === h.elements.dashboardHeading).toBe(true); expect(h.requests).toHaveLength(first + 1);
    });
    test('original expiry clears a pending mounted-to-list transition and ignores its late response', async () => {
        const { h } = await mounted('#overview', account({ expiresAt: '2026-09-08T23:30:02.000Z' }));
        const first = h.requests.length; h.click('dashboardMore'); await flush();
        jest.advanceTimersByTime(2000); await flush(); await h.reply(first, 200, page(rows.slice(50)));
        expect(h.status).toBe('expired'); expect(readyRows(h)).toHaveLength(0);
        expect(h.document.activeElement === h.elements.dashboardHeading).toBe(true); expect(h.requests).toHaveLength(first + 1);
    });
});

describe('Overview Actions card', () => {
    async function ready(h, improvement = true) {
        await flush(); await h.reply(0, 200, state()); await h.reply(1, 200, listing());
        const model = JSON.parse(JSON.stringify(projection()));
        model.modules.find(item => item.key === 'cyber_security').state = 'ready';
        if (improvement) model.modules.find(item => item.key === 'improvement_plan').state = 'ready';
        await h.reply(2, 200, model); h.load(0); h.load(1); await flush();
        await h.reply(3, 200, { schemaVersion: 1, context: model.context, generatedAt: model.generatedAt,
            module: model.modules.find(item => item.key === 'cyber_security'), summary: { state: 'empty', attention: [], metrics: [] },
            services: [], admissionGranted: false, providerAccessGranted: false, metadata: createNcscQuestionnaireMetadata(), presentationMode: 'editable' });
        await h.reply(4, 200, state());
        return model;
    }
    const at = (h, pattern) => h.requests.findIndex(item => pattern.test(item.url));
    const card = h => { const card = h.elements.dashboardApp.querySelector('.overview-priorities'); return card?.hidden ? null : card; };
    const empty = { schemaVersion: 1, assessments: [], nextAfterAssessmentId: null };
    const plans = model => ({ schemaVersion: 1, scope: { tenantId: fixture().scope.tenantId, organisationId: model.context.organisationId },
        asOf: NOW, plans: [{ planId: 'plan-a', planRevision: 2 }], nextAfterPlanId: null });
    const list = { schemaVersion: 1, asOf: NOW, actions: [
        { actionId: 'a1', status: 'open', dueDate: '2026-09-01', isOverdue: true, ownerSubjectKey: null, ownerLabel: 'Synthetic owner',
            rationale: { suggestedAction: 'Synthetic overdue action' } },
        { actionId: 'a2', status: 'open', dueDate: '2026-09-10', isOverdue: false, ownerSubjectKey: null,
            rationale: { suggestedAction: 'Synthetic upcoming action' } }] };
    test('reads plans in parallel with the assessment list through the selected generation and renders the card', async () => {
        const h = harness({ cyber: true, picture: true, improvement: true, hash: '#overview' }), model = await ready(h);
        const assessments = at(h, /^\/api\/dashboard\/ncsc\/assessments/), index = at(h, /^\/api\/dashboard\/improvement\/plans\?limit=5$/);
        expect(assessments).toBeGreaterThan(4); expect(index).toBeGreaterThan(4);
        expect(h.requests).toHaveLength(7);
        expect(h.requests[index].init.headers['X-NoFries-Dashboard-Generation']).toBe(GA);
        await h.reply(index, 200, plans(model));
        const read = at(h, /^\/api\/dashboard\/improvement\/list\?planId=plan-a$/);
        expect(read).toBe(7); expect(h.requests[read].init.method).toBe('GET');
        await h.reply(read, 200, list);
        expect(card(h).textContent).toMatch(/Do these next.*Synthetic overdue action.*Owner: Synthetic owner.*Due 1 Sept 2026.*Synthetic upcoming action.*Open the plan/s);
        await h.reply(assessments, 200, empty, { text: async () => JSON.stringify(empty) });
        expect(h.elements.dashboardApp.textContent).toContain('No checks started yet');
        expect(card(h)).not.toBeNull();
        expect(h.requests.every(item => item.init.method === 'GET')).toBe(true);
        h.window.dispatch('pagehide');
    });
    // #1551 item 9: with no check yet, the card leads with the start button whatever the plan read did.
    test.each([[503, null], [403, null], [200, 503], [200, 403]])('plans %s / list %s leaves only the start button and Overview intact', async (first, second) => {
        const h = harness({ cyber: true, picture: true, improvement: true, hash: '#overview' }), model = await ready(h);
        const index = at(h, /improvement\/plans/);
        await h.reply(index, first, first === 200 ? plans(model) : { code: 'improvement_list_unavailable' });
        if (second !== null) await h.reply(at(h, /improvement\/list/), second, { code: 'improvement_list_unavailable' });
        await h.reply(at(h, /ncsc\/assessments/), 200, empty, { text: async () => JSON.stringify(empty) });
        expect(card(h).querySelector('.picture-start-check').textContent).toBe('Start your free check');
        expect(card(h).querySelectorAll('li')).toHaveLength(0);
        expect(h.status).toBe('ready');
        expect(h.elements.dashboardApp.textContent).toContain('No checks started yet');
        expect(h.mounts[0].destroy).not.toHaveBeenCalled();
        h.window.dispatch('pagehide');
    });
    test.each([['valid', true], ['invalid', false]])('Actions card lists with a %s body move the footer information time only when accepted', async (_, valid) => {
        const h = harness({ cyber: true, picture: true, improvement: true, hash: '#overview' }), model = await ready(h);
        const stamp = () => h.elements.dashboardApp.querySelector('.dashboard-provenance').querySelector('time');
        const before = stamp().dateTime;
        jest.setSystemTime(new Date('2026-09-08T23:51:00.000Z'));
        await h.reply(at(h, /improvement\/plans/), 200, plans(model));
        expect(stamp().dateTime).toBe(before);
        await h.reply(at(h, /improvement\/list/), 200, valid ? list : { schemaVersion: 1, asOf: NOW });
        expect(stamp().dateTime).toBe(valid ? '2026-09-08T23:51:00.000Z' : before);
        h.window.dispatch('pagehide');
    });
    // #889: an "Assign to me" action reads "Owner: You" on Overview, resolved through the plan editor like the Plan.
    test.each([[200, 'You'], [503, 'someone in your organisation']])('a member assignment with editor %s shows Owner: %s', async (status, owner) => {
        const h = harness({ cyber: true, picture: true, improvement: true, hash: '#overview' }), model = await ready(h);
        const me = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
        await h.reply(at(h, /improvement\/plans/), 200, plans(model));
        const mine = { ...list, scope: { planId: 'plan-a', tenantId: 't', organisationId: model.context.organisationId }, planRevision: 2,
            actions: [{ ...list.actions[1], ownerSubjectKey: me }] };
        await h.reply(at(h, /improvement\/list/), 200, mine);
        const editor = at(h, /^\/api\/dashboard\/improvement\/editor\?planId=plan-a$/);
        expect(editor).toBeGreaterThan(0); expect(h.requests[editor].init.method).toBe('GET');
        await h.reply(editor, status, status === 200 ? { schemaVersion: 1, ownerChoices: [{ subjectKey: me, label: 'Assign to me' }] } : { code: 'improvement_editor_unavailable' });
        await h.reply(at(h, /ncsc\/assessments/), 200, empty, { text: async () => JSON.stringify(empty) });
        expect(card(h).textContent).toContain('Synthetic upcoming action');
        expect(card(h).textContent).toContain('Owner: ' + owner);
        expect(card(h).textContent).not.toContain('a dashboard user');
        h.window.dispatch('pagehide');
    });
    test('no member assignment, no editor read', async () => {
        const h = harness({ cyber: true, picture: true, improvement: true, hash: '#overview' }), model = await ready(h);
        await h.reply(at(h, /improvement\/plans/), 200, plans(model));
        await h.reply(at(h, /improvement\/list/), 200, { ...list, scope: { planId: 'plan-a', tenantId: 't', organisationId: model.context.organisationId }, planRevision: 2 });
        expect(at(h, /improvement\/editor/)).toBe(-1);
        h.window.dispatch('pagehide');
    });
    test('a named action opens that saved action in the improvement plan', async () => {
        const h = harness({ cyber: true, picture: true, improvement: true, hash: '#overview' }), model = await ready(h);
        await h.reply(at(h, /improvement\/plans/), 200, plans(model));
        await h.reply(at(h, /improvement\/list/), 200, { ...list, scope: { planId: 'plan-a', tenantId: 't', organisationId: model.context.organisationId }, planRevision: 2 });
        await h.reply(at(h, /ncsc\/assessments/), 200, empty, { text: async () => JSON.stringify(empty) });
        const link = [...card(h).querySelectorAll('a')].find(item => item.textContent === 'Synthetic overdue action');
        expect(link).toBeDefined();
        link.click(); await flush();
        expect(h.window.location.hash).toBe('#improvement-plan');
        expect(h.improvementMounts).toHaveLength(1);
        expect(h.improvementMounts[0].input.initialTarget).toEqual({ planId: 'plan-a', actionId: 'a1', planRevision: 2 });
        h.window.dispatch('pagehide');
    });
    test('with improvement actions off, Overview makes no improvement reads and shows no card', async () => {
        const h = harness({ cyber: true, picture: true, improvement: true, hash: '#overview' }); await ready(h, false);
        expect(h.requests).toHaveLength(6);
        expect(h.requests.some(item => item.url.includes('/improvement/'))).toBe(false);
        await h.reply(5, 200, empty, { text: async () => JSON.stringify(empty) });
        expect(card(h)).toBeNull();
        expect(h.elements.dashboardApp.textContent).toContain('No checks started yet');
        h.window.dispatch('pagehide');
    });
});

test.each([[{ external: true }, '#cyber-security', '#cyber-security'], [{ external: true }, '#not-a-route', undefined],
    [{}, '#cyber-security', undefined]])('a signed-out dashboard remembers only a listed customer page for sign-in (%j %s)', async (options, hash, saved) => {
    // Round 2: after signing out and back in, Alex landed on Overview, not the assessment he left.
    const storage = new Map();
    const h = harness({ ...options, hash });
    h.window.sessionStorage = { setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) ?? null,
        removeItem: key => storage.delete(key) };
    await flush();
    await h.reply(0, 401, { code: 'dashboard_session_required' });
    expect(h.status).toBe('unauthenticated');
    const value = storage.get('nofries-return-route');
    if (saved === undefined) expect(value).toBeUndefined();
    else { const parsed = JSON.parse(value); expect(Object.keys(parsed).sort()).toEqual(['at', 'route']); expect(parsed.route).toBe(saved); }
});

test.each([['external', '/login?provider=external&intent=create', false], ['staff', null, true]])(
    'a signed-out %s visitor to /dashboard is offered account creation only on customer entry', async (provider, href, hidden) => {
        // Round 2: typing /dashboard while signed out showed only "Please sign in".
        const h = harness(provider === 'external' ? { external: true } : {}); await flush();
        await h.reply(0, 401, { code: 'dashboard_session_required' });
        expect(h.status).toBe('unauthenticated');
        expect(h.elements.dashboardCreateAccount.hidden).toBe(hidden);
        if (href) expect(h.elements.dashboardCreateAccountLink.href).toBe(href);
        expect(ENTRY_HTML).toContain('New here? <a id="dashboardCreateAccountLink" href="/login?intent=create">Create an account</a>');
    });

test('dashboard startup shows one steady progress message instead of changing stages', () => {
    // Round 2: "Checking your sign-in…", "Preparing your dashboard…" and
    // "Confirming your access…" over 6 to 16 seconds read as separate waits.
    for (const stage of ['Checking your sign-in…', 'Loading your organisation…', 'Preparing your dashboard…', 'Confirming your access…']) {
        expect(SOURCE).not.toContain("'" + stage + "'");
    }
    expect(SOURCE).toContain("const OPENING_MESSAGE = 'Getting your dashboard ready. This can take up to 20 seconds.';");
    expect(SOURCE.match(/loadingStage\(cycle, OPENING_MESSAGE, OPENING_DETAIL\)/g)).toHaveLength(2);
    expect(SOURCE.match(/sessionForReconcile\(cycle, OPENING_MESSAGE, OPENING_DETAIL\)/g)).toHaveLength(2);
});

test('#1551 the first open shows the opening screen, a signed-in switch to Organisations shows one small line', async () => {
    const h = harness({ accountMenu: true }); await flush();
    expect(h.elements.dashboardMessage.textContent).toBe('Getting your dashboard ready. This can take up to 20 seconds.');
    expect(h.document.body.dataset.dashboardLoading).toBeUndefined();
    const selected = state(A, GA, { purpose: 'customer', accountType: 'consultant' });
    await h.open(selected, 'First client');
    expect(h.status).toBe('ready');
    const first = h.requests.length;
    h.elements.dashboardStatusPanel.querySelector('.consultant-navigation').querySelector('button').click(); await flush();
    const line = () => [h.elements.dashboardHeading, h.elements.dashboardMessage, h.elements.dashboardStatus].map(node => node.textContent);
    expect(h.status).toBe('loading');
    expect(line()).toEqual(['Organisations', 'Loading…', '']);
    expect(h.document.body.dataset.dashboardLoading).toBe('inline');
    // The session is still read again before the list; the small line stays.
    expect(h.requests[first].url).toBe('/api/dashboard/session');
    await h.reply(first, 200, selected);
    expect(line()).toEqual(['Organisations', 'Loading…', '']);
    expect(h.elements.dashboardApp.hidden).toBe(true);
    await h.reply(first + 1, 200, listing());
    expect(h.status).toBe('selection');
    expect(h.document.body.dataset.dashboardLoading).toBeUndefined();
});

test('#1551 the small loading line has its own compact style', () => {
    const css = fs.readFileSync(path.join(__dirname, '../home.css'), 'utf8');
    expect(css).toMatch(/body\[data-dashboard-loading="inline"\] #dashboardEntry #dashboardStatusPanel \{[^}]*padding: 0;/);
    expect(SOURCE).toContain("const INLINE_MESSAGE = 'Loading…';");
});

describe('#653 an unfinished sign-up is offered its set-up form, not an access refusal', () => {
    const SETUP = '/api/external-customer-signup/state';
    const pending = status => ({ state: { status }, csrfToken: 'x'.repeat(43) });
    test.each(['setup_details', 'resume_setup', 'continue_authentication', 'terms', 'resume_acceptance', 'pending_preparation'])(
        'a denied first read with sign-up state %s shows Finish setting up', async status => {
            const h = harness({ external: true }); await flush();
            await h.reply(0, 403, { code: 'dashboard_access_denied' });
            expect(h.status).toBe('denied');
            expect(h.requests).toHaveLength(2);
            expect(h.requests[1].url).toBe(SETUP);
            expect(h.requests[1].init.method).toBe('GET');
            expect(h.requests[1].init.body).toBeUndefined();
            await h.reply(1, 200, pending(status));
            expect(h.status).toBe('setup');
            expect(h.elements.dashboardHeading.textContent).toBe('Finish setting up your account');
            expect(h.elements.dashboardSignIn.hidden).toBe(false);
            expect(h.elements.dashboardSignIn.textContent).toBe('Finish setting up');
            expect(h.elements.dashboardSignIn.href).toBe('/signup?provider=external');
            expect(h.elements.dashboardRetry.hidden).toBe(true);
            const other = h.document.getElementById('dashboardSetupSwitch');
            expect(other.hidden).toBe(false);
            expect(other.textContent).toBe('Use a different email');
            expect(other.href).toBe('/api/external-customer-auth/login?account=choose');
            expect(h.elements.dashboardApp.children).toHaveLength(0);
        });
    test.each([
        ['an existing account', 200, pending('continue_to_dashboard')],
        ['a read-only set-up', 200, pending('setup_read_only')],
        ['no account', 200, pending('create_account')],
        ['a waiting admission', 200, pending('pending_admission')],
        ['an unknown status', 200, pending('anything_else')],
        ['a malformed body', 200, { status: 'setup_details' }],
        ['a sign-in refusal', 401, { code: 'signup_signin_required' }],
        ['a service failure', 503, { code: 'signup_unavailable' }]
    ])('%s keeps the access refusal', async (_name, status, body) => {
        const h = harness({ external: true }); await flush();
        await h.reply(0, 403, { code: 'dashboard_access_denied' });
        await h.reply(1, status, body);
        expect(h.status).toBe('denied');
        expect(h.elements.dashboardHeading.textContent).toBe('Dashboard access is unavailable');
        expect(h.elements.dashboardSignIn.href).toBe('/login?provider=external');
        expect(h.document.getElementById('dashboardSetupSwitch')).toBeNull();
    });
    // The pages nofries.nz actually serves are built with provider "auto"
    // (scripts/build-static.js). #777 only handled "external", so it never ran there.
    test.each([[{ provider: 'auto' }, 'dashboard'], [{ provider: 'auto', gateway: true }, 'home page']])(
        'the public site\'s %j page (%s) offers Finish setting up', async options => {
            const h = harness(options); await flush();
            await h.reply(0, 403, { code: 'dashboard_access_denied' });
            expect(h.requests).toHaveLength(2);
            expect(h.requests[1].url).toBe(SETUP);
            await h.reply(1, 200, pending('setup_details'));
            expect(h.status).toBe('setup');
            expect(h.elements.dashboardHeading.textContent).toBe('Finish setting up your account');
            expect(h.elements.dashboardStatusPanel.hidden).toBe(false);
            expect(h.elements.dashboardSignIn.href).toBe('/signup?provider=external');
            expect(h.elements.dashboardSignIn.textContent).toBe('Finish setting up');
            expect(h.document.getElementById('dashboardSetupSwitch').hidden).toBe(false);
        });
    test('the built public pages carry the provider this fix handles', () => {
        const build = require('node:fs').readFileSync(require('node:path').join(__dirname, '../scripts/build-static.js'), 'utf8');
        expect(build.match(/customerTransport: '([a-z]+)'/g)).toEqual(["customerTransport: 'auto'", "customerTransport: 'auto'"]);
        const loader = require('node:fs').readFileSync(require('node:path').join(__dirname, '../js/dashboard-loader.js'), 'utf8');
        expect(loader).toContain("const setupResumeEntry = externalCustomer || customerProvider === 'auto';");
    });
    test('a refusal of the first initialise, after the session read asks for one, is offered set-up too', async () => {
        const h = harness({ provider: 'auto' }); await flush();
        await h.reply(0, 409, { code: 'dashboard_initialization_required' });
        const last = h.requests.length - 1;
        expect(h.requests[last].init.method).toBe('POST');
        await h.reply(last, 403, { code: 'dashboard_access_denied' });
        expect(h.status).toBe('denied');
        const probe = h.requests.length - 1;
        expect(h.requests[probe].url).toBe(SETUP);
        await h.reply(probe, 200, pending('setup_details'));
        expect(h.status).toBe('setup');
    });
    test('staff and legacy sign-ins never ask the sign-up service', async () => {
        for (const options of [{}, { provider: 'staff' }, { provider: 'legacy' }, { provider: undefined }]) {
            const h = harness(options); await flush();
            await h.reply(0, 403, { code: 'dashboard_access_denied' });
            expect(h.status).toBe('denied'); expect(h.requests).toHaveLength(1);
        }
    });
    test('a refusal after a dashboard session was open is not treated as set-up', async () => {
        const h = harness({ external: true }); await flush();
        await h.reply(0, 200, state(null, GA, { purpose: 'customer', accountType: 'company' }));
        const before = h.requests.length;
        expect(before).toBeGreaterThan(1);
        await h.reply(before - 1, 403, { code: 'dashboard_access_denied' });
        expect(h.status).toBe('denied');
        expect(h.requests.slice(before).some(item => item.url === SETUP)).toBe(false);
    });
    test('leaving the set-up state restores the ordinary sign-in button', async () => {
        const h = harness({ external: true }); await flush();
        await h.reply(0, 403, { code: 'dashboard_access_denied' });
        await h.reply(1, 200, pending('setup_details'));
        expect(h.status).toBe('setup');
        for (const name of ['focus', 'pageshow']) { h.event(name, { persisted: true }); await flush(); }
        const next = h.requests.length - 1;
        expect(next).toBeGreaterThan(1);
        expect(h.requests[next].url).toBe('/api/dashboard/session');
        await h.reply(next, 401, { code: 'dashboard_authentication_required' });
        expect(h.status).toBe('unauthenticated');
        expect(h.elements.dashboardSignIn.href).toBe('/login?provider=external');
        expect(h.elements.dashboardSignIn.textContent).not.toBe('Finish setting up');
        expect(h.document.getElementById('dashboardSetupSwitch').hidden).toBe(true);
    });
});

test('#1287 the Microsoft 365 return is read once, removed from the address bar, and opens Evidence', () => {
    const fragment = '#microsoft-365=' + encodeURIComponent(new URLSearchParams({ state: 'a'.repeat(20) + '.' + 'b'.repeat(43), code: 'c'.repeat(40) }).toString());
    const h = harness({ hash: fragment });
    expect(h.window.location.hash).toBe('#evidence');
    expect(JSON.stringify(h.window.location)).not.toContain('c'.repeat(40));
});

// #1566: a staff sign-in in another tab of the same browser replaces this
// tab's customer sign-in. Say so instead of showing staff controls.
describe('customer tab after a staff sign-in in the same browser', () => {
    const customer = () => state(A, GA, { purpose: 'customer', accountType: 'company' });
    function expectSwitched(h) {
        expect(h.status).toBe('switched');
        expect(h.elements.dashboardHeading.textContent).toBe('You were signed out of this dashboard');
        expect(h.elements.dashboardMessage.textContent).toContain('signed in to No Fries staff tools in this browser');
        expect(h.elements.dashboardSignIn.hidden).toBe(false);
        expect(h.elements.dashboardSignIn.textContent).toBe('Sign in again');
        expect(h.elements.dashboardSignIn.href).toBe('/login?provider=external');
        expect(h.elements.dashboardSignOut.hidden).toBe(true);
        expect(h.elements.dashboardRetry.hidden).toBe(true);
        expect(h.elements.dashboardApp.children).toHaveLength(0);
        expect(h.document.getElementById('customerActivationControls')).toBeNull();
        expect(h.elements.dashboardChoices.children).toHaveLength(0);
    }
    test('a staff session read after a customer session shows the switched message', async () => {
        const h = harness({ external: true }); await flush(); await h.open(customer());
        h.event('pageshow', { persisted: true }); await flush();
        expect(h.requests[4].url).toBe('/api/dashboard/session');
        await h.reply(4, 200, state(A, GA, { activationAvailable: true }));
        expectSwitched(h);
    });
    test('a refusal followed by a staff session read shows the switched message', async () => {
        const h = harness({ external: true }); await flush(); await h.open(customer());
        h.event('pageshow', { persisted: true }); await flush();
        await h.reply(4, 403, { code: 'dashboard_access_denied' });
        expect(h.status).toBe('denied');
        expect(h.requests[5].url).toBe('/api/dashboard/session');
        await h.reply(5, 200, state(null, GA));
        expectSwitched(h);
    });
    test('a refusal while the customer session is still current stays a refusal', async () => {
        const h = harness({ external: true }); await flush(); await h.open(customer());
        h.event('pageshow', { persisted: true }); await flush();
        await h.reply(4, 403, { code: 'dashboard_access_denied' });
        await h.reply(5, 200, customer());
        expect(h.status).toBe('denied');
    });
    test('the staff page keeps its staff session', async () => {
        const h = harness(); await flush(); await h.open();
        expect(h.status).toBe('ready');
    });
    test('a first staff session on a customer page is not called a switch', async () => {
        const h = harness({ external: true }); await flush(); await h.open();
        expect(h.status).not.toBe('switched');
    });
});
