'use strict';

const fs = require('fs');
const { createDom } = require('./fixtures/dashboardDom');
const { fixture } = require('./fixtures/paidResults');
const { createIso27001FrameworkProfile } = require('../api/shared/assessmentEngine/iso27001FrameworkProfile');
const results = require('../api/shared/protectedAssets/paidResults');
const grid = require('../api/shared/protectedAssets/paidCategoryGrid');
const { protectedDashboardApplication } = require('../api/shared/protectedDashboardApplication');
const { packagedAsset } = require('../api/shared/paidRendererAssets');
const registry = require('../api/shared/protectedAssets/dashboardRegistry');

function mount(iso, settings = {}) {
    const dom = createDom(), data = iso ? fixture(true, createIso27001FrameworkProfile()) : fixture(false);
    const options = { ...data, results, session: { liveAssessmentAvailable: true }, isCurrent: () => true, ...settings };
    const handle = grid.mount(dom.root, options);
    return { ...dom, data, options, handle };
}
test.each([[false, 6], [true, 11]])('ISO=%s renders %i existing group values, then opens only the requested group', (iso, count) => {
    const ui = mount(iso), cards = ui.root.querySelectorAll('article'), selected = ui.data.publication.domains[1];
    expect(cards).toHaveLength(count);
    expect(cards.map(card => card.querySelector('strong').textContent)).toEqual(results.groups(ui.data.record, ui.data.publication).map(group => group.readiness));
    const opener = cards[1].querySelector('button'); opener.click();
    const questions = ui.data.publication.questions.filter(q => ui.data.publication.controls.find(c => c.id === q.controlId).domainId === selected.id);
    const rows = ui.root.querySelectorAll('details');
    expect(rows).toHaveLength(questions.length);
    expect(rows[0].querySelector('summary').textContent).toContain(questions[0].controlId);
    expect(ui.root.querySelectorAll('input')).toHaveLength(0);
    ui.root.querySelectorAll('button').find(button => button.textContent === 'Back to categories').click();
    expect(ui.root.querySelectorAll('details')).toHaveLength(0);
    expect(ui.document.activeElement).toBe(opener);
    ui.handle.destroy(); expect(ui.root.children).toHaveLength(0);
});
test.each([false, 'true', undefined])('capability %p does not read or render the publication', flag => {
    const reader = { groups: jest.fn() };
    const ui = mount(false, { session: { liveAssessmentAvailable: flag }, results: reader });
    expect(ui.root.children).toHaveLength(0); expect(reader.groups).not.toHaveBeenCalled();
});
test('an expired selection cannot open its old panel; profile mismatch fails before display', () => {
    let authorised = true;
    const ui = mount(true, { isCurrent: () => authorised }); authorised = false;
    ui.root.querySelector('button').click(); expect(ui.root.children).toHaveLength(0);
    const { root } = createDom(), other = fixture(false);
    expect(() => grid.mount(root, { ...ui.options, isCurrent: () => true, record: other.record })).toThrow('paid_results_unavailable');
    expect(root.children).toHaveLength(0);
});
test('the panel stays out of free assets and the three pinned paid renderers retain their reviewed bytes', () => {
    expect(protectedDashboardApplication()).not.toContain('NoFriesPaidCategoryGrid');
    expect(fs.readFileSync('js/dashboard-loader.js', 'utf8')).not.toContain('NoFriesPaidCategoryGrid');
    for (const ref of registry.paidFrameworks) for (const name of ['collection', 'questionnaire', 'results']) {
        const asset = registry.rendererAsset(ref, name);
        expect(packagedAsset({ ref, name, integrity: asset.integrity }).status).toBe(200);
    }
});

describe('paid answer edits', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    function edit() {
        let id = 0;
        const host = { editable: true, live: jest.fn(() => true), newId: () => 'new-' + ++id, request: jest.fn() };
        const ui = mount(false, { host });
        ui.root.querySelector('button').click();
        const select = ui.root.querySelectorAll('select')[1];
        select.value = 'yes';
        for (const listener of select.events.change) listener();
        const source = ui.data.record.assessment;
        const done = async (_path, packet) => ({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: decodeURIComponent(_path.split('/')[2]),
            assessment: { ...source, assessmentId: packet.assessmentId, responses: source.responses.map(row =>
                packet.payload.responses.find(newRow => newRow.itemId === row.itemId) || row) } });
        return { ...ui, host, source, done };
    }
    test('idle save sends the nested payload and close flush reuses an uncertain packet', async () => {
        const { root, host, source, done } = edit();
        host.request.mockRejectedValueOnce({ status: 503 }).mockImplementation(done);
        await jest.advanceTimersByTimeAsync(2999); expect(host.request).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(host.request.mock.calls[0]).toEqual(['/assessments/' + source.assessmentId + '/amend', {
            assessmentId: 'new-1', idempotencyKey: 'new-2', expectedRevision: source.revision,
            payload: { responses: [{ itemId: source.responses[1].itemId, optionId: 'yes', rationale: null }] }
        }]);
        root.querySelectorAll('button').find(b => b.textContent === 'Retry save').click();
        await jest.advanceTimersByTimeAsync(0);
        expect(host.request.mock.calls[1]).toEqual(host.request.mock.calls[0]);
        expect(root.textContent).toContain('Changes saved.');
    });
    test('leaving saves pending answers first and is refused while they are unsaved', async () => {
        const { handle, host, done } = edit();
        expect(typeof handle.requestLeave).toBe('function');
        host.request.mockRejectedValueOnce({ status: 503 });
        await expect(handle.requestLeave()).resolves.toBe(false);
        expect(host.request).toHaveBeenCalledTimes(1);
        host.request.mockImplementation(done);
        await expect(handle.requestLeave()).resolves.toBe(true);
        expect(host.request.mock.calls[1]).toEqual(host.request.mock.calls[0]);
        await expect(handle.requestLeave()).resolves.toBe(true);
        expect(host.request).toHaveBeenCalledTimes(2);
    });
    test('idle acknowledgement keeps the expanded editor and its focused field mounted', async () => {
        const { root, document, host, done } = edit();
        const row = root.querySelectorAll('details')[1], select = row.querySelector('select');
        row.open = true; select.focus(); host.request.mockImplementation(done);
        await jest.advanceTimersByTimeAsync(3000);
        expect(root.querySelectorAll('details')[1]).toBe(row);
        expect(row.open).toBe(true);
        expect(document.activeElement).toBe(select);
        expect(root.contains(select)).toBe(true);
        expect(row.querySelector('summary').textContent).toMatch(/Yes$/);
    });
    test.each(['a', '界', '"'])('17 full rationales stay within the serialized byte budget (%s)', async character => {
        let sequence = 0, head;
        const host = { editable: true, live: () => true, newId: () => 'new-' + ++sequence,
            request: jest.fn(async (path, packet) => {
                expect(path).toBe('/assessments/' + head.assessmentId + '/amend');
                expect(packet.expectedRevision).toBe(head.revision);
                expect(Buffer.byteLength(JSON.stringify(packet))).toBeLessThanOrEqual(48 * 1024);
                const source = head.assessmentId;
                head = { ...head, assessmentId: packet.assessmentId, revision: head.revision + 1, submission: { ...head.submission, revision: head.revision + 1 },
                    responses: head.responses.map(row => packet.payload.responses.find(edit => edit.itemId === row.itemId) || row) };
                return { schemaVersion: 1, supersedesAssessmentId: source, action: 'amend', assessment: head };
            }) };
        const ui = mount(true, { host }); head = ui.data.record.assessment;
        ui.root.querySelectorAll('article')[7].querySelector('button').click();
        const rows = ui.root.querySelectorAll('details').slice(0, 17);
        expect(rows).toHaveLength(17);
        for (const row of rows) {
            const select = row.querySelector('select'), reason = row.querySelector('textarea');
            select.value = 'not_applicable';
            for (const fn of select.events.change) fn();
            reason.value = character.repeat(4000);
            for (const fn of reason.events.input) fn();
            await jest.advanceTimersByTimeAsync(0);
        }
        expect(host.request).toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(3000);
        expect(head.responses.filter(row => row.rationale?.text === character.repeat(4000))).toHaveLength(17);
        if (character === 'a') expect(host.request).toHaveBeenCalledTimes(2);
    });
    test.each([400, 413])('overlong rationale stays local and a definitive %i leaves the batch correctable', async status => {
        const { root, host, done } = edit();
        const row = root.querySelectorAll('details')[1], select = row.querySelector('select'), reason = row.querySelector('textarea');
        expect(reason.maxLength).toBe(4000);
        select.value = 'not_applicable';
        for (const fn of select.events.change) fn();
        reason.value = 'a'.repeat(4001);
        for (const fn of reason.events.input) fn();
        await jest.advanceTimersByTimeAsync(3000); expect(host.request).not.toHaveBeenCalled();
        host.request.mockRejectedValueOnce({ status }).mockImplementation(done);
        reason.value = 'b'.repeat(4000);
        for (const fn of reason.events.input) fn();
        await jest.advanceTimersByTimeAsync(3000);
        expect(reason.disabled).toBe(false); expect(reason.value).toHaveLength(4000);
        reason.value = 'Corrected reason';
        for (const fn of reason.events.input) fn();
        await jest.advanceTimersByTimeAsync(3000);
        expect(host.request.mock.calls[1][1].payload.responses[0].rationale.text).toBe('Corrected reason');
        expect(host.request.mock.calls[0][1].idempotencyKey).not.toBe(host.request.mock.calls[1][1].idempotencyKey);
    });
    test.each([false, true])('refresh retry retains the mounted draft and reads only while current (stale=%s)', async stale => {
        const { root, host, source, document } = edit();
        const row = root.querySelectorAll('details')[1], select = row.querySelector('select');
        row.open = true; select.focus();
        host.request.mockRejectedValueOnce({ status: 409, code: 'framework_conflict' })
            .mockRejectedValueOnce({ status: 503 })
            .mockResolvedValueOnce({ current: { ...source, assessmentId: 'successor' } });
        await jest.advanceTimersByTimeAsync(3000);
        expect(root.textContent).toContain('Could not check the latest answers');
        expect(document.activeElement).toBe(select); expect(row.open).toBe(true);
        expect(select.value).toBe('yes');
        host.live.mockReturnValue(!stale);
        root.querySelectorAll('button').find(b => b.textContent === 'Retry').click();
        await jest.advanceTimersByTimeAsync(3000);
        expect(host.request.mock.calls.slice(1)).toEqual(Array.from({ length: stale ? 1 : 2 }, () => ['/assessments?view=current']));
        if (stale) expect(root.children).toHaveLength(0);
        else {
            expect(root.contains(select)).toBe(true); expect(select.value).toBe('yes');
            expect(root.textContent).toContain('Review the current answers');
            expect(root.querySelectorAll('button').find(b => b.textContent === 'Retry save').hidden).toBe(false);
        }
    });
    test.each(['ambiguous', 'overlap', 'different', 'quota', 'forbidden'])('close flush handles %s without overwriting a newer answer', async mode => {
        const { root, host, source, done } = edit();
        const current = { ...source, assessmentId: 'successor', responses: source.responses.map((row, index) =>
            index === (mode === 'overlap' ? 1 : 2) ? { ...row, optionId: 'no' } : row) };
        host.request.mockRejectedValueOnce({ status: mode === 'forbidden' ? 403 : 409,
            code: mode === 'quota' ? 'framework_quota_exceeded' : mode === 'ambiguous' ? undefined : 'framework_conflict' })
            .mockResolvedValueOnce({ current }).mockImplementation(done);
        root.querySelectorAll('button').find(b => b.textContent === 'Back to categories').click();
        await jest.advanceTimersByTimeAsync(3000);
        expect(host.request.mock.calls.length).toBe(mode === 'different' ? 3 : ['quota','forbidden'].includes(mode) ? 1 : 2);
        if (mode === 'ambiguous') expect(root.textContent).toContain('Retry save');
        if (mode === 'overlap') expect(root.querySelectorAll('select')[1].value).toBe('no');
        if (mode === 'different') expect(host.request.mock.calls[2][0]).toBe('/assessments/successor/amend');
        if (mode === 'forbidden') expect(root.children).toHaveLength(0);
    });
});

describe('#948 extras: answer age and Still true', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
    function extras(request, editable = true) {
        let id = 0;
        const host = { editable, liveAssessment: true, live: jest.fn(() => true), newId: () => 'new-' + ++id, // Answers after mount returns, as a real request would.
            request: jest.fn(async (...args) => { await Promise.resolve(); return request(...args); }) };
        const ui = mount(false, { host });
        const { publication, record } = ui.data;
        const domain = [...publication.domains].sort((a, b) => a.order - b.order)[0];
        const ids = publication.questions.filter(q => publication.controls.find(c => c.id === q.controlId).domainId === domain.id).map(q => q.id);
        const view = old => ({ schemaVersion: 1, current: record.assessment, draft: null, answeredAt: Object.fromEntries(record.assessment.responses.map(row =>
            [row.itemId, new Date(Date.now() - (old && row.itemId === ids[0] ? 400 : 10) * DAY).toISOString()])) });
        return { ...ui, host, ids, view, record };
    }
    const cardText = ui => ui.root.querySelectorAll('article').map(card => card.textContent);

    test('an answer older than 12 months marks its category, and the panel shows when each answer last changed', async () => {
        let old = true;
        const ui = extras(async () => ui.view(old));
        await settle();
        expect(ui.host.request).toHaveBeenCalledWith('/assessments?view=current');
        const texts = cardText(ui);
        expect(texts[0]).toContain('Check this still holds');
        expect(texts.slice(1).some(text => text.includes('Check this still holds'))).toBe(false);
        ui.root.querySelector('button').click();
        const changed = ui.root.querySelectorAll('details').map(row => row.textContent);
        expect(changed.every(text => /Last changed \d{1,2} \w+ \d{4}/.test(text))).toBe(true);
        old = false; ui.handle.destroy();
    });

    test('Still true confirms every answer in the category, then reads the ages again', async () => {
        let old = true;
        const ui = extras(async (path, body) => {
            if (path.endsWith('/confirm')) { old = false; return { schemaVersion: 1, action: 'confirm', assessmentId: ui.record.assessment.assessmentId, confirmedAt: new Date().toISOString(), itemIds: [...body.itemIds].sort() }; }
            return ui.view(old);
        });
        await settle();
        expect(cardText(ui)[0]).toContain('Check this still holds');
        ui.root.querySelector('button').click();
        const still = ui.root.querySelectorAll('button').find(b => b.textContent === 'Still true');
        expect(still.hidden).toBe(false); expect(still.disabled).toBe(false);
        still.click(); await settle();
        expect(ui.host.request.mock.calls[1]).toEqual(['/assessments/' + encodeURIComponent(ui.record.assessment.assessmentId) + '/confirm', { schemaVersion: 1, itemIds: ui.ids }]);
        expect(ui.host.request.mock.calls[2]).toEqual(['/assessments?view=current']);
        expect(ui.root.querySelector('[role="status"]').textContent).toBe('Confirmed as still true.');
        ui.root.querySelectorAll('button').find(b => b.textContent === 'Back to categories').click();
        expect(cardText(ui)[0]).not.toContain('Check this still holds');
    });

    test('a refused confirmation says so, unsaved edits disable it, sign-out removes the grid, and no live routes means no extras', async () => {
        const ui = extras(async path => { if (path.endsWith('/confirm')) throw { status: 503 }; return ui.view(true); });
        await settle();
        ui.root.querySelector('button').click();
        const still = () => ui.root.querySelectorAll('button').find(b => b.textContent === 'Still true');
        still().click(); await settle();
        expect(ui.root.querySelector('[role="status"]').textContent).toBe('Could not confirm. Try again.');
        expect(cardText(ui)[0]).toContain('Check this still holds');
        const select = ui.root.querySelectorAll('select')[0];
        select.value = select.value === 'yes' ? 'no' : 'yes';
        jest.useFakeTimers();
        try { for (const listener of select.events.change) listener(); expect(still().disabled).toBe(true); }
        finally { ui.handle.destroy(); jest.useRealTimers(); }

        const gone = extras(async path => { if (path.endsWith('/confirm')) throw { status: 401 }; return gone.view(true); });
        await settle(); gone.root.querySelector('button').click();
        gone.root.querySelectorAll('button').find(b => b.textContent === 'Still true').click(); await settle();
        expect(gone.root.children).toHaveLength(0);

        const plain = mount(false, { host: { editable: true, live: () => true, newId: () => 'x', request: jest.fn() } });
        await settle(); plain.root.querySelector('button').click();
        expect(plain.options.host.request).not.toHaveBeenCalled();
        expect(plain.root.querySelectorAll('button').find(b => b.textContent === 'Still true').hidden).toBe(true);
    });
});

describe('#948 extras: Still true after a newer change', () => {
    const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
    test('a conflict shows the newer answers and the next confirmation names the newer assessment; edits wait while confirming', async () => {
        let release, head;
        const host = { editable: true, liveAssessment: true, live: () => true, newId: () => 'x', request: jest.fn(async (path, body) => {
            await Promise.resolve();
            if (path === '/assessments?view=current') return { schemaVersion: 1, current: head, draft: null,
                answeredAt: Object.fromEntries(head.responses.map(row => [row.itemId, new Date().toISOString()])) };
            if (path.endsWith('/confirm')) {
                if (decodeURIComponent(path.split('/')[2]) !== head.assessmentId) throw { status: 409, code: 'framework_state_conflict' };
                await new Promise(resolve => { release = resolve; });
                return { schemaVersion: 1, action: 'confirm', assessmentId: head.assessmentId, confirmedAt: new Date().toISOString(), itemIds: body.itemIds };
            }
            throw new Error('unexpected ' + path);
        }) };
        const ui = mount(false, { host }); head = ui.data.record.assessment;
        await settle();
        ui.root.querySelector('button').click();
        // Another session changes the first answer of this category.
        const first = ui.root.querySelectorAll('select')[0];
        const changedTo = first.value === 'yes' ? 'no' : 'yes';
        const itemId = ui.data.publication.questions.find(q => ui.root.querySelector('summary').textContent.startsWith(q.controlId + ' ')).id;
        head = { ...head, assessmentId: 'successor',
            responses: head.responses.map(row => row.itemId === itemId ? { ...row, optionId: changedTo, rationale: null } : row) };
        const still = () => ui.root.querySelectorAll('button').find(b => b.textContent === 'Still true');
        still().click(); await settle();
        expect(ui.root.querySelector('[role="status"]').textContent).toBe('These answers have changed. Check them and try again.');
        expect(ui.root.querySelectorAll('select')[0].value).toBe(changedTo);
        expect(still().disabled).toBe(false);
        still().click(); await settle();
        expect(host.request.mock.calls.filter(call => call[0].endsWith('/confirm')).map(call => call[0]))
            .toEqual(['/assessments/' + encodeURIComponent(ui.data.record.assessment.assessmentId) + '/confirm', '/assessments/successor/confirm']);
        // While the confirmation runs, the panel cannot be swapped for another category.
        ui.root.querySelectorAll('button').find(b => b.textContent === 'Back to categories').click();
        expect(ui.root.querySelectorAll('details').length).toBeGreaterThan(0);
        // While the confirmation runs, a change is not taken.
        const select = ui.root.querySelectorAll('select')[1], before = select.value;
        select.value = before === 'yes' ? 'no' : 'yes';
        for (const listener of select.events.change) listener();
        expect(select.value).toBe(before);
        release(); await settle();
        expect(ui.root.querySelector('[role="status"]').textContent).toBe('Confirmed as still true.');
        ui.handle.destroy();
    });
    test('the daily confirmation limit is not reported as changed answers', async () => {
        let head;
        const host = { editable: true, liveAssessment: true, live: () => true, newId: () => 'x', request: jest.fn(async path => {
            await Promise.resolve();
            if (path === '/assessments?view=current') return { schemaVersion: 1, current: head, draft: null,
                answeredAt: Object.fromEntries(head.responses.map(row => [row.itemId, new Date().toISOString()])) };
            throw { status: 409, code: 'framework_quota_exceeded' };
        }) };
        const ui = mount(false, { host }); head = ui.data.record.assessment;
        await settle();
        ui.root.querySelector('button').click();
        ui.root.querySelectorAll('button').find(b => b.textContent === 'Still true').click(); await settle();
        expect(ui.root.querySelector('[role="status"]').textContent).toBe('Daily confirmation limit reached. Try again tomorrow.');
        ui.handle.destroy();
    });
    test('a conflict whose refresh fails offers Retry, which recovers Still true', async () => {
        let failRead = false, head;
        const host = { editable: true, liveAssessment: true, live: () => true, newId: () => 'x', request: jest.fn(async path => {
            await Promise.resolve();
            if (path === '/assessments?view=current') {
                if (failRead) throw { status: 503 };
                return { schemaVersion: 1, current: head, draft: null, answeredAt: Object.fromEntries(head.responses.map(row => [row.itemId, new Date().toISOString()])) };
            }
            throw { status: 409, code: 'framework_state_conflict' };
        }) };
        const ui = mount(false, { host }); head = ui.data.record.assessment;
        await settle();
        ui.root.querySelector('button').click();
        const find = name => ui.root.querySelectorAll('button').find(b => b.textContent === name);
        failRead = true;
        find('Still true').click(); await settle();
        expect(ui.root.querySelector('[role="status"]').textContent).toBe('Could not check the latest answers');
        expect(find('Still true').disabled).toBe(true);
        expect(find('Retry').hidden).toBe(false);
        failRead = false;
        find('Retry').click(); await settle();
        expect(find('Still true').disabled).toBe(false);
        expect(find('Retry save').hidden).toBe(true);
        ui.handle.destroy();
    });
});
