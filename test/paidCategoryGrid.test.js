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
