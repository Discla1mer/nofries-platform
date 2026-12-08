'use strict';

const { mount } = require('../api/shared/protectedAssets/adminReportPreview');
const { createDom } = require('./fixtures/dashboardDom');
const { randomUUID } = require('node:crypto');

const stamp = '2026-09-01T00:00:00.000Z';
const digest = 'a'.repeat(64);
const source = 'source,check,covered,total,observed_at\nadmin_csv,mfa_registered,18,20,' + stamp;
const accepted = { acceptedAt: '2026-09-03T00:00:00.000Z', status: { mfa_registered: 'reported', devices_managed: 'unknown' } };
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(send) {
    const { root } = createDom();
    let current = true;
    const handle = mount(root, () => current, { send, organisation: 'Synthetic company', newId: randomUUID });
    const panel = root.querySelector('section'), input = panel.querySelector('input');
    // The renderer fixture models tree operations; the browser fixture exercises actual attachment.
    panel.isConnected = true;
    const button = name => panel.querySelectorAll('button').find(item => item.textContent === name);
    const summary = panel.querySelector('[role="status"]');
    const choose = async (text = source) => {
        input.files = [{ name: 'private-synthetic.csv', size: text.length, text: async () => text }];
        await [...input.events.change][0]();
    };
    return { panel, input, summary, button, choose, handle, revoke() { current = false; } };
}
function reviewed(body) {
    return { status: 200, value: { rows: body.rows, operationId: body.operationId, reviewDigest: digest } };
}

test('files and fictional samples stay local until review; an uncertain confirmation retries the same command', async () => {
    let attempts = 0;
    const send = jest.fn(async body => {
        if (body.action === 'review') return reviewed(body);
        if (++attempts === 1) throw new Error('synthetic interrupted response');
        return { status: 200, value: { operationId: body.operationId, rows: body.rows, ...accepted } };
    });
    const h = setup(send);
    try {
        await h.choose(source.replace('admin_csv,', 'sample,'));
        expect(h.button('Review import').hidden).toBe(true);
        await h.choose();
        expect(send).not.toHaveBeenCalled();
        h.button('Review import').click();
        await flush();
        expect(h.summary.textContent).toContain('Admin CSV for Synthetic company');
        expect(h.panel.textContent).toContain('18 of 20');
        h.button('Confirm and save counts').click();
        await flush();
        expect(h.summary.textContent).toContain('save could not be verified');
        h.button('Retry confirmation').click();
        await flush();
        expect(send.mock.calls[2][0]).toEqual(send.mock.calls[1][0]);
        expect(send.mock.calls[1][0]).toEqual({ action: 'confirm', confirmed: true, operationId: send.mock.calls[0][0].operationId,
            reviewDigest: digest, rows: [{ source: 'admin_csv', check: 'mfa_registered', covered: 18, total: 20, observedAt: stamp }] });
        expect(h.summary.textContent).toBe('Saved for Synthetic company · Admin CSV · Accepted ' + accepted.acceptedAt);
    } finally { h.handle.destroy(); }
});

test.each([400, 401, 403, 409])('HTTP %i invalidates the pending confirmation', async status => {
    const h = setup(body => Promise.resolve(body.action === 'review' ? reviewed(body) : { status }));
    try {
        await h.choose();
        h.button('Review import').click(); await flush();
        h.button('Confirm and save counts').click(); await flush();
        expect(h.button('Confirm and save counts').hidden).toBe(true);
        if (status === 409) expect(h.button('Review import again').hidden).toBe(false);
        else {
            expect(h.panel.querySelectorAll('li')).toHaveLength(0);
            if (status !== 400) {
                expect(h.summary.textContent).toContain('Access changed');
                await h.choose();
                expect(h.button('Review import').hidden).toBe(true);
                expect(h.input.disabled).toBe(true);
            } else expect(h.summary.textContent).toContain('corrected file');
        }
    } finally { h.handle.destroy(); }
});

test('a repeated duplicate ends the review and directs the editor to new observations', async () => {
    const h = setup(body => Promise.resolve(body.action === 'review' ? reviewed(body) : { status: 409 }));
    try {
        await h.choose();
        h.button('Review import').click(); await flush();
        h.button('Confirm and save counts').click(); await flush();
        h.button('Review import again').click(); await flush();
        h.button('Confirm and save counts').click(); await flush();
        expect(h.summary.textContent).toContain('updated observations');
        expect(h.button('Review import').hidden).toBe(true);
        expect(h.button('Confirm and save counts').hidden).toBe(true);
    } finally { h.handle.destroy(); }
});

test('a changed response, replaced file or expired selection cannot authorize confirmation', async () => {
    let resolve;
    const send = jest.fn(() => new Promise(done => { resolve = done; }));
    const h = setup(send);
    try {
        await h.choose(); h.button('Review import').click();
        const first = send.mock.calls[0][0];
        resolve({ status: 200, value: { ...reviewed(first).value, rows: [{ ...first.rows[0], total: 21 }] } });
        await flush();
        expect(h.button('Confirm and save counts').hidden).toBe(true);
        h.button('Retry review').click();
        await h.choose(source.replace('18,20', '17,20'));
        resolve(reviewed(first)); await flush();
        expect(h.button('Review import').hidden).toBe(false);
        h.button('Review import').click();
        const next = send.mock.calls[2][0];
        expect(next.operationId).not.toBe(first.operationId);
        h.revoke(); resolve(reviewed(next)); await flush();
        expect(h.button('Confirm and save counts').hidden).toBe(true);
    } finally { h.handle.destroy(); }
});
