'use strict';

const demo = require('../demo/try/try-demo');
const { createDom } = require('./fixtures/dashboardDom');
const { mount: mountEvidence } = require('../api/shared/protectedAssets/evidenceRegister');
const { mount: mountReports } = require('../api/shared/protectedAssets/boardReports');

test('the read-only December plan, Evidence and Board Reports share the same fictional work', () => {
    const dom = createDom();
    const win = { document: dom.document, NoFriesNcscAssessmentClient: { createClient: () => ({}) },
        NoFriesEvidenceRegister: { mount: mountEvidence }, NoFriesBoardReports: { mount: mountReports } };
    const mounts = demo.mountOptions(win, {});
    const plan = mounts.mountImprovement(dom.root);
    expect(dom.root.textContent).toMatch(/In progress.*Write down who approves supplier bank changes.*Owner: Owner/);
    expect(dom.root.querySelector('details').textContent).toMatch(/Completed actions \(3\).*Test the recovery of a backup.*Office manager.*20 Oct 2026/);
    expect(dom.root.querySelector('details').open).toBe(true);
    expect(dom.root.querySelector('.try-demo-restore').textContent).toContain('restored the job drawing');
    expect(dom.root.querySelector('a').getAttribute('href')).toBe('#evidence');
    expect(dom.root.querySelectorAll('button')).toHaveLength(0);
    const leave = jest.fn();
    plan.requestLeave(leave);
    expect(leave).toHaveBeenCalledTimes(1);
    plan.destroy();

    const evidence = mounts.mountEvidence(dom.root);
    expect(dom.root.textContent).toMatch(/Read-only example.*6 December 2026.*separate from the July check/);
    expect(dom.root.textContent).toMatch(/Test note, 20 October 2026.*eight minutes/);
    expect(dom.root.querySelector('a').getAttribute('href')).toBe('#board-reports');
    expect(dom.root.textContent).toMatch(/Test the recovery of a backup.*Office manager/);
    expect(dom.root.textContent).toContain('File first recorded 47 days ago');
    expect(dom.root.textContent).toMatch(/Reference first recorded 95 days ago.*Proof out of date · 4 days overdue/);
    evidence.destroy();
    expect(dom.root.textContent).toBe('');
    mounts.mountBoardReports(dom.root);
    expect(dom.root.textContent).toContain('Test recovery from a backup · Owner: Office manager');
    expect(dom.root.textContent).toContain('Confirm supplier payment changes · Owner: Owner');
    expect(dom.root.textContent).toContain('3 done, 1 in progress');
    expect(dom.root.textContent).not.toContain('Protect administrator sign-ins · Owner');
});
