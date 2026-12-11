'use strict';
const { mount } = require('../api/shared/protectedAssets/healthLevel2Readiness');
const { createDom } = require('./fixtures/dashboardDom');
function fixture(version = '2026-11-28.1') {
    return { assessmentId: 'example', moduleId: 'cyber_security', status: 'submitted',
        profileRef: { profileVersion: version, profileId: 'nz-ncsc-mcss-2025-v3-sme' }, responses: [],
        submission: { evaluation: { provenance: { organisationId: 'test-org', assessmentId: 'example', moduleId: 'cyber_security' } } } };
}
function render(assessment, options = {}) {
    const { root } = createDom();
    const opts = { assessment, organisationId: 'test-org', isCurrent: () => true, ...options };
    const handle = mount(root, opts);
    return { root, handle, opts };
}
test('uses submitted answers, names unasked standards, never outputs free text or a numerical maturity rating', () => {
    const a = fixture();
    const original = [
        { itemId: 'NF-NCSC-MCSS-MF-01-Q1', optionId: 'partly', rationale: { text: 'not-for-display' } },
        { itemId: 'NF-NCSC-MCSS-MF-01-Q2', optionId: 'mfa_mixed' },
        { itemId: 'NF-NCSC-MCSS-DR-01-Q2', optionId: 'no' }
    ];
    a.responses = Object.freeze(original);
    const { root } = render(a);
    expect(root.querySelectorAll('details')).toHaveLength(10);
    expect(root.textContent).toContain('Reported partly in place');
    expect(root.textContent).toContain('Sign-in method: Mixed methods including text or email');
    expect(root.textContent).toContain('Restore testing: Reported not in place');
    expect(root.textContent).toContain('Not directly asked');
    expect(root.textContent).not.toMatch(/not-for-display|%/);
    expect(root.textContent).toContain('CC BY 4.0');
});
test('legacy answers are distinct from v2 and duplicate or unrecognised answers stay unknown', () => {
    const a = fixture('2026-09-02.1');
    const row = { itemId: 'NF-NCSC-MCSS-SC-01-Q1', optionId: 'partial' };
    a.responses = [row];
    expect(render(a).root.textContent).toContain('Reported partly in place');
    a.responses.push(row, { itemId: 'NF-NCSC-MCSS-MF-01-Q1', optionId: 'never-render-this' });
    expect(render(a).root.textContent).not.toMatch(/Reported partly in place|never-render-this|Sign-in method:/);
});
test.each(['wrong organisation', 'wrong module', 'wrong check', 'draft', 'unsupported profile', 'no check'])('%s cannot expose answers', kind => {
    let a = fixture();
    if (kind === 'wrong organisation') a.submission.evaluation.provenance.organisationId = 'other-org';
    if (kind === 'wrong module') a.moduleId = 'other';
    if (kind === 'wrong check') a.submission.evaluation.provenance.assessmentId = 'other-check';
    if (kind === 'draft') a.status = 'draft';
    if (kind === 'unsupported profile') a.profileRef.profileVersion = 'future';
    if (kind === 'no check') a = null;
    expect(render(a).root.querySelectorAll('details')).toHaveLength(0);
});
test('teardown on selection change also clears the previous answers', () => {
    const { root, opts } = render(fixture());
    expect(mount(root, { ...opts, isCurrent: () => false })).toBeNull();
    expect(root.children).toHaveLength(0);
});
test('states the letter requirement as must and asks about backups before restore testing', () => {
    const text = render(fixture()).root.textContent;
    expect(text).toContain('must, as a minimum, comply with CS-CMM Level 2');
    expect(text).not.toMatch(/letter expects/);
    const backup = text.indexOf('backed up regularly'), restore = text.indexOf('Then find the latest restore exercise');
    expect(backup).toBeGreaterThan(-1);
    expect(restore).toBeGreaterThan(backup);
    expect(text).toContain('separate administrator sign-in that uses MFA');
});
