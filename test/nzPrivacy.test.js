'use strict';
const { questions, choices, isValidPayload, prioritise } = require('../api/shared/tools/nzPrivacyContent');
const { mount } = require('../api/shared/protectedAssets/nzPrivacy');
const { createDom } = require('./fixtures/dashboardDom');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('covers all 14 principles, breach assessment and notification, and the officer', () => {
    expect(questions.map(q => q.id)).toEqual(['ipp1', 'ipp2', 'ipp3', 'ipp3a', 'ipp4', 'ipp5', 'ipp6',
        'ipp7', 'ipp8', 'ipp9', 'ipp10', 'ipp11', 'ipp12', 'ipp13', 'breach', 'breach_notify', 'officer']);
    for (const value of Object.keys(choices)) {
        expect(isValidPayload({ answers: Object.fromEntries(questions.map(q => [q.id, value])) })).toBe(true);
    }
    expect(isValidPayload({ answers: {} })).toBe(true);
});
test.each([null, {}, [], { answers: [] }, { answers: {}, note: 'extra' }, { answers: { ipp4: '' } },
    { answers: { breach: { details: 'extra' } } }, { answers: { officer: 'free text' } },
    { answers: { other: 'yes' } }, JSON.parse('{"answers":{"__proto__":"yes"}}')])('rejects invalid records %#', value => {
    expect(isValidPayload(value)).toBe(false);
});
test('limits actions to three answered gaps, with breach, ownership and safeguards first', () => {
    expect(prioritise({ ipp1: 'no', officer: 'unknown', ipp5: 'partly', breach: 'no' }).map(q => q.id))
        .toEqual(['breach', 'officer', 'ipp5']);
    expect(prioritise({ ipp1: 'no', officer: 'no', breach_notify: 'unknown', breach: 'partly' }).map(q => q.id))
        .toEqual(['breach', 'breach_notify', 'officer']);
    expect(prioritise({ ipp1: 'yes' })).toEqual([]);
});
test('restores answers, saves only choices and preserves edits for retry', async () => {
    const { root } = createDom();
    const save = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    mount(root, { answers: { answers: { ipp1: 'no' } }, canWrite: true, save });
    const fields = root.querySelectorAll('select');
    expect(fields).toHaveLength(17);
    expect(fields[0].value).toBe('no');
    fields[0].value = '';
    fields[1].value = 'unknown';
    root.querySelector('button').click();
    root.querySelector('button').click();
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain('Could not save');
    root.querySelector('button').click();
    await tick();
    expect(save).toHaveBeenLastCalledWith({ answers: { ipp2: 'unknown' } });
    const results = root.querySelectorAll('h3').find(el => el.textContent === 'Suggested next steps').parentElement;
    expect(results.querySelector('li').textContent).toBe(questions[1].action);
});
test('read-only view offers No Fries help and distinguishes statutory timing from guidance', () => {
    const { root } = createDom();
    const requestHelp = jest.fn();
    mount(root, { answers: { answers: { breach: 'partly' } }, canWrite: false, requestHelp });
    expect(root.querySelectorAll('select').every(el => el.disabled)).toBe(true);
    expect(root.querySelectorAll('button')).toHaveLength(1);
    root.querySelector('button').click();
    expect(requestHelp).toHaveBeenCalledWith();
    expect(root.textContent).toContain('1 May 2026');
    expect(root.textContent).toContain('as soon as practicable');
    expect(root.textContent).toContain('72 hours');
    expect(root.textContent).toContain('not the law');
    expect(root.textContent).toContain('section 118 of the Privacy Act 2020, with a fine of up to $10,000');
    expect(root.textContent).toContain('Health Information Privacy Code 2020');
    expect(root.textContent).toContain('Biometric Processing Privacy Code 2025');
    expect(root.textContent).toContain('3 August 2026');
    expect(root.querySelectorAll('textarea')).toHaveLength(0);
    expect(root.querySelectorAll('input')).toHaveLength(0);
    const links = root.querySelectorAll('a');
    expect(links.filter(el => el.href.startsWith('https://'))).toHaveLength(18);
    const brief = links.find(el => el.download === 'nz-privacy-officer-brief.html');
    const text = decodeURIComponent(brief.href.slice(brief.href.indexOf(',') + 1));
    expect(text).toContain('20 working days');
    expect(text).toContain('Section 11');
    expect(text).toContain('1 May 2026');
    expect(text).toContain('72 hours');
    expect(text).toContain('section 118');
    expect(text).not.toContain('partly');
});

test('the officer brief contains only the pinned guidance edition, independent of customer answers', () => {
    const { briefCatalogue, officerBrief } = require('../api/shared/tools/nzPrivacyContent');
    expect(briefCatalogue.map(rule => [rule.id, rule.version])).toEqual(
        ['indirect', 'offshore', 'requests', 'breach'].map(key => ['nz.privacy.review.' + key, '1']));
    const brief = officerBrief();
    for (const rule of briefCatalogue) {
        expect(Object.keys(rule).sort()).toEqual(['id','version','title','sourceType','citation','effectiveOn',
            'reviewOn','publication','appliesWhen','exceptions','requiredProof'].sort());
        expect(rule.sourceType).toBe('guidance');
        expect(brief).toContain(rule.citation.url);
    }
    expect(brief).not.toMatch(/<script|<form|<img|<iframe/i);
});

test('a read-only officer can inspect metadata examples without adding a record field', () => {
    const { root } = createDom();
    mount(root, { canWrite: false });
    const guide = root.querySelector('details');
    expect(guide.querySelector('summary').textContent).toMatch(/map a system/);
    expect(guide.querySelectorAll('h3').map(el => el.textContent)).toEqual(['IT service desk', 'AI meeting summary tool']);
    for (const list of guide.querySelectorAll('dl')) {
        expect(list.querySelectorAll('dt').map(el => el.textContent)).toEqual([
            'Information kinds', 'Purpose', 'Recipients', 'Hosting country', 'Support country', 'Retention trigger'
        ]);
        expect(list.querySelectorAll('dd')).toHaveLength(6);
    }
    expect(guide.querySelectorAll('select')).toHaveLength(0);
    expect(root.querySelectorAll('button')).toHaveLength(0);
});
