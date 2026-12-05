'use strict';

const { create, reconcile } = require('../api/shared/protectedAssets/liveCategoryEdits');
const response = (itemId, optionId, rationale = null) => ({ itemId, optionId, rationale });
const base = { assessmentId: 'source', revision: 2, responses: [response('a', 'no'), response('b', 'partial')] };
const conflict = Object.assign(new Error('conflict'), { statusCode: 409, code: 'ncsc_state_conflict' });
function setup(extra = {}) {
    let counter = 0;
    const port = { isCurrent: () => true, newId: () => 'synthetic-' + (++counter), accept: () => true,
        readCurrent: jest.fn(), ...extra };
    port.amendNcscAssessment ||= jest.fn(async (_src, cmd) => ({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: _src,
        assessment: { assessmentId: cmd.assessmentId, revision: 1, responses: base.responses.map(row =>
            cmd.responses.find(change => change.itemId === row.itemId) || row) } }));
    return { batch: create(base, port, jest.fn()), port };
}
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('coalesces changes through three seconds of idle and shares one in-flight close flush', async () => {
    const { batch, port } = setup();
    batch.stage(response('a', 'yes')); await jest.advanceTimersByTimeAsync(2500);
    batch.stage(response('b', 'yes')); await jest.advanceTimersByTimeAsync(2999);
    expect(port.amendNcscAssessment).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    const close = batch.flush(); expect(close).toBe(batch.flush()); expect(await close).toBe(true);
    expect(port.amendNcscAssessment).toHaveBeenCalledTimes(1);
    expect(port.amendNcscAssessment).toHaveBeenCalledWith('source', { assessmentId: 'synthetic-1', idempotencyKey: 'synthetic-2',
        expectedRevision: 2, responses: [response('a', 'yes'), response('b', 'yes')] });
    expect(batch.state().base.assessmentId).toBe('synthetic-1');
});

test('different-question conflict rebases on the read successor only once', async () => {
    const latest = { assessmentId: 'newer', revision: 5, responses: [response('a', 'no'), response('b', 'yes')] };
    const { batch, port } = setup({ readCurrent: jest.fn(async () => latest) });
    port.amendNcscAssessment.mockRejectedValueOnce(conflict).mockImplementationOnce(async (source, cmd) =>
        ({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: source, assessment: { ...latest, assessmentId: cmd.assessmentId,
            responses: [response('a', 'yes'), response('b', 'yes')] } }));
    batch.stage(response('a', 'yes')); expect(await batch.flush()).toBe(true);
    expect(port.amendNcscAssessment.mock.calls[1]).toEqual(['newer', { assessmentId: 'synthetic-3',
        idempotencyKey: 'synthetic-4', expectedRevision: 5, responses: [response('a', 'yes')] }]);
});

test('same-question conflict shows newer answer, retains unrelated edits for review', async () => {
    const latest = { ...base, assessmentId: 'newer', responses: [response('a', 'partial'), base.responses[1]] };
    const { batch, port } = setup({ readCurrent: jest.fn(async () => latest) });
    port.amendNcscAssessment.mockRejectedValueOnce(conflict);
    batch.stage(response('a', 'yes')); batch.stage(response('b', 'no'));
    expect(await batch.flush()).toBe(false);
    expect(batch.state()).toMatchObject({ base: latest, review: true, attention: ['a'] });
    expect(Array.from(batch.state().edits)).toEqual([['b', response('b', 'no')]]);
    await jest.advanceTimersByTimeAsync(5000); expect(port.amendNcscAssessment).toHaveBeenCalledTimes(1);
});

test('a lost acknowledgement reuses the exact packet; rationale changes are distinct', async () => {
    const { batch, port } = setup(); port.amendNcscAssessment.mockRejectedValueOnce(new Error('unconfirmed'));
    batch.stage(response('a', 'yes')); expect(await batch.flush()).toBe(false);
    batch.stage(response('a', 'partial')); expect(await batch.flush()).toBe(true);
    expect(port.amendNcscAssessment.mock.calls[0]).toEqual(port.amendNcscAssessment.mock.calls[1]);
    const na = text => response('a', 'not_applicable', { text });
    expect(reconcile([na('old')], [na('new')], [na('mine')]).conflicts).toEqual(['a']);
});

test('context changes or teardown cancel queued and conflict-retry writes', async () => {
    let active = true;
    const { batch, port } = setup({ isCurrent: () => active, readCurrent: async () => { active = false; return base; } });
    port.amendNcscAssessment.mockRejectedValueOnce(conflict);
    batch.stage(response('a', 'yes')); expect(await batch.flush()).toBe(false);
    expect(port.amendNcscAssessment).toHaveBeenCalledTimes(1);
    const other = setup(); other.batch.stage(response('b', 'no')); other.batch.destroy();
    await jest.advanceTimersByTimeAsync(5000); expect(other.port.amendNcscAssessment).not.toHaveBeenCalled();
});

test('quota rejection permits neither automatic nor explicit retry', async () => {
    const { batch, port } = setup();
    port.amendNcscAssessment.mockRejectedValueOnce({ statusCode: 409, code: 'ncsc_quota_exceeded' });
    batch.stage(response('a', 'yes'));
    expect(await batch.flush()).toBe(false); expect(await batch.flush()).toBe(false);
    expect(port.readCurrent).not.toHaveBeenCalled(); expect(port.amendNcscAssessment).toHaveBeenCalledTimes(1);
});

test('#1008: a reviewer-rejected Not applicable answer may come back as I don\'t know; the editor says so', async () => {
    const reason = { text: 'Synthetic reason.' };
    const withNa = { assessmentId: 'source', revision: 2, responses: [response('a', 'no'), response('b', 'not_applicable', reason)] };
    const port = { isCurrent: () => true, newId: (() => { let n = 0; return () => 'synthetic-' + (++n); })(), accept: () => true, readCurrent: jest.fn(),
        amendNcscAssessment: jest.fn(async (source, cmd) => ({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: source,
            assessment: { assessmentId: cmd.assessmentId, revision: 2, responses: [response('a', 'yes'), response('b', 'unknown')] } })) };
    const batch = create(withNa, port, jest.fn());
    batch.stage(response('a', 'yes')); expect(await batch.flush()).toBe(true);
    expect(batch.state().status).toBe('Changes saved. A reviewer did not accept a Not applicable answer, so it is now I don\'t know.');
    // Any other untouched answer that changes is still refused.
    port.amendNcscAssessment.mockImplementationOnce(async (source, cmd) => ({ schemaVersion: 1, action: 'amend', supersedesAssessmentId: source,
        assessment: { assessmentId: cmd.assessmentId, revision: 2, responses: [response('a', 'no'), response('b', 'yes')] } }));
    batch.stage(response('a', 'no'));
    expect(await batch.flush()).toBe(false);
    expect(batch.state().status).toBe('Save could not be confirmed. Retry to check it.');
});

test('#1008: repeating a rejected reason is refused with a plain message and nothing saved', async () => {
    const rejected = Object.assign(new Error('rejected'), { statusCode: 409, code: 'ncsc_not_applicable_rejected' });
    const { batch, port } = setup(); port.amendNcscAssessment.mockRejectedValueOnce(rejected);
    batch.stage(response('a', 'yes')); expect(await batch.flush()).toBe(false);
    expect(batch.state().status).toMatch(/^A reviewer did not accept that Not applicable answer\..*Your changes were not saved\.$/);
    expect(batch.state().edits.size).toBe(1);
});
