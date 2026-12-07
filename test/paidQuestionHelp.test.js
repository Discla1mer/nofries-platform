'use strict';

const { createPaidQuestionHelp } = require('../api/shared/protectedAssets/paidQuestionHelp');
const { createDom } = require('./fixtures/dashboardDom');

function toggle(details, open) {
    details.open = open;
    for (const handler of details.events.toggle || []) handler();
}
const question = {
    id: 'example-question', responseOptionIds: ['yes', 'partial', 'no', 'unknown', 'not_applicable'],
    guidance: {summary: 'Published summary', evidenceExamples: ['Published evidence'], startingActions: ['Published action']}
};
function fixture(iso, entry) {
    const { document } = createDom();
    const publication = {
        framework: {id: iso ? 'iso-iec-27001' : 'nist-cybersecurity-framework'},
        responseOptions: [{id: 'yes', label: 'Yes'}, {id: 'partial', label: 'Partial'}, {id: 'not_applicable', label: 'Not applicable'}]
    };
    const lookup = {get: jest.fn().mockReturnValue(entry)};
    const help = createPaidQuestionHelp(document, publication, question, lookup);
    expect(help.querySelectorAll('summary')).toHaveLength(1);
    expect(lookup.get).not.toHaveBeenCalled();
    toggle(help, true);
    expect(lookup.get).toHaveBeenCalledWith(publication, question.id);
    return {document, help, lookup};
}
const nist = {
    nextStep: 'Ask a dispatcher.', examples: {yes: 'Everyone practised.', partial: 'One shift practised.'},
    proof: 'Dated handover note', review: 'When the shift changes.', scopeNote: 'This example covers dispatch.'
};
test('a chosen target appears only when the protected overlay supplies one', () => {
    const plain = fixture(false, nist).help;
    expect(plain.querySelector('ol').querySelectorAll('strong').map(e => e.textContent)).toEqual(['First step', 'Proof to keep', 'Time to review']);
    expect(plain.textContent).not.toMatch(/Chosen target/);
    const {help, lookup} = fixture(false, {...nist, serviceProfile: {service: 'A dispatch office', prompt: 'Choose a service.', current: 'One shift has the diary.', target: 'Both shifts can recover it.'}});
    expect(help.querySelector('ol').querySelectorAll('span').map(e => e.textContent)).toEqual(['One shift has the diary.', 'Both shifts can recover it.', nist.proof]);
    expect(help.querySelectorAll('dt').map(e => e.textContent)).toEqual(['Yes', 'Partial']);
    expect(help.querySelectorAll('dd').map(e => e.textContent)).toEqual([nist.examples.yes, nist.examples.partial]);
    toggle(help, false); toggle(help, true);
    expect(lookup.get).toHaveBeenCalledTimes(1);
    expect(help.querySelectorAll('ol')).toHaveLength(1);
});
test('ISO keeps each scoped decision in order and treats examples as text', () => {
    const steps = [['Scope', 'Supplier portal'], ['Risk', 'Lost order'], ['Safeguard', 'Second copy'], ['Proof', '<img src=x>']].map(([label, text]) => ({label, text}));
    const {help, document} = fixture(true, {firstAction: 'Walk through one order.', steps, limit: 'Explain any exclusion.'});
    expect(help.querySelectorAll('li').slice(0, steps.length).map(li => li.querySelector('span').textContent)).toEqual(steps.map(s => s.text));
    expect(help.querySelector('img')).toBeNull();
    expect(help.textContent).toContain('Explain any exclusion.');
    expect(help.textContent).not.toMatch(/Chosen target|Compare answer examples/);
    const extra = help.querySelector('details');
    toggle(extra, true);
    const event = {key: 'Escape', preventDefault: jest.fn(), stopPropagation: jest.fn()};
    for (const handle of extra.events.keydown) handle(event);
    expect(extra.open).toBe(false);
    expect(help.open).toBe(true);
    expect(document.activeElement).toBe(extra.querySelector('summary'));
    expect(event.stopPropagation).toHaveBeenCalled();
});
test.each([true, false])('uncovered questions retain their optional published summary, proof and actions (ISO %s)', iso => {
    const {help} = fixture(iso, null);
    expect(help.querySelectorAll('details')).toHaveLength(0);
    expect(help.querySelector('ol')).toBeNull();
    for (const value of ['Published summary', 'Published evidence', 'Published action']) expect(help.textContent).toContain(value);
});
