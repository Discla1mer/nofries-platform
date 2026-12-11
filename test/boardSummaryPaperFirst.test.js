'use strict';

// #1097: on the Overview the board summary showed a raw text box first and hid the
// formatted report. The paper report now shows first, open, and the plain text sits
// in a closed "Show as plain text" drop-down under it, ahead of Copy and Print.
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');
const { createDom } = require('./fixtures/dashboardDom');
const fs = require('node:fs');
const path = require('node:path');

const metadata = v2();
const detail = { assessmentId: 'abcdef12-0000-4000-8000-000000000000', status: 'submitted', profileRef: metadata.profileRef,
    scopePopulation: { description: 'Synthetic scope.' }, submission: { submittedAt: '2026-12-04T00:00:00.000Z' },
    responses: metadata.questions.map(question => ({ itemId: question.id, optionId: question.id === 'NF-NCSC-MCSS-MF-01-Q2' ? 'mfa_key' : 'no' })) };
function block(dom, inputId, win = null) {
    const node = (tag, className, text) => { const el = dom.document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; };
    const button = (text, onClick) => { const el = node('button', '', text); el.addEventListener('click', onClick); return el; };
    return questionnaire.boardSummaryBlock(node, button, win, detail, metadata, inputId, node('p'), undefined, undefined, [], null,
        'Kauri Builders (synthetic)');
}

test('Overview shows the paper report first and open, then the plain text closed, then Copy', () => {
    const dom = createDom();
    const root = block(dom, 'overview-board-summary');
    const parts = [...root.children];
    const preview = root.querySelector('.board-paper-preview'), plain = root.querySelector('.board-plain-text');
    expect(parts.indexOf(preview)).toBe(0);
    expect(preview.open).toBe(true);
    expect(parts.indexOf(plain)).toBe(1);
    expect(plain.open).toBeFalsy();
    expect(plain.querySelector('summary').textContent).toBe('Show as plain text');
    expect(plain.querySelector('textarea').id).toBe('overview-board-summary');
    expect(parts[2].textContent).toBe('Copy board summary');
});

test('when the clipboard is unavailable, Copy opens the plain text so it can be selected', () => {
    const dom = createDom();
    const root = block(dom, 'overview-board-summary', {});
    const plain = root.querySelector('.board-plain-text');
    [...root.querySelectorAll('button')].find(item => item.textContent === 'Copy board summary').click();
    expect(plain.open).toBe(true);
});

test('Results keeps its hidden manual-copy layout', () => {
    const dom = createDom();
    const root = block(dom, 'ncsc-board-summary');
    expect(root.querySelector('.board-plain-text')).toBeNull();
    expect(root.querySelector('textarea').parentElement.hidden).toBe(true);
});

test('the report is a cream paper card on screen, and /try loads the same styles', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'board-paper.css'), 'utf8');
    expect(css).toContain('.board-paper { background: #fffdf8; color: #261f17;');
    const tryDocument = fs.readFileSync(path.join(__dirname, '..', 'demo', 'try', 'document.js'), 'utf8');
    expect(tryDocument).toContain("read('board-paper.css')");
});

test('#1551: the paper states the in-place figure as a whole number with its verdict', () => {
    const dom = createDom();
    const node = (tag, className, text) => { const el = dom.document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; };
    const button = (text, onClick) => { const el = node('button', '', text); el.addEventListener('click', onClick); return el; };
    const score = { lowerDisplay: '39.4%', upperDisplay: '53.6%', total: 14, completed: 12 };
    const root = questionnaire.boardSummaryBlock(node, button, null, detail, metadata, 'overview-board-summary', node('p'), undefined, undefined, [], null,
        'Kauri Builders (synthetic)', score);
    const paper = root.querySelector('.board-paper-preview').textContent;
    expect(paper).toContain('Reported in place: 39% (Needs work), up to 54% if outstanding answers are confirmed.');
    expect(paper).not.toContain('39.4%');
});
