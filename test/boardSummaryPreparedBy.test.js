'use strict';

// #655: the board summary names who prepared it, from "Add your details", on the paper
// and in the copied text; the blank "Next steps agreed" line gives way to plan progress.
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
const shell = require('../api/shared/protectedAssets/dashboardShell');
const { createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');
const { createDom } = require('./fixtures/dashboardDom');

const metadata = v2();
const detail = { assessmentId: 'abcdef12-0000-4000-8000-000000000000', status: 'submitted', profileRef: metadata.profileRef,
    scopePopulation: { description: 'Synthetic scope.' }, submission: { submittedAt: '2026-12-04T00:00:00.000Z' },
    responses: metadata.questions.map(question => ({ itemId: question.id, optionId: question.id === 'NF-NCSC-MCSS-MF-01-Q2' ? 'mfa_key' : 'no' })) };
function block(dom, preparedBy, addPlanControls) {
    const node = (tag, className, text) => { const el = dom.document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; };
    const button = (text, onClick) => { const el = node('button', '', text); el.addEventListener('click', onClick); return el; };
    return questionnaire.boardSummaryBlock(node, button, null, detail, metadata, 'board', node('p'), undefined, addPlanControls, [], null,
        'Kauri Builders (synthetic)', undefined, preparedBy);
}

test('with saved details, the paper and the copy both say who prepared the summary', () => {
    const dom = createDom();
    const root = block(dom, { name: 'Avery Example (synthetic)', role: 'Operations lead' });
    const text = root.querySelector('textarea').value;
    expect(text.split('\n').slice(0, 4)).toEqual(['Cyber security position: summary for the board or insurer',
        'Organisation: Kauri Builders (synthetic)', 'Prepared by: Avery Example (synthetic), Operations lead', 'Assessment reference: abcdef12']);
    expect(root.querySelector('footer').textContent).toContain('Assessment reference: abcdef12. Prepared by: Avery Example (synthetic), Operations lead.');
    expect(root.querySelector('footer').textContent).not.toContain('not available');
});

test('without saved details the footer says so, and the copy has no Prepared by line', () => {
    const dom = createDom();
    const root = block(dom, undefined);
    expect(root.querySelector('textarea').value).not.toContain('Prepared by');
    expect(root.querySelector('footer').textContent).toContain('Author and role are not available in this report.');
});

test('plan progress replaces the blank "Next steps agreed" line in the copy', () => {
    const dom = createDom();
    let setExtra;
    const root = block(dom, undefined, (board, set) => { setExtra = set; });
    expect(root.querySelector('textarea').value).toMatch(/Next steps agreed \(owner and date\): $/);
    setExtra('\n\nProgress on this plan: 1 of 3 actions completed.');
    expect(root.querySelector('textarea').value).not.toContain('Next steps agreed (owner and date)');
    expect(root.querySelector('textarea').value).toMatch(/Progress on this plan: 1 of 3 actions completed\.$/);
});

test('the details gate hands the saved name and role to its content', async () => {
    const dom = createDom();
    const seen = [];
    const port = { read: async () => ({ schemaVersion: 1, status: 'ready', details: { name: 'Avery Example (synthetic)', role: 'Operations lead' } }), isCurrent: () => true };
    dom.root.append(shell.detailsGate(dom.document, port, details => { seen.push(details); return dom.document.createElement('div'); }));
    for (let i = 0; i < 5 && !seen.length; i++) await new Promise(resolve => setTimeout(resolve, 0));
    expect(seen).toEqual([{ name: 'Avery Example (synthetic)', role: 'Operations lead' }]);
});
