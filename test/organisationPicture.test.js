'use strict';

const assert = require('node:assert/strict');
const test = global.test || require('node:test');
const picture = require('../api/shared/protectedAssets/organisationPicture');
const { createClient } = require('../api/shared/protectedAssets/ncscAssessmentClient');
const { buildFixtures, createSyntheticTransport } = require('../scripts/build-ncsc-questionnaire-preview');
const { createDom } = require('./fixtures/dashboardDom');
const { ncscFixture, allResponses, createCommand, saveCommand, submitCommand, SUBJECT, NOW } = require('./fixtures/ncscAssessmentFixture');
const { makeVersion } = require('../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { projectNcscDetail } = require('../api/shared/ncscAssessmentService');
const clone = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };

function mixed() {
    return submittedWithResponses(allResponses().map((row, index) => ({ ...row,
        optionId: index < 3 ? 'yes' : index < 10 ? 'partial' : index < 12 ? 'no' : index === 12 ? 'unknown' : 'not_applicable',
        rationale: index === 13 ? { text: 'Synthetic pending exclusion.' } : null })));
}
function submittedWithResponses(responses) {
    const tenant = ncscFixture({ tenantId: 'synthetic-preview-a', organisationId: 'shared-preview-organisation' });
    let version = null;
    for (const command of [createCommand('assessment-mixed', 'create-mixed', 'Synthetic office and cloud scope.'),
        saveCommand('assessment-mixed', 0, 'save-mixed', responses), submitCommand('assessment-mixed', 1, 'submit-mixed')]) {
        version = makeVersion({ ...tenant.scope, actorSubjectKey: SUBJECT, assessmentId: command.assessmentId,
            action: command.action, expectedRevision: command.expectedRevision, payload: command.payload },
        command.idempotencyKey, version, tenant.state.tenantAggregate, NOW);
    }
    return projectNcscDetail(version);
}
function setup(settings = {}) {
    const fixtures = buildFixtures(), seed = clone(fixtures.tenants[0]);
    seed.assessments = settings.records || [mixed()];
    const transport = createSyntheticTransport(seed, fixtures.metadata, fixtures);
    const client = settings.client || createClient({ metadata: fixtures.metadata, fetch: transport.fetch });
    const dom = createDom();
    const options = { metadata: fixtures.metadata, client, organisationId: seed.model.context.organisationId,
        displayName: 'Synthetic organisation A', ...settings.options };
    // The loader records the signed-in account type on <body> (#724).
    if (settings.accountType) dom.root.ownerDocument.body = { dataset: { dashboardAccountType: settings.accountType } };
    const controller = picture.mount(dom.root, options);
    return { ...dom, fixtures, seed, controller, options };
}
function click(dom, label) { const button = dom.root.querySelectorAll('button').find(b => b.textContent === label); assert.ok(button, label); button.click(); }
function change(control, value) { control.value = value; for (const callback of control.events.change || []) callback(); }
function followUp(dom) {
    const follow = dom.root.querySelector('.picture-follow-up');
    return { follow, filter: follow.querySelector('select'), categories: follow.children.filter(node => node.tagName === 'DETAILS') };
}
function metricReviews(dom) { return dom.root.querySelector('.picture-metrics').querySelectorAll('button'); }

test('an explanation that cannot start leaves the saved results in place', async () => {
    let isolated;
    jest.isolateModules(() => {
        jest.doMock('../api/shared/protectedAssets/assessmentExplanation', () => ({
            explain() { return { status: 'unavailable' }; },
            mount() { throw new Error('synthetic_mount_failure'); }
        }));
        isolated = require('../api/shared/protectedAssets/organisationPicture');
    });
    const fixtures = buildFixtures(), seed = clone(fixtures.tenants[0]); seed.assessments = [mixed()];
    const transport = createSyntheticTransport(seed, fixtures.metadata, fixtures), dom = createDom();
    isolated.mount(dom.root, { metadata: fixtures.metadata, organisationId: seed.model.context.organisationId,
        client: createClient({ metadata: fixtures.metadata, fetch: transport.fetch }), displayName: 'Synthetic organisation A' });
    await flush();
    assert.match(dom.root.textContent, /46\.4%–60\.7%/);
    assert.match(dom.root.querySelector('.picture-explanation').textContent, /The explanation is unavailable right now\. Your results above are unchanged\./);
    jest.dontMock('../api/shared/protectedAssets/assessmentExplanation');
});

test('connected view preserves golden server range, uncertainty and completion without an always-empty evidence measure', async () => {
    const dom = setup(); await flush();
    assert.match(dom.root.textContent, /46\.4%–60\.7%/);
    assert.match(dom.root.textContent, /14 submitted[\s\S]*12 of 14 answered Yes, Partial or No \(85\.7%\)/);
    assert.match(dom.root.querySelectorAll('.picture-metric')[1].textContent, /Questions submitted/);
    const reported = dom.root.querySelector('.picture-primary');
    // #1551: the headline is a whole number with a plain verdict; the range stays as a quieter line.
    assert.equal(reported.querySelector('.picture-large').textContent, '46% in place');
    assert.equal(reported.querySelector('.score-band').textContent, 'Getting there');
    assert.equal(reported.querySelector('.score-band').className, 'score-band score-band-fair');
    assert.equal(reported.querySelector('.picture-metric-upper').textContent, 'Up to 61% once answers are confirmed.');
    // The gauge shows the range; the words do not repeat it (design update 30 Nov).
    assert.doesNotMatch(reported.textContent, /The first figure is what you reported/);
    assert.match(dom.root.textContent, /To confirm · 2/);
    assert.match(dom.root.textContent, /7 partial and 2 absent/);
    assert.doesNotMatch(dom.root.textContent, /including 0 /);
    assert.match(dom.root.textContent, /1 marked not applicable\./);
    assert.doesNotMatch(dom.root.textContent, /not a performance score|This filter changes only|Counts are not a combined total/);
    assert.doesNotMatch(dom.root.textContent, /Supporting evidence|Tested or observed coverage|evidence upload/i);
    assert.equal(dom.root.querySelectorAll('meter').length, dom.fixtures.metadata.domains.length);
    assert.doesNotMatch(dom.root.querySelector('.picture-calculation').textContent, /audit assurance|certification/);
    assert.equal(dom.root.querySelectorAll('.picture-metric').length, 2);
    assert.doesNotMatch(dom.root.textContent, /responses are saved; submission does not mean/);
    assert.match(dom.root.textContent, /6.5–8.5 reported or possible credits ÷ 14/);
    assert.match(dom.root.textContent, /overall result weights questions across the five functions/);
    assert.match(dom.root.textContent, /Not applicable answers count as not yet met, and they stay in your result\. There is no review that changes that\./);
    assert.doesNotMatch(dom.root.textContent, /Reviews are coming soon|until a reviewer confirms|Approval is not available/i);
    assert.equal(dom.root.querySelectorAll('.picture-domain-detail').length, 5);
});

test('saved Overview identifies source, scope, framework and revision without internal calculation digests', async () => {
    const record = mixed(), dom = setup({ records: [record] }); await flush();
    for (const value of ['Cyber baseline', 'Synthetic organisation A', record.scopePopulation.description,
        dom.fixtures.metadata.title, dom.fixtures.metadata.profileRef.profileVersion,
        'Saved revision', record.assessmentId, 'What to do next',
        'CC BY 4.0']) assert.ok(dom.root.textContent.includes(value), value);
    const licences = dom.root.querySelectorAll('a').filter(link => link.textContent === 'CC BY 4.0');
    assert.equal(licences.length, 1);
    assert.equal(licences[0].href, 'https://creativecommons.org/licenses/by/4.0/');
    assert.equal(licences[0].parentElement.tagName, 'FOOTER');
    assert.equal(licences[0].parentElement.children.map(child => child.textContent).join(''), dom.fixtures.metadata.attribution);
    for (const hidden of [record.submission.evaluation.outputSha256, record.submission.responseSetSha256,
        'SHA-256', 'evaluatorSourceSha256', 'Evaluator', 'Score contract']) assert.ok(!dom.root.textContent.includes(hidden), hidden);
    assert.equal(dom.root.querySelectorAll('input').length, 0);
    assert.doesNotMatch(dom.root.textContent, /board snapshot|draft presentation|PDF export|management review/i);
    // #441 adds one plain copy control for a board or insurer summary; no board mode, download or export.
    // #1069: one button near the top only opens that same summary.
    assert.ok(!dom.root.querySelectorAll('button').some(b => !['Copy board summary', 'Get your board or insurer summary'].includes(b.textContent) && /board|download|export|issue/i.test(b.textContent)));
});

test('persona run 6 Dec 2026: the fields the board summary needs are named next to its button', async () => {
    const prompt = createDom().root;
    const reportDetails = { prompt, gate: render => render(null), begin() {}, clearIfStale() {} };
    const dom = setup({ options: { reportDetails } }); await flush();
    const children = dom.root.children, jump = children.find(child => child.textContent === 'Get your board or insurer summary');
    const note = children[children.indexOf(jump) + 1];
    assert.equal(note.textContent, 'Uses your name, role and business address from your details.');
    assert.equal(jump.getAttribute('aria-describedby'), note.id);
});
test('a button beside the scope opens the board summary further down (#1069)', async () => {
    const dom = setup({ records: [mixed()] }); await flush();
    const children = dom.root.children, jump = children.find(child => child.textContent === 'Get your board or insurer summary');
    assert.ok(jump, 'jump button present');
    // #1119: it is the main action, so it is not a secondary (outline) button.
    assert.equal(jump.classList.contains('dashboard-button-secondary'), false);
    assert.equal(jump.classList.contains('dashboard-button'), true);
    // Without a details gate the summary needs nothing more, so no note is shown.
    assert.equal(dom.root.querySelector('.picture-board-jump-note'), null);
    assert.equal(children[children.indexOf(jump) - 1].classList.contains('picture-scope'), true);
    const handoff = dom.root.querySelector('.picture-summary');
    assert.ok(children.indexOf(jump) < children.indexOf(handoff.parentElement) || !children.includes(handoff));
    handoff.open = false;
    jump.click(); await flush();
    assert.equal(handoff.open, true);
});

test('freshness copy distinguishes the saved baseline from a live organisation check', async () => {
    const record = mixed(), dom = setup({ records: [record] }); await flush();
    const links = dom.root.querySelectorAll('a').filter(link => link.textContent === 'How to read this');
    assert.equal(links.length, 1);
    const details = dom.root.querySelector('.picture-calculation'), summary = details.querySelector('summary');
    assert.equal(links[0].href, '#' + summary.id);
    links[0].click();
    assert.equal(details.open, true);
    assert.equal(dom.document.activeElement, summary);
    assert.match(dom.root.textContent, /Refresh reloads saved assessments/);
    assert.match(dom.root.textContent, /does not check whether answers still reflect the organisation today/);
    assert.doesNotMatch(dom.root.textContent, /Current substantiated coverage/);
    const date = dom.root.querySelector('.picture-source').textContent;
    assert.match(date, /^Submitted .*NZ time$/);
    // Self-contained print summaries retain their own source and date.
    const shown = dom.root.querySelectorAll('p').concat(dom.root.querySelectorAll('li'), dom.root.querySelectorAll('option'), dom.root.querySelectorAll('dd'));
    assert.deepEqual(shown.filter(node => node.textContent.includes(date.replace(/^Submitted /, ''))), [dom.root.querySelector('.picture-source')]);
    assert.doesNotMatch(dom.root.querySelector('.picture-source').textContent, /revision|T\d\d:/);
    assert.match(dom.root.textContent, /46\.4%–60\.7%/);
    dom.controller.destroy();
});

test('the primary saved summary is concise and exact source details remain accessible', async () => {
    const record = mixed(), dom = setup({ records: [record] }); await flush();
    const header = dom.root.querySelector('.picture-heading');
    assert.equal(header.querySelector('h2').textContent, 'Cyber baseline');
    assert.equal(header.querySelector('.dashboard-eyebrow'), null);
    assert.equal(header.textContent.includes('Synthetic organisation A'), false);
    assert.equal(dom.root.querySelector('.picture-source').textContent,
        'Submitted ' + new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeStyle: 'short',
            timeZone: 'Pacific/Auckland' }).format(new Date(record.updatedAt)) + ' NZ time');
    const provenance = dom.root.querySelector('.ncsc-result-provenance');
    assert.equal(provenance.querySelector('summary').textContent, 'Source and calculation details');
    assert.equal(provenance.getAttribute('open'), null);
    for (const value of [record.assessmentId, 'Synthetic organisation A',
        dom.fixtures.metadata.title, dom.fixtures.metadata.profileRef.profileVersion]) {
        assert.ok(provenance.textContent.includes(value), value);
    }
    for (const hidden of [record.submission.evaluation.outputSha256, record.submission.responseSetSha256, 'SHA-256']) {
        assert.ok(!provenance.textContent.includes(hidden), hidden);
    }
    assert.match(provenance.textContent, /does not check whether answers still reflect the organisation today/);
    assert.match(provenance.textContent, /Scores from different scopes are not combined/);
    dom.controller.destroy();
});

test('same-day choices remain unambiguous without changing exact selected IDs or issuing writes', async () => {
    const template = buildFixtures().tenants[0].assessments[0];
    const ids = ['11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111112',
        '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
    const records = ids.map(assessmentId => ({ ...clone(template), assessmentId }));
    const reads = []; let writes = 0;
    const client = { list: async () => ({ assessments: records, nextAfterAssessmentId: null }),
        read: async id => { reads.push(id); return { assessment: clone(records.find(row => row.assessmentId === id)) }; },
        create: () => writes++, save: () => writes++, submit: () => writes++ };
    const dom = setup({ client }); await flush();
    const picker = dom.root.querySelector('.picture-toolbar').querySelector('select');
    const options = picker.querySelectorAll('option');
    assert.deepEqual(options.map(option => option.value), ids);
    assert.equal(new Set(options.map(option => option.textContent)).size, ids.length);
    assert.equal(options[0].textContent, 'Selected · In progress · ' + ids[0]);
    assert.ok(options[1].textContent.endsWith(ids[1]));
    assert.ok(options[2].textContent.endsWith('22222222…'));
    assert.ok(options[3].textContent.endsWith('33333333…'));
    change(picker, ids[2]); await flush();
    assert.equal(dom.root.querySelector('select').value, ids[2]);
    assert.deepEqual(reads, [ids[0], ids[2]]); assert.equal(writes, 0);
    const provenance = dom.root.querySelector('.ncsc-result-provenance');
    assert.ok(provenance.textContent.includes(ids[2]));
    assert.ok(!provenance.textContent.includes(template.updatedAt));
    assert.equal(dom.root.querySelector('.picture-source').textContent.includes(ids[2]), false);
    dom.controller.destroy();
});

test('the selected scope wraps as one accessible chip per declared line without a duplicate caption', async () => {
    const record = clone(buildFixtures().tenants[0].assessments[0]);
    const long = 'Synthetic head office, two retail sites,\n  the warehouse laptops and every cloud service we pay for each month';
    record.scopePopulation.description = long;
    const dom = setup({ records: [record] }); await flush();
    const chips = dom.root.querySelector('.picture-scope').querySelector('ul');
    assert.deepEqual(chips.querySelectorAll('li').map(chip => chip.textContent), long.split('\n').map(line => line.trim()));
    assert.equal(dom.root.querySelector('.picture-selected-title'), null);
    for (const line of long.split('\n').map(line => line.trim())) assert.equal(dom.root.textContent.split(line).length - 1, 1);
    dom.controller.destroy();
});

test('a single saved choice omits its technical ID while the draft source disclosure preserves it', async () => {
    const record = buildFixtures().tenants[0].assessments[0];
    const dom = setup({ records: [record] }); await flush();
    const option = dom.root.querySelector('.picture-toolbar').querySelector('option');
    assert.equal(option.value, record.assessmentId);
    assert.equal(option.textContent, 'Selected · In progress');
    assert.doesNotMatch(option.textContent, /revision|T\d\d:/);
    assert.equal(dom.root.querySelector('.picture-source').textContent.includes(record.assessmentId), false);
    const provenance = dom.root.querySelector('.ncsc-result-provenance');
    for (const value of [record.assessmentId, dom.fixtures.metadata.title,
        dom.fixtures.metadata.profileRef.profileVersion, 'Synthetic organisation A']) {
        assert.ok(provenance.textContent.includes(value), value);
    }
    assert.match(dom.root.textContent, /In progress/);
    assert.doesNotMatch(dom.root.textContent, /Saved progress is not a score/);
    assert.equal(dom.root.querySelector('.picture-metrics'), null);
    dom.controller.destroy();
});

test('same-time assessments with different scopes have recognisable picker labels', async () => {
    const first = clone(buildFixtures().tenants[0].assessments[0]);
    first.scopePopulation.description = 'Café premises';
    const second = { ...clone(first), assessmentId: 'assessment-online',
        scopePopulation: { description: 'Online shop' } };
    const dom = setup({ records: [first, second] }); await flush();
    const choices = dom.root.querySelector('.picture-toolbar').querySelectorAll('option');
    assert.equal(choices.length, 2);
    assert.ok(choices.some(choice => choice.textContent === 'Selected · In progress'));
    assert.equal(dom.root.querySelector('.picture-scope').querySelector('li').textContent, 'Café premises');
    assert.ok(choices.some(choice => choice.textContent.startsWith('Online shop · ')));
    for (const choice of choices) assert.equal(choice.textContent.includes(choice.value), false);
    dom.controller.destroy();
});

test('two follow-up categories preserve unknown/N/A and profile-ordered saved detail without an always-full evidence list', async () => {
    const record = mixed(), dom = setup({ records: [record] }); await flush();
    const follow = dom.root.querySelector('.picture-follow-up');
    const categories = follow.children.filter(node => node.tagName === 'DETAILS');
    assert.deepEqual(categories.map(node => node.querySelector('summary').textContent),
        ['Unresolved answers · 2', 'Reported implementation gaps · 9']);
    const expected = options => dom.fixtures.metadata.questions.filter(question => {
        const response = record.responses.find(response => response.itemId === question.id);
        return options.includes(response.optionId);
    }).map(question => question.id);
    const ids = category => category.querySelectorAll('article').map(node => node.getAttribute('data-question-id'));
    assert.deepEqual(ids(categories[0]), expected(['unknown', 'not_applicable']));
    assert.deepEqual(ids(categories[1]), expected(['partial', 'no']));
    assert.match(categories[0].textContent, /Not applicable answers count as not yet met, and they stay in your result/);
    assert.doesNotMatch(categories[0].textContent, /reviewer|Reviews are coming soon/);
    assert.doesNotMatch(follow.textContent, /Supporting-evidence gaps|Supporting evidence:|upload/);
    assert.doesNotMatch(follow.textContent, /not a combined total or a risk ranking/);
    assert.ok(categories[0].querySelectorAll('article').every(article => /Saved answer:/.test(article.textContent)));
    assert.equal(follow.querySelectorAll('input').length, 0);
    assert.equal(follow.querySelectorAll('button').length, 0);
    dom.controller.destroy();
});

// A-019: under half answered Yes, Partial or No, Overview does not lead with the range.
// #266's lead-with-lower rewrite is skipped, so the headline stays "Not enough answers".
test.each([[false], [true]])('Overview leads with not enough answers when fewer than half are answered Yes, Partial or No (start action: %s)', async (canStart) => {
    const record = submittedWithResponses(allResponses().map((row, index) => ({ ...row, optionId: index < 1 ? 'yes' : 'unknown' })));
    const dom = setup({ records: [record], options: canStart ? { openCyber: () => {} } : {} }); await flush();
    const primary = dom.root.querySelector('.picture-primary');
    assert.equal(primary.querySelector('h3').textContent, 'Reported implementation');
    assert.equal(primary.querySelector('.picture-large').textContent, 'Not enough answers to estimate yet, confirm your Unknowns first');
    assert.equal(primary.querySelector('.picture-metric-upper'), null);
    assert.match(primary.textContent, /Only 1 of 14 answers are Yes, Partial or No\. Most answers are Unknown or Not applicable, so the range is too wide to be useful\. Range so far: 7\.1%–100\.0%\./);
    // A submitted result is read-only: do not ask the customer to confirm answers.
    assert.doesNotMatch(primary.textContent, /Confirm the Unknown answers|resolved/i);
    if (canStart) assert.match(primary.textContent, /Range so far: 7\.1%–100\.0%\. Start a new assessment once more answers are known\./);
    else assert.doesNotMatch(primary.textContent, /Start a new assessment/);
    dom.controller.destroy();
});

test('zero reported gaps are explicit and do not imply substantiated evidence or control effectiveness', async () => {
    const record = buildFixtures().tenants[0].assessments.find(record => record.status === 'submitted');
    const dom = setup({ records: [record] }); await flush();
    const follow = dom.root.querySelector('.picture-follow-up');
    const categories = follow.children.filter(node => node.tagName === 'DETAILS');
    assert.deepEqual(categories.map(node => node.querySelector('summary').textContent),
        ['Unresolved answers · 0', 'Reported implementation gaps · 0']);
    assert.match(categories[1].textContent, /does not establish control effectiveness/);
    const metrics = dom.root.querySelector('.picture-metrics').children;
    assert.equal(metrics[0].querySelector('button'), null);
    assert.equal(metrics[1].querySelector('button'), null);
    assert.match(metrics[0].textContent, /No reported implementation gaps in this saved assessment/);
    assert.match(metrics[1].textContent, /No unresolved answers in this saved assessment/);
    assert.deepEqual(metricReviews(dom).map(button => button.textContent), []);
    dom.controller.destroy();
});

test('follow-up guidance separates next actions from evidence without changing content or order', async () => {
    const record = mixed(), dom = setup({ records: [record] }); await flush();
    const follow = dom.root.querySelector('.picture-follow-up');
    const result = require('../api/shared/protectedAssets/ncscQuestionnaire')
        .resultModel(record, dom.fixtures.metadata, dom.options.organisationId);
    const questions = new Map(result.domains.flatMap(domain => domain.controls.flatMap(control =>
        control.questions.map(question => [question.itemId, question]))));
    for (const article of follow.querySelectorAll('article')) {
        const question = questions.get(article.getAttribute('data-question-id'));
        const guidance = article.querySelector('details');
        assert.equal(guidance.querySelector('summary').textContent, 'Suggested next actions and useful evidence');
        assert.deepEqual(guidance.querySelectorAll('h5').map(heading => heading.textContent),
            ['Suggested next actions', 'Useful evidence']);
        const lists = guidance.querySelectorAll('ul');
        assert.equal(lists.length, 2);
        assert.deepEqual(lists[0].querySelectorAll('li').map(item => item.textContent), question.actions);
        assert.deepEqual(lists[1].querySelectorAll('li').map(item => item.textContent), question.examples);
    }
    assert.equal(follow.querySelectorAll('button').length, 0);
    assert.equal(follow.querySelectorAll('input').length, 0);
    assert.doesNotMatch(follow.textContent, /Questions follow the profile order\./);
    assert.doesNotMatch(follow.textContent, /uploaded here/);
    dom.controller.destroy();
});

test('legacy Board options cannot expose another presentation mode or navigation action', async () => {
    let opened = 0;
    const dom = setup({ options: { mode: 'board', openBoard: () => opened++ } }); await flush();
    assert.match(dom.root.textContent, /Cyber baseline/);
    assert.match(dom.root.textContent, /What to do next/);
    assert.doesNotMatch(dom.root.textContent, /board snapshot|draft presentation|PDF export|management review/i);
    assert.equal(dom.root.querySelectorAll('select').length, 2);
    assert.equal(dom.root.querySelector('.picture-toolbar').querySelectorAll('select').length, 1);
    assert.equal(dom.root.querySelector('.picture-follow-up-filter').querySelectorAll('select').length, 1);
    assert.equal(dom.root.querySelector('label').textContent, 'Saved assessment');
    assert.deepEqual(dom.root.querySelectorAll('button').map(button => button.textContent),
        ['Refresh', 'Get your board or insurer summary', 'Review 9 implementation gaps', 'Review 2 unresolved answers', 'Copy summary', 'Copy board summary', 'Saved range', 'Unresolved answers', 'Framework starting actions', 'Explain this saved result', 'Clear saved explanation']);
    assert.equal(opened, 0);
});

test('a blank saved assessment is Not started, while a newer unfinished record does not hide the latest submission', async () => {
    const draft = clone(buildFixtures().tenants[0].assessments[0]);
    draft.assessmentId = 'assessment-newer-draft';
    draft.updatedAt = '2099-01-01T00:00:00.000Z';
    draft.status = 'created'; draft.revision = 0; draft.responses = []; draft.submission = null;
    draft.createdAt = draft.updatedAt;
    draft.progress = { total: draft.progress.total, answered: 0, missing: draft.progress.total, unknown: 0, notApplicableClaims: 0 };
    const submitted = mixed();
    const summary = row => { const copy = clone(row); delete copy.responses; delete copy.submission; return copy; };
    const submittedSummary = summary(submitted); submittedSummary.updatedAt = '2020-01-01T00:00:00.000Z';
    let source;
    const client = {
        list: async () => ({ assessments: [summary(draft), submittedSummary], nextAfterAssessmentId: null }),
        read: async id => ({ assessment: clone(id === submitted.assessmentId ? submitted : draft) })
    };
    const dom = setup({ client, options: { onSelection: (_id, kind) => { source = kind; } } });
    await flush();
    assert.equal(dom.root.querySelector('select').value, submitted.assessmentId);
    assert.equal(source, undefined);
    const blank = setup({ client: {
        list: async () => ({ assessments: [summary(draft)], nextAfterAssessmentId: null }),
        read: async () => ({ assessment: clone(draft) })
    } });
    await flush();
    assert.match(blank.root.querySelector('.picture-resume').textContent, /Not started/);
    assert.equal(blank.root.querySelector('option').textContent.includes('Not started'), true);
    const picker = dom.root.querySelector('select');
    change(picker, draft.assessmentId); await flush();
    assert.equal(source, 'user');
    assert.equal(dom.root.querySelector('select').value, draft.assessmentId);
    dom.controller.destroy(); blank.controller.destroy();
});

test('a saved draft shows progress with no submitted score', async () => {
    const record = buildFixtures().tenants[0].assessments[0];
    const dom = setup({ records: [record] }); await flush();
    assert.match(dom.root.textContent, /In progress/);
    assert.doesNotMatch(dom.root.textContent, /Saved progress is not a score/);
    assert.equal(dom.root.querySelectorAll('meter').length, 0);
    assert.doesNotMatch(dom.root.textContent, /Reported implementation|100\.0%/);
});

for (const [kind, record, label] of [
    ['draft', buildFixtures().tenants[0].assessments[0], 'Continue saved assessment'],
    ['submission', mixed(), 'View saved assessment']
]) test(`the selected ${kind} action carries its exact saved record, without a mutation`, async () => {
    const opened = [];
    const dom = setup({ records: [record], options: { openCyber: id => opened.push(id) } }); await flush();
    assert.deepEqual(opened, []);
    if (kind === 'draft') {
        const resume = dom.root.querySelector('.picture-resume');
        assert.ok(dom.root.children.indexOf(resume) < dom.root.children.indexOf(dom.root.querySelector('.picture-toolbar')));
        assert.equal(resume.querySelector('progress').value, record.progress.answered);
        assert.equal(resume.querySelector('progress').max, record.progress.total);
        assert.ok(resume.textContent.includes(record.scopePopulation.description));
    }
    click(dom, label);
    assert.deepEqual(opened, [record.assessmentId]);
    assert.equal(dom.root.querySelectorAll('input').length, 0);
    assert.doesNotMatch(dom.root.textContent, /Choose this assessment from/);
    dom.controller.destroy();
});

test('an old saved-record action cannot open after a refresh or destruction', async () => {
    const opened = [], record = mixed(); let release;
    const client = { list: async () => ({ assessments: [record], nextAfterAssessmentId: null }),
        read: async () => ({ assessment: record }) };
    const dom = setup({ client, options: { openCyber: id => opened.push(id) } }); await flush();
    const old = dom.root.querySelectorAll('button').find(button => button.textContent === 'View saved assessment');
    client.list = () => new Promise(done => { release = done; });
    click(dom, 'Refresh'); await flush(); old.click();
    assert.deepEqual(opened, []);
    dom.controller.destroy(); old.click();
    release({ assessments: [record], nextAfterAssessmentId: null }); await flush();
    assert.deepEqual(opened, []); assert.equal(dom.root.textContent, '');
});

test('#724: a consultant sees organisation wording, not owner wording, on first use and above the gaps', async () => {
    let opened = 0; const empty = setup({ records: [], accountType: 'consultant', options: { openCyber: () => opened++ } }); await flush();
    assert.match(empty.root.textContent, /Start this organisation's cyber check/);
    assert.match(empty.root.textContent, /Answer questions about this organisation to see where it stands and what to fix first\./);
    assert.doesNotMatch(empty.root.textContent, /your business|where you stand|Start your cyber check|your organisation/);
    assert.match(empty.root.textContent, /Set up the organisation/);
    click(empty, "Start this organisation's cyber check"); assert.equal(opened, 1);
    empty.controller.destroy();
    const withGaps = setup({ accountType: 'consultant' }); await flush();
    assert.match(withGaps.root.querySelector('.picture-gap-help').textContent, /^You can plan these with this organisation in the Improvement Plan\.$/);
    assert.doesNotMatch(withGaps.root.querySelector('.picture-ranked-gaps').textContent, /No Fries can help you fix any of these/);
    assert.ok(withGaps.root.querySelector('.picture-summary'));
    assert.equal(withGaps.root.querySelector('.picture-next-steps-help'), null);
    withGaps.controller.destroy();
    // A company account keeps the owner wording.
    const company = setup({ accountType: 'company' }); await flush();
    const companyHelp = company.root.querySelector('.picture-gap-help');
    assert.match(companyHelp.textContent, /^No Fries can help you fix any of these\.\s+Talk to us about Managed IT$/);
    // #1092: the line links to a Managed IT enquiry.
    assert.equal(companyHelp.querySelector('a').href, '/contact.html?service=managed_it');
    company.controller.destroy();
});

test('empty organisation has an actionable baseline state and no invented zero score', async () => {
    let opened = 0; const dom = setup({ records: [], options: { openCyber: () => opened++ } }); await flush();
    assert.match(dom.root.textContent, /No saved assessments yet/); assert.doesNotMatch(dom.root.textContent, /0\.0%/);
    assert.match(dom.root.textContent, /Start your cyber check/);
    assert.doesNotMatch(dom.root.textContent, /baseline/i);
    assert.equal(dom.root.querySelectorAll('.picture-first-use-step').length, 4);
    // #708: a checklist with progress; organisation set-up is already done.
    assert.equal(dom.root.querySelector('.picture-first-use-progress').textContent, '1 of 4 steps done');
    assert.equal(dom.root.querySelector('.picture-first-use-steps').getAttribute('aria-label'), 'Getting started, 1 of 4 steps done');
    const done = dom.root.querySelectorAll('.picture-first-use-step-done');
    assert.equal(done.length, 1);
    assert.match(done[0].textContent, /^✓ ?Set up your organisation ?Done\./);
    const action = dom.root.querySelector('.picture-first-use-action');
    // The one action comes straight after the introduction, before the steps.
    const section = dom.root.querySelector('.picture-first-use');
    assert.ok(section.children.indexOf(action) < section.children.indexOf(section.querySelector('.picture-first-use-steps')));
    assert.equal(dom.root.querySelectorAll('button').length, 1);
    click(dom, 'Start your cyber check'); assert.equal(opened, 1);
    dom.root.replaceChildren(); action.click(); assert.equal(opened, 1);
    dom.controller.destroy(); action.click(); assert.equal(opened, 1);
});

test('first-use journey waits for a successful empty list and never masks a carried selection', async () => {
    let releaseList, releaseRead;
    const list = new Promise(resolve => { releaseList = resolve; });
    const read = new Promise(resolve => { releaseRead = resolve; });
    const record = mixed();
    const dom = setup({ client: { list: () => list, read: () => read },
        options: { initialAssessmentId: record.assessmentId, openCyber: () => {} } });
    assert.equal(dom.root.querySelector('.picture-first-use'), null);
    releaseList({ assessments: [], nextAfterAssessmentId: null }); await flush();
    assert.equal(dom.root.querySelector('.picture-first-use'), null);
    releaseRead({ assessment: record }); await flush();
    assert.equal(dom.root.querySelector('.picture-first-use'), null);
    assert.ok(dom.root.querySelector('.picture-metrics'));
});

test('first-use journey is not shown when the assessment read fails or action is unavailable', async () => {
    const failed = setup({ client: { list: async () => { throw new Error('offline'); }, read: async () => {} },
        options: { openCyber: () => {} } });
    await flush();
    assert.equal(failed.root.querySelector('.picture-first-use'), null);
    assert.match(failed.root.textContent, /could not be confirmed/);
    const noAction = setup({ records: [] }); await flush();
    assert.ok(noAction.root.querySelector('.picture-first-use'));
    assert.equal(noAction.root.querySelectorAll('button').length, 0);
});

for (const mutation of [record => { record.submission.evaluation.provenance.organisationId = 'foreign'; },
    record => { record.submission.evaluation.attainment.lowerDisplay = '99.9%'; },
    record => { const coverage = record.submission.evaluation.evidence.substantiatedCoverage;
        coverage.denominator = 0; coverage.percentTenths = null; coverage.display = null; },
    record => { record.submission.evaluation.provenance.evaluatorVersion = 'unsupported'; }]) {
    test('foreign, altered or unsupported result never becomes an organisation score', async () => {
        const record = clone(mixed()); mutation(record); const dom = setup({ records: [record] }); await flush();
        assert.equal(dom.root.querySelectorAll('meter').length, 0);
        assert.doesNotMatch(dom.root.textContent, /46\.4%|99\.9%/);
        assert.match(dom.root.textContent, /unavailable|could not be confirmed/);
        assert.equal(dom.root.querySelector('.picture-follow-up'), null);
    });
}

test('pagination is explicit and does not label the loaded subset as the latest organisation result', async () => {
    const fixtures = buildFixtures(); const dom = setup({ records: fixtures.tenants[0].assessments }); await flush();
    assert.match(dom.root.textContent, /not a complete organisation history/);
    assert.equal(dom.root.querySelector('.picture-toolbar').querySelectorAll('option').length, 2);
    click(dom, 'Load more'); await flush();
    assert.equal(dom.root.querySelector('.picture-toolbar').querySelectorAll('option').length, 3);
    assert.doesNotMatch(dom.root.textContent, /not a complete organisation history/);
});

test('Overview reloads the chosen baseline even when it is outside the first list page', async () => {
    const fixtures = buildFixtures(); let selected;
    const dom = setup({ records: fixtures.tenants[0].assessments,
        options: { initialAssessmentId: 'assessment-submitted', onSelection: id => { selected = id; } } });
    await flush();
    assert.match(dom.root.textContent, /Reported implementation/);
    assert.match(dom.root.textContent, /100\.0%/);
    assert.equal(selected, 'assessment-submitted');
    assert.equal(dom.root.querySelector('select').value, 'assessment-submitted');
    assert.match(dom.root.textContent, /not a complete organisation history/);
});

test('a carried selection is not authority and cannot restore a revoked assessment', async () => {
    const record = mixed(); let reads = 0;
    const client = { list: async () => ({ assessments: [], nextAfterAssessmentId: null }),
        read: async id => { reads++; assert.equal(id, record.assessmentId); throw { statusCode: 403 }; } };
    const dom = setup({ client, options: { initialAssessmentId: record.assessmentId } }); await flush();
    assert.equal(reads, 1); assert.match(dom.root.textContent, /unavailable/);
    assert.doesNotMatch(dom.root.textContent, /46\.4%|assessment-mixed/);
});

test('destroy aborts both list and detail reads and ignores late results', async () => {
    for (const phase of ['list', 'read']) {
        const record = mixed(); let resolve, signal;
        const summary = clone(record); delete summary.responses; delete summary.submission; delete summary.scopePopulation;
        const client = {
            list(input) { if (phase === 'list') { signal = input.signal; return new Promise(done => { resolve = done; }); }
                return Promise.resolve({ assessments: [summary], nextAfterAssessmentId: null }); },
            read(_id, settings) { signal = settings.signal; return new Promise(done => { resolve = done; }); }
        };
        const dom = setup({ client }); await flush(); dom.controller.destroy();
        assert.equal(signal.aborted, true);
        resolve(phase === 'list' ? { assessments: [summary], nextAfterAssessmentId: null } : { assessment: record }); await flush();
        assert.equal(dom.root.textContent, '');
    }
});

test('revoked access clears results and record names; retry does not disclose cached figures', async () => {
    const record = mixed(); let denied = false;
    const client = { list: async () => ({ assessments: [record], nextAfterAssessmentId: null }),
        read: async () => { if (denied) throw { statusCode: 403 }; return { assessment: record }; } };
    const dom = setup({ client }); await flush(); assert.match(dom.root.textContent, /46\.4%/);
    denied = true; click(dom, 'Refresh'); await flush();
    assert.doesNotMatch(dom.root.textContent, /46\.4%|assessment-mixed|Synthetic office/);
    assert.match(dom.root.textContent, /unavailable/);
    assert.equal(dom.root.querySelectorAll('button').length, 0);
});

test('D-004: a scope written one item per line is shown as a readable list without changing the saved text', async () => {
    const record = clone(buildFixtures().tenants[0].assessments[0]);
    record.scopePopulation.description = 'Included: 12 staff and their laptops\n- Included: Auckland office\n\nExcluded: warehouse systems';
    const dom = setup({ records: [record] }); await flush();
    const items = dom.root.querySelector('.picture-scope').querySelectorAll('li').map(item => item.textContent);
    assert.deepEqual(items, ['Included: 12 staff and their laptops', 'Included: Auckland office', 'Excluded: warehouse systems']);
    assert.equal(record.scopePopulation.description, 'Included: 12 staff and their laptops\n- Included: Auckland office\n\nExcluded: warehouse systems');
});

test('a one-line scope has one chip in the same accessible list as a multiline scope', async () => {
    const record = clone(buildFixtures().tenants[0].assessments[0]);
    record.scopePopulation.description = 'Whole organisation';
    const dom = setup({ records: [record] }); await flush();
    const scope = dom.root.querySelector('.picture-scope');
    assert.deepEqual(scope.querySelector('ul').querySelectorAll('li').map(chip => chip.textContent), ['Whole organisation']);
});

test('scope text is rendered as text and leaving a destroyed picture is inert', async () => {
    const record = clone(buildFixtures().tenants[0].assessments[0]);
    record.scopePopulation.description = '<img src=x onerror=alert(1)> Synthetic scope';
    const dom = setup({ records: [record] }); await flush();
    assert.ok(dom.root.textContent.includes(record.scopePopulation.description));
    assert.equal(dom.root.querySelectorAll('img').length, 0);
    let left = 0; assert.equal(await dom.controller.requestLeave(() => left++), true); assert.equal(left, 1);
    dom.controller.destroy(); assert.equal(await dom.controller.requestLeave(() => left++), false); assert.equal(left, 1);
});


test('changing saved assessment by keyboard restores selection focus after the fresh read', async () => {
    const fixtures = buildFixtures(), dom = setup({ records: fixtures.tenants[0].assessments }); await flush();
    const picker = dom.root.querySelector('select'); picker.focus(); picker.value = 'assessment-b';
    for (const callback of picker.events.change || []) callback();
    await flush();
    assert.equal(dom.document.activeElement, dom.root.querySelector('select'));
    assert.equal(dom.document.activeElement.value, 'assessment-b');
    assert.match(dom.root.textContent, /responses saved/);
});


test('refresh preserves a selected assessment outside the refreshed first page', async () => {
    const fixtures = buildFixtures(), dom = setup({ records: fixtures.tenants[0].assessments }); await flush();
    click(dom, 'Load more'); await flush();
    const picker = dom.root.querySelector('select'); picker.value = 'assessment-submitted';
    for (const callback of picker.events.change || []) callback();
    await flush(); assert.match(dom.root.textContent, /100\.0%/);
    click(dom, 'Refresh'); await flush();
    assert.equal(dom.root.querySelector('select').value, 'assessment-submitted');
    assert.match(dom.root.textContent, /100\.0%/);
    assert.match(dom.root.textContent, /not a complete organisation history/);
});


test('refresh and exhausted pagination preserve a useful keyboard focus target', async () => {
    const fixtures = buildFixtures(), dom = setup({ records: fixtures.tenants[0].assessments }); await flush();
    let control = dom.root.querySelectorAll('button').find(value => value.textContent === 'Refresh');
    control.focus(); control.click(); await flush();
    assert.equal(dom.document.activeElement.textContent, 'Refresh');
    control = dom.root.querySelectorAll('button').find(value => value.textContent === 'Load more');
    control.focus(); control.click(); await flush();
    assert.equal(dom.document.activeElement, dom.root.querySelector('select'));
});

test('retry restores focus to a surviving control after successful recovery', async () => {
    const record = mixed(); let failed = true;
    const client = { list: async () => ({ assessments: [record], nextAfterAssessmentId: null }),
        read: async () => { if (failed) throw { statusCode: 503 }; return { assessment: record }; } };
    const dom = setup({ client }); await flush();
    const retry = dom.root.querySelectorAll('button').find(value => value.textContent === 'Retry');
    retry.focus(); failed = false; retry.click(); await flush();
    assert.equal(dom.document.activeElement, dom.root.querySelector('select'));
    assert.match(dom.root.textContent, /46\.4%/);
});

for (const append of [false, true]) test(`Retry repeats a failed ${append ? 'next page' : 'refresh'} request before showing results`, async () => {
    const record = mixed(), next = clone(record); next.assessmentId = 'assessment-next';
    const requests = []; let fail = false, recovered = false, reads = 0;
    const client = {
        list: async input => {
            requests.push(input.afterAssessmentId);
            if (fail) throw { statusCode: 503 };
            return { assessments: recovered ? (append ? [next] : [record, next]) : [record],
                nextAfterAssessmentId: recovered ? null : record.assessmentId };
        },
        read: async () => { reads++; return { assessment: record }; }
    };
    const dom = setup({ client }); await flush();
    fail = true; click(dom, append ? 'Load more' : 'Refresh'); await flush();
    assert.equal(dom.root.querySelector('.picture-metrics'), null);
    assert.equal(reads, 1);
    const retry = dom.root.querySelectorAll('button').find(button => button.textContent === 'Retry');
    retry.focus(); fail = false; recovered = true; retry.click(); await flush();
    assert.deepEqual(requests, [null, append ? record.assessmentId : null, append ? record.assessmentId : null]);
    assert.equal(reads, 2);
    assert.equal(dom.root.querySelector('.picture-toolbar').querySelectorAll('option').length, 2);
    assert.equal(dom.root.querySelector('select').value, record.assessmentId);
    assert.equal(dom.document.activeElement, dom.root.querySelector('select'));
    assert.ok(!dom.root.querySelectorAll('button').some(button => ['Retry', 'Load more'].includes(button.textContent)));
    assert.match(dom.root.textContent, /46\.4%–60\.7%/);
    dom.controller.destroy();
});

test('Retry repeats an initial list failure even with a carried assessment selection', async () => {
    const record = mixed(); let fail = true, lists = 0, reads = 0;
    const client = {
        list: async () => { lists++; if (fail) throw { statusCode: 503 };
            return { assessments: [record], nextAfterAssessmentId: null }; },
        read: async () => { reads++; return { assessment: record }; }
    };
    const dom = setup({ client, options: { initialAssessmentId: record.assessmentId } }); await flush();
    assert.equal(reads, 0); fail = false; click(dom, 'Retry'); await flush();
    assert.equal(lists, 2); assert.equal(reads, 1);
    assert.match(dom.root.textContent, /46\.4%–60\.7%/);
    dom.controller.destroy();
});

test('a denied list retry clears saved results and remains inert after destruction', async () => {
    const record = mixed(); let fail = false, denied = false, lists = 0, reads = 0;
    const client = {
        list: async () => { lists++; if (fail) throw { statusCode: denied ? 403 : 503 };
            return { assessments: [record], nextAfterAssessmentId: null }; },
        read: async () => { reads++; return { assessment: record }; }
    };
    const dom = setup({ client }); await flush();
    fail = true; click(dom, 'Refresh'); await flush();
    const retry = dom.root.querySelectorAll('button').find(button => button.textContent === 'Retry');
    denied = true; retry.click(); await flush();
    assert.equal(lists, 3); assert.equal(reads, 1);
    assert.doesNotMatch(dom.root.textContent, /46\.4%|assessment-mixed|Synthetic office/);
    assert.equal(dom.root.querySelectorAll('button').length, 0);
    dom.controller.destroy(); retry.click(); await flush();
    assert.equal(lists, 3); assert.equal(reads, 1); assert.equal(dom.root.textContent, '');
});

test('follow-up domain filtering preserves saved scores, profile order and keyboard focus without reads or writes', async () => {
    const record = mixed(), saved = clone(record); let lists = 0, reads = 0, writes = 0;
    const client = { list: async () => { lists++; return { assessments: [record], nextAfterAssessmentId: null }; },
        read: async () => { reads++; return { assessment: record }; },
        save: async () => { writes++; }, submit: async () => { writes++; }, create: async () => { writes++; } };
    const dom = setup({ client }); await flush();
    const { follow, filter, categories } = followUp(dom);
    const label = follow.querySelector('label');
    assert.equal(label.textContent, 'Filter follow-up by NCSC function'); assert.equal(label.htmlFor, filter.id);
    assert.equal(filter.getAttribute('aria-describedby'), null);
    assert.equal(filter.value, '');
    assert.deepEqual(filter.querySelectorAll('option').map(option => [option.value, option.textContent]),
        [['', 'All functions'], ...dom.fixtures.metadata.domains.map(domain => [domain.id, domain.title])]);
    assert.doesNotMatch(follow.textContent, /Assessment scores and totals stay unchanged/);
    const status = follow.querySelector('.picture-follow-up-status');
    assert.equal(status.getAttribute('role'), 'status'); assert.equal(status.getAttribute('aria-live'), 'polite');
    const metrics = dom.root.querySelector('.picture-metrics'), metricText = metrics.textContent;
    const meters = dom.root.querySelectorAll('meter').map(meter => [meter.value, meter.getAttribute('aria-valuetext')]);
    const originalSummaries = categories.map(category => category.querySelector('summary').textContent);
    const originals = categories.map(category => category.querySelectorAll('article'));
    const controls = new Map(dom.fixtures.metadata.controls.map(control => [control.id, control.domainId]));
    const questionDomains = new Map(dom.fixtures.metadata.questions.map(question => [question.id, controls.get(question.controlId)]));
    categories.forEach(category => { category.open = true; });
    originals[1][0].querySelector('details').open = true;
    filter.focus();
    for (const domain of dom.fixtures.metadata.domains) {
        change(filter, domain.id);
        assert.equal(dom.document.activeElement, filter); assert.equal(follow.querySelector('select'), filter);
        categories.forEach((category, index) => {
            const articles = category.querySelectorAll('article');
            assert.deepEqual(articles, originals[index]); assert.equal(category.open, true);
            const ids = articles.filter(article => !article.hidden).map(article => article.getAttribute('data-question-id'));
            assert.deepEqual(ids, originals[index].map(article => article.getAttribute('data-question-id')).filter(id => questionDomains.get(id) === domain.id));
            assert.equal(category.querySelector('summary').textContent, originalSummaries[index].split(' · ')[0] + ' · ' + ids.length + ' of ' + articles.length + ' shown');
        });
        assert.ok(status.textContent.includes(domain.title));
        assert.equal(dom.root.querySelector('.picture-metrics'), metrics); assert.equal(metrics.textContent, metricText);
        assert.deepEqual(dom.root.querySelectorAll('meter').map(meter => [meter.value, meter.getAttribute('aria-valuetext')]), meters);
    }
    change(filter, '');
    assert.deepEqual(categories.map(category => category.querySelector('summary').textContent), originalSummaries);
    assert.ok(follow.querySelectorAll('article').every(article => !article.hidden));
    assert.equal(originals[1][0].querySelector('details').open, true);
    assert.equal(status.textContent, 'Showing all functions.');
    assert.equal(lists, 1); assert.equal(reads, 1); assert.equal(writes, 0); assert.deepEqual(record, saved);
    dom.controller.destroy();
});

test('domain categories explicitly show no matches without presenting empty lists as no assessment gaps', async () => {
    const dom = setup(); await flush();
    const { follow, filter, categories } = followUp(dom);
    change(filter, 'guide-govern');
    assert.equal(categories[0].querySelector('summary').textContent, 'Unresolved answers · 0 of 2 shown');
    assert.equal(categories[1].querySelector('summary').textContent, 'Reported implementation gaps · 0 of 9 shown');
    assert.equal(categories.length, 2);
    for (const category of categories) {
        const empty = category.querySelector('.picture-follow-up-empty');
        assert.equal(empty.hidden, false); assert.match(empty.textContent, /No follow-up items in this function for this category/);
    }
    assert.match(dom.root.querySelector('.picture-metrics').textContent, /1 marked not applicable\./);
    const before = follow.textContent, visibility = follow.querySelectorAll('article').map(article => article.hidden);
    change(filter, 'unrecognised-domain');
    assert.equal(follow.textContent, before); assert.deepEqual(follow.querySelectorAll('article').map(article => article.hidden), visibility);
    change(filter, '');
    assert.ok(categories.every(category => category.querySelector('.picture-follow-up-empty').hidden));
    dom.controller.destroy();
});

test('a filter resets after refresh and its replaced callbacks cannot change old or current lists', async () => {
    const record = mixed(); let release;
    const client = { list: async () => ({ assessments: [record], nextAfterAssessmentId: null }), read: async () => ({ assessment: record }) };
    const dom = setup({ client }); await flush();
    const { follow, filter } = followUp(dom); change(filter, 'guide-govern');
    const before = follow.textContent, visibility = follow.querySelectorAll('article').map(article => article.hidden);
    client.list = () => new Promise(done => { release = done; });
    click(dom, 'Refresh');
    change(filter, 'prevent-protect');
    assert.equal(dom.root.querySelector('.picture-follow-up'), null);
    assert.equal(follow.textContent, before); assert.deepEqual(follow.querySelectorAll('article').map(article => article.hidden), visibility);
    release({ assessments: [record], nextAfterAssessmentId: null }); await flush();
    const current = followUp(dom); assert.notEqual(current.filter, filter); assert.equal(current.filter.value, '');
    assert.ok(current.follow.querySelectorAll('article').every(article => !article.hidden));
    const currentText = current.follow.textContent;
    change(filter, 'respond-recover');
    assert.equal(follow.textContent, before); assert.equal(current.follow.textContent, currentText);
    dom.controller.destroy();
});

test('switching saved assessments discards the domain filter and ignores old filter events', async () => {
    const record = mixed(), other = buildFixtures().tenants[0].assessments.find(item => item.status === 'submitted');
    let reads = 0;
    const client = { list: async () => ({ assessments: [record, other], nextAfterAssessmentId: null }),
        read: async id => { reads++; return { assessment: id === record.assessmentId ? record : other }; } };
    const dom = setup({ client, options: { initialAssessmentId: record.assessmentId } }); await flush();
    const old = followUp(dom); change(old.filter, 'guide-govern'); const oldText = old.follow.textContent;
    change(dom.root.querySelector('.picture-toolbar').querySelector('select'), other.assessmentId); await flush();
    const current = followUp(dom); assert.equal(current.filter.value, '');
    assert.match(dom.root.querySelector('.picture-metrics').textContent, /100\.0%/);
    const currentText = current.follow.textContent;
    change(old.filter, 'prevent-protect');
    assert.equal(old.follow.textContent, oldText); assert.equal(current.follow.textContent, currentText); assert.equal(reads, 2);
    dom.controller.destroy();
});

for (const stop of ['denial', 'destroy']) test(`old domain-filter callbacks cannot restore saved data after ${stop}`, async () => {
    const record = mixed(); let denied = false, reads = 0;
    const client = { list: async () => ({ assessments: [record], nextAfterAssessmentId: null }),
        read: async () => { reads++; if (denied) throw { statusCode: 403 }; return { assessment: record }; } };
    const dom = setup({ client }); await flush();
    const old = followUp(dom); change(old.filter, 'guide-govern'); const oldText = old.follow.textContent;
    if (stop === 'denial') { denied = true; click(dom, 'Refresh'); await flush(); } else dom.controller.destroy();
    const currentText = dom.root.textContent, count = reads;
    change(old.filter, 'prevent-protect');
    assert.equal(old.follow.textContent, oldText); assert.equal(dom.root.textContent, currentText); assert.equal(reads, count);
    assert.equal(dom.root.querySelector('.picture-follow-up'), null);
    assert.doesNotMatch(dom.root.textContent, /assessment-mixed|Synthetic office|46\.4%/);
    dom.controller.destroy();
});

for (const target of ['control', 'toolbar', 'follow-up']) test(`a detached ${target} cannot apply domain changes to remaining lists`, async () => {
    const dom = setup(); await flush(); const { follow, filter } = followUp(dom);
    change(filter, 'guide-govern');
    const summaries = follow.querySelectorAll('.ncsc-result-domain').map(category => category.querySelector('summary').textContent);
    const visibility = follow.querySelectorAll('article').map(article => article.hidden);
    if (target === 'control') filter.remove(); else if (target === 'toolbar') filter.parentElement.remove(); else follow.remove();
    change(filter, 'prevent-protect');
    assert.deepEqual(follow.querySelectorAll('.ncsc-result-domain').map(category => category.querySelector('summary').textContent), summaries);
    assert.deepEqual(follow.querySelectorAll('article').map(article => article.hidden), visibility);
    dom.controller.destroy();
});

test('metric review actions reveal all matching items and focus the correct native category without changing saved totals', async () => {
    const record = mixed(); let reads = 0, lists = 0, writes = 0;
    const client = { list: async () => { lists++; return { assessments: [record], nextAfterAssessmentId: null }; },
        read: async () => { reads++; return { assessment: record }; },
        create: () => writes++, save: () => writes++, submit: () => writes++ };
    const dom = setup({ client }); await flush();
    const { follow, filter, categories } = followUp(dom);
    const metricText = dom.root.querySelector('.picture-metrics').textContent;
    const questionIds = categories.map(category => category.querySelectorAll('article').map(article => article.getAttribute('data-question-id')));
    const actions = metricReviews(dom);
    assert.deepEqual(actions.map(control => control.textContent),
        ['Review 9 implementation gaps', 'Review 2 unresolved answers']);
    let changeEvents = 0; filter.addEventListener('change', () => changeEvents++);
    for (const [index, categoryIndex] of [[0, 1], [1, 0]]) {
        const control = actions[index], category = categories[categoryIndex];
        assert.equal(control.parentElement.querySelector('h3').textContent,
            ['Reported implementation', 'Questions submitted'][index]);
        assert.equal(control.tagName, 'BUTTON'); assert.equal(control.type, 'button');
        assert.equal(control.classList.contains('dashboard-button-secondary'), true);
        assert.equal(control.getAttribute('aria-controls'), category.id);
        change(filter, 'guide-govern'); categories.forEach(item => { item.open = false; });
        const eventsBefore = changeEvents;
        assert.ok(follow.querySelectorAll('article').some(article => article.hidden));
        control.focus(); control.click();
        assert.deepEqual(categories.map(item => item.open), categories.map((_, i) => i === categoryIndex));
        assert.equal(dom.document.activeElement, category.querySelector('summary'));
        assert.equal(filter.value, ''); assert.equal(changeEvents, eventsBefore);
        assert.equal(follow.querySelector('.picture-follow-up-status').textContent, 'Showing all functions.');
        assert.deepEqual(categories.map(item => item.querySelectorAll('article').filter(article => !article.hidden)
            .map(article => article.getAttribute('data-question-id'))), questionIds);
        assert.ok(categories.every(item => item.querySelector('.picture-follow-up-empty').hidden));
        assert.deepEqual(categories.map(item => item.querySelector('summary').textContent),
            ['Unresolved answers · 2', 'Reported implementation gaps · 9']);
        assert.equal(dom.root.querySelector('.picture-metrics').textContent, metricText);
    }
    assert.equal(lists, 1); assert.equal(reads, 1); assert.equal(writes, 0); dom.controller.destroy();
});

for (const target of ['control', 'category', 'filter', 'toolbar', 'follow-up']) test(`detached metric-review ${target} cannot reset filters or move focus`, async () => {
    const dom = setup(); await flush(); const { follow, filter, categories } = followUp(dom);
    const reviews = metricReviews(dom); change(filter, 'guide-govern');
    const text = follow.textContent, visibility = follow.querySelectorAll('article').map(article => article.hidden);
    const elsewhere = dom.document.createElement('button'); elsewhere.focus();
    if (target === 'control') reviews.forEach(control => control.remove());
    else if (target === 'category') categories.forEach(category => category.remove());
    else if (target === 'filter') filter.remove();
    else if (target === 'toolbar') filter.parentElement.remove();
    else follow.remove();
    reviews.forEach(control => control.click());
    assert.equal(filter.value, 'guide-govern'); assert.equal(dom.document.activeElement, elsewhere);
    assert.ok(categories.every(category => !category.open));
    if (target !== 'category' && target !== 'toolbar' && target !== 'filter') assert.equal(follow.textContent, text);
    assert.deepEqual(categories.flatMap(category => category.querySelectorAll('article').map(article => article.hidden)), visibility);
    dom.controller.destroy();
});

for (const transition of ['refresh', 'selection', 'remount']) test(`old metric-review controls rebound after ${transition} cannot act on either saved result`, async () => {
    const first = mixed(), second = buildFixtures().tenants[0].assessments.find(record => record.status === 'submitted');
    let reads = 0, lists = 0;
    const client = { list: async () => { lists++; return { assessments: [first, second], nextAfterAssessmentId: null }; },
        read: async assessmentId => { reads++; return { assessment: assessmentId === first.assessmentId ? first : second }; } };
    const dom = setup({ client, options: { initialAssessmentId: first.assessmentId } }); await flush();
    const old = followUp(dom), oldMetrics = dom.root.querySelector('.picture-metrics'), reviews = metricReviews(dom);
    change(old.filter, 'guide-govern'); const oldText = old.follow.textContent;
    if (transition === 'refresh') click(dom, 'Refresh');
    else if (transition === 'selection') change(dom.root.querySelector('.picture-toolbar').querySelector('select'), second.assessmentId);
    else dom.controller = picture.mount(dom.root, { ...dom.options, initialAssessmentId: second.assessmentId });
    await flush();
    const current = followUp(dom), currentText = current.follow.textContent;
    // Reattaching old controls and their targets must not defeat epoch/source binding.
    dom.root.append(oldMetrics, old.follow);
    const elsewhere = dom.document.createElement('button'); elsewhere.focus();
    const requests = [lists, reads]; reviews.forEach(control => control.click());
    assert.equal(old.filter.value, 'guide-govern'); assert.equal(old.follow.textContent, oldText);
    assert.equal(current.filter.value, ''); assert.equal(current.follow.textContent, currentText);
    assert.ok([...old.categories, ...current.categories].every(category => !category.open));
    assert.equal(dom.document.activeElement, elsewhere); assert.deepEqual([lists, reads], requests);
    dom.controller.destroy();
});

function expectedImprovementSelection(record) {
    return { assessmentId: record.assessmentId, revision: record.revision, revisionSha256: record.revisionSha256,
        profileRef: clone(record.profileRef), outputSha256: record.submission.evaluation.outputSha256 };
}
function planButton(dom) {
    return dom.root.querySelectorAll('button').find(button => button.textContent === 'Plan improvements for this assessment');
}

test('the optional planning action carries only the exact freshly validated selected submission binding', async () => {
    const first = mixed(), second = buildFixtures().tenants[0].assessments.find(record => record.status === 'submitted');
    const opened = []; let reads = 0;
    const client = { list: async () => ({ assessments: [first, second], nextAfterAssessmentId: null }),
        read: async id => { reads++; return { assessment: id === first.assessmentId ? first : second }; } };
    const dom = setup({ client, options: { initialAssessmentId: first.assessmentId, openImprovement: value => opened.push(value) } });
    await flush(); assert.deepEqual(opened, []);
    const old = planButton(dom); assert.ok(old); assert.equal(old.type, 'button'); old.focus(); old.click();
    assert.deepEqual(opened, [expectedImprovementSelection(first)]);
    assert.deepEqual(Object.keys(opened[0]).sort(), ['assessmentId', 'outputSha256', 'profileRef', 'revision', 'revisionSha256']);
    assert.equal(Object.isFrozen(opened[0]), true); assert.equal(Object.isFrozen(opened[0].profileRef), true);
    assert.notEqual(opened[0].profileRef, first.profileRef);
    change(dom.root.querySelector('.picture-toolbar').querySelector('select'), second.assessmentId); await flush();
    old.click(); assert.equal(opened.length, 1);
    planButton(dom).click(); assert.deepEqual(opened[1], expectedImprovementSelection(second));
    assert.equal(reads, 2); dom.controller.destroy();
});

test('planning stays absent without the host callback and cannot be enabled by later option mutation', async () => {
    const dom = setup(); await flush(); assert.equal(planButton(dom), undefined);
    let opened = 0; dom.options.openImprovement = () => opened++;
    click(dom, 'Refresh'); await flush(); assert.equal(planButton(dom), undefined); assert.equal(opened, 0);
    assert.ok(dom.root.querySelectorAll('button').some(button => button.textContent === 'Review 2 unresolved answers'));
    dom.controller.destroy();
});

test('draft, unavailable results and incomplete revision bindings do not expose a planning callback', async () => {
    const draft = buildFixtures().tenants[0].assessments[0];
    const altered = clone(mixed()); altered.submission.evaluation.provenance.organisationId = 'foreign';
    const incomplete = clone(mixed()); delete incomplete.revisionSha256;
    for (const record of [draft, altered, incomplete]) {
        const opened = [], client = { list: async () => ({ assessments: [record], nextAfterAssessmentId: null }),
            read: async () => ({ assessment: record }) };
        const dom = setup({ client, options: { openImprovement: value => opened.push(value) } }); await flush();
        assert.equal(planButton(dom), undefined); assert.deepEqual(opened, []); dom.controller.destroy();
    }
});

test('refresh and destruction retire saved-result actions before any late response can restore them', async () => {
    const record = mixed(), opened = []; let release;
    const client = { list: async () => ({ assessments: [record], nextAfterAssessmentId: null }),
        read: async () => ({ assessment: record }) };
    const dom = setup({ client, options: { openImprovement: value => opened.push(value) } }); await flush();
    const oldPlan = planButton(dom), oldReviews = metricReviews(dom), oldCategories = followUp(dom).categories;
    client.list = () => new Promise(done => { release = done; });
    click(dom, 'Refresh'); oldPlan.click(); oldReviews.forEach(control => control.click());
    assert.deepEqual(opened, []); assert.ok(oldCategories.every(category => !category.open));
    dom.controller.destroy(); oldPlan.click(); oldReviews.forEach(control => control.click());
    release({ assessments: [record], nextAfterAssessmentId: null }); await flush();
    assert.deepEqual(opened, []); assert.equal(dom.root.textContent, ''); assert.ok(oldCategories.every(category => !category.open));
});

test('a late unselected submission cannot replace the current planning source or revive its old controls', async () => {
    const first = mixed(), second = buildFixtures().tenants[0].assessments.find(record => record.status === 'submitted');
    const opened = []; let release;
    const client = { list: async () => ({ assessments: [first, second], nextAfterAssessmentId: null }),
        read: id => id === first.assessmentId ? new Promise(done => { release = done; }) : Promise.resolve({ assessment: second }) };
    const dom = setup({ client, options: { initialAssessmentId: first.assessmentId, openImprovement: value => opened.push(value) } });
    await flush(); assert.equal(planButton(dom), undefined);
    change(dom.root.querySelector('.picture-toolbar').querySelector('select'), second.assessmentId); await flush();
    const current = planButton(dom); assert.ok(current);
    release({ assessment: first }); await flush();
    assert.equal(planButton(dom), current); assert.deepEqual(opened, []);
    current.click(); assert.deepEqual(opened, [expectedImprovementSelection(second)]); dom.controller.destroy();
});

test('denial and detached result controls cannot open a plan or change follow-up categories', async () => {
    for (const stop of ['denial', 'detached']) {
        const record = mixed(), opened = []; let denied = false;
        const client = { list: async () => ({ assessments: [record], nextAfterAssessmentId: null }),
            read: async () => { if (denied) throw { statusCode: 403 }; return { assessment: record }; } };
        const dom = setup({ client, options: { openImprovement: value => opened.push(value) } }); await flush();
        const oldPlan = planButton(dom), oldReviews = metricReviews(dom), categories = followUp(dom).categories;
        if (stop === 'denial') { denied = true; click(dom, 'Refresh'); await flush(); }
        else { oldPlan.remove(); oldReviews.forEach(control => control.remove()); }
        oldPlan.click(); oldReviews.forEach(control => control.click());
        assert.deepEqual(opened, []); assert.ok(categories.every(category => !category.open));
        if (stop === 'denial') assert.match(dom.root.textContent, /unavailable/);
        dom.controller.destroy();
    }
});

// "Plan this" on each top gap, present only when the host enables improvement actions.
function gapPlanButtons(dom) { return dom.root.querySelectorAll('button').filter(button => button.textContent === 'Plan this'); }
function gapPlanStatus(dom, index) { return dom.root.querySelectorAll('.picture-top-gap')[index].querySelector('.picture-gap-plan-status'); }

test('Plan this appears on each top gap only when the host enables improvement actions', async () => {
    const off = setup({ options: { openImprovement: () => true } }); await flush();
    assert.equal(gapPlanButtons(off).length, 0); off.controller.destroy();
    const dom = setup({ options: { planGap: async () => true } }); await flush();
    const buttons = gapPlanButtons(dom), items = dom.root.querySelectorAll('.picture-top-gap');
    assert.equal(buttons.length, 3);
    buttons.forEach((button, index) => {
        assert.equal(button.tagName, 'BUTTON'); assert.equal(button.type, 'button');
        assert.ok(button.classList.contains('picture-gap-plan')); assert.ok(items[index].contains(button));
        assert.equal(button.getAttribute('aria-label'), 'Plan this: ' + (items[index].querySelector('h3') || items[index].querySelector('h4')).textContent);
        assert.equal(gapPlanStatus(dom, index).hidden, true);
    });
    dom.controller.destroy();
});

test('Plan this sends the exact submitted selection and the gap item, and shows progress once', async () => {
    const record = mixed(), calls = []; let finish;
    const client = { list: async () => ({ assessments: [record], nextAfterAssessmentId: null }), read: async () => ({ assessment: record }) };
    const dom = setup({ client, options: { planGap: (selection, itemId, stillCurrent) => { calls.push([selection, itemId]);
        assert.equal(stillCurrent(), true); return new Promise(done => { finish = done; }); } } });
    await flush();
    const items = dom.root.querySelectorAll('.picture-top-gap'), buttons = gapPlanButtons(dom);
    buttons[1].click(); await flush();
    assert.deepEqual(calls, [[expectedImprovementSelection(record), items[1].dataset.gapItem]]);
    assert.equal(gapPlanStatus(dom, 1).textContent, 'Opening plan…'); assert.equal(gapPlanStatus(dom, 1).getAttribute('role'), 'status');
    assert.equal(buttons[1].disabled, true);
    buttons[1].click(); buttons[0].click(); await flush(); assert.equal(calls.length, 1);
    finish(true); await flush();
    assert.equal(gapPlanStatus(dom, 1).hidden, true); assert.equal(buttons[1].disabled, false);
    dom.controller.destroy();
});

test('Plan this goes stale silently when the selection changes while it is pending', async () => {
    const first = mixed(), second = buildFixtures().tenants[0].assessments.find(record => record.status === 'submitted');
    let finish, stillCurrent;
    const client = { list: async () => ({ assessments: [first, second], nextAfterAssessmentId: null }),
        read: async id => ({ assessment: id === first.assessmentId ? first : second }) };
    const dom = setup({ client, options: { initialAssessmentId: first.assessmentId,
        planGap: (_selection, _itemId, current) => { stillCurrent = current; return new Promise(done => { finish = done; }); } } });
    await flush(); gapPlanButtons(dom)[0].click(); await flush(); assert.equal(stillCurrent(), true);
    change(dom.root.querySelector('.picture-toolbar').querySelector('select'), second.assessmentId); await flush();
    assert.equal(stillCurrent(), false);
    finish(false); await flush();
    assert.doesNotMatch(dom.root.textContent, /Couldn't open the plan|Opening plan/);
    dom.controller.destroy();
});

test('a Plan this failure says so, keeps Overview working and can be retried', async () => {
    for (const outcome of [false, 'reject']) {
        let attempts = 0;
        const dom = setup({ options: { planGap: async () => { attempts++; if (outcome === 'reject') throw new Error('synthetic'); return false; } } });
        await flush();
        const button = gapPlanButtons(dom)[0]; button.click(); await flush();
        assert.equal(gapPlanStatus(dom, 0).textContent, 'Couldn\'t open the plan. Try again.');
        assert.equal(gapPlanStatus(dom, 0).hidden, false); assert.equal(button.disabled, false);
        assert.ok(dom.root.querySelector('.picture-priority')); assert.match(dom.root.textContent, /46\.4%–60\.7%/);
        assert.equal(gapPlanButtons(dom).length, 3);
        button.click(); await flush(); assert.equal(attempts, 2);
        dom.controller.destroy();
    }
});

function openBoard(dom) {
    const handoff = dom.root.querySelector('.picture-summary');
    handoff.open = true;
    for (const toggle of handoff.events.toggle || []) toggle();
    return handoff;
}

test('the board maps saved actions in ranked question order and opens only each matching target', async () => {
    let actions;
    const openAction = jest.fn(async () => true), readBoardPlan = jest.fn(async () => actions);
    const dom = setup({ options: { openAction, readBoardPlan } }); await flush();
    const rows = dom.root.querySelectorAll('.picture-top-gap'), metadata = dom.options.metadata;
    actions = rows.map((gap, index) => {
        const itemId = gap.dataset.gapItem;
        return { itemId, controlId: metadata.questions.find(question => question.id === itemId).controlId, kind: 'implementation',
            status: ['completed', 'in_progress', 'open'][index], owner: 'Synthetic owner ' + (index + 1), dueDate: '2026-11-2' + (index + 1),
            editTarget: index === 2 ? null : { planId: 'saved-plan', planRevision: 3, actionId: 'action-' + index } };
    }).reverse();
    expect(readBoardPlan).not.toHaveBeenCalled();
    const handoff = openBoard(dom); await flush();
    const board = handoff.querySelectorAll('textarea')[1], base = handoff.querySelector('textarea').value;
    expect(readBoardPlan).toHaveBeenCalledWith(expectedImprovementSelection(dom.seed.assessments[0]));
    const controls = handoff.querySelector('.picture-board-actions').querySelectorAll('li');
    rows.forEach((gap, index) => {
        expect(controls[index].textContent).toContain(gap.querySelector('h4').textContent);
        expect(controls[index].textContent).toContain('Synthetic owner ' + (index + 1));
        expect(board.value).toContain(gap.querySelector('h4').textContent + ' — Owner: Synthetic owner ' +
            (index + 1) + ' · Due: 2' + (index + 1) + ' Nov 2026');
        controls[index].querySelector('button')?.click();
    });
    expect(openAction.mock.calls).toEqual([[actions[2].editTarget, true], [actions[1].editTarget, true]]);
    expect(handoff.querySelector('.board-paper').querySelectorAll('h3').map(heading => heading.textContent)).toEqual(['Completed (1)', 'In progress (1)', 'Open (1)']);
    expect(board.value).toMatch(/Completed \(1\)\n[^\n]+Due: 21 Nov 2026/);
    expect(handoff.querySelectorAll('.dashboard-facts')[1].querySelectorAll('dd').map(cell => cell.textContent)).toEqual(['Synthetic owner 2', '22 Nov 2026']);
    expect(base).not.toContain('Synthetic owner');
    actions[0].owner = null; actions[0].dueDate = null;
    openBoard(dom); await flush();
    expect(board.value).toContain('Owner: Unassigned · Due: No due date');
    expect(handoff.querySelectorAll('.dashboard-facts')[2].querySelectorAll('dd').map(cell => cell.textContent)).toEqual(['Unassigned', 'No due date']);
    // Duplicated question, wrong control and wrong kind cannot fill a different gap.
    actions = [{ ...actions[0], kind: 'evidence' }, { ...actions[1], controlId: 'other' }, actions[2], actions[2]];
    openBoard(dom); await flush();
    expect(handoff.querySelector('.picture-board-actions').children).toHaveLength(0);
    expect(board.value).toMatch(/\nNext steps: Agree [^\n]+$/);
    dom.controller.destroy();
});

test('a closed export gate withholds board text, plan reads and owner controls until it releases the board', async () => {
    let release;
    const readBoardPlan = jest.fn(async () => []), openAction = jest.fn();
    const gate = createDom().document.createElement('div');
    const dom = setup({ options: { readBoardPlan, openAction, boardExportGate(render) {
        release = () => gate.replaceChildren(render());
        return gate;
    } } }); await flush();
    const handoff = openBoard(dom); await flush();
    expect(handoff.querySelector('.picture-board-print')).toBeNull();
    expect(handoff.querySelector('.picture-board-actions')).toBeNull();
    expect(readBoardPlan).not.toHaveBeenCalled();
    release(); await flush();
    expect(readBoardPlan).toHaveBeenCalledTimes(1);
    expect(gate.querySelector('.picture-board-print')).not.toBeNull();
    expect(gate.querySelector('.picture-board-actions')).not.toBeNull();
    gate.replaceChildren();
    expect(handoff.querySelector('.picture-board-print')).toBeNull();
    openBoard(dom); await flush(); expect(readBoardPlan).toHaveBeenCalledTimes(1);
    dom.controller.destroy();
});

test('a late plan response cannot add an owner after an assessment switch or a failed read', async () => {
    const first = submittedAt('recent', '2026-10-11T00:00:00.000Z', mixedResponses()), second = mixed();
    let finish;
    const readBoardPlan = jest.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
        .mockRejectedValueOnce(new Error('unavailable'));
    const dom = setup({ records: [first, second], options: { initialAssessmentId: first.assessmentId, openAction: jest.fn(), readBoardPlan } });
    await flush(); openBoard(dom);
    const oldGap = dom.root.querySelector('.picture-top-gap').dataset.gapItem;
    change(dom.root.querySelector('.picture-toolbar').querySelector('select'), second.assessmentId); await flush();
    const handoff = openBoard(dom); await flush();
    finish([{ itemId: oldGap, kind: 'implementation', owner: 'Previous owner', dueDate: '2026-11-25' }]);
    await flush();
    expect(readBoardPlan.mock.calls.map(([record]) => record.assessmentId)).toEqual([first.assessmentId, second.assessmentId]);
    expect(handoff.querySelector('.picture-board-print').textContent).toContain('Saved owners and due dates could not be checked');
    expect(handoff.querySelector('.picture-board-print').textContent).not.toContain('Previous owner');
    expect(handoff.querySelector('.picture-board-actions').querySelector('button')).toBeNull();
    dom.controller.destroy();
});

// Change over time: submitted results of the same profile, compared on request.
function submittedAt(assessmentId, at, responses, scope = 'Synthetic office and cloud scope.') {
    const tenant = ncscFixture({ tenantId: 'synthetic-preview-a', organisationId: 'shared-preview-organisation' });
    let version = null;
    for (const command of [createCommand(assessmentId, 'create-' + assessmentId, scope),
        saveCommand(assessmentId, 0, 'save-' + assessmentId, responses), submitCommand(assessmentId, 1, 'submit-' + assessmentId)]) {
        version = makeVersion({ ...tenant.scope, actorSubjectKey: SUBJECT, assessmentId, action: command.action,
            expectedRevision: command.expectedRevision, payload: command.payload },
        command.idempotencyKey, version, tenant.state.tenantAggregate, at);
    }
    return projectNcscDetail(version);
}
function mixedResponses() {
    return allResponses().map((row, index) => ({ ...row,
        optionId: index < 3 ? 'yes' : index < 10 ? 'partial' : index < 12 ? 'no' : index === 12 ? 'unknown' : 'not_applicable',
        rationale: index === 13 ? { text: 'Synthetic pending exclusion.' } : null }));
}
function trendClient(records, settings = {}) {
    const reads = []; let writes = 0;
    const summary = row => { const value = clone(row); delete value.responses; delete value.submission; return value; };
    const client = { list: async () => ({ assessments: records.map(summary), nextAfterAssessmentId: settings.after || null }),
        read: async id => { reads.push(id); if (settings.fail && settings.fail(id)) throw settings.fail(id);
            return { assessment: clone(records.find(row => row.assessmentId === id)) }; },
        create: () => writes++, save: () => writes++, submit: () => writes++ };
    return { client, reads, writes: () => writes };
}
const trendSection = dom => dom.root.querySelector('.picture-trend');
const trendRows = dom => trendSection(dom).querySelector('tbody').querySelectorAll('tr')
    .map(row => row.children.map(cell => cell.textContent));

test('a single submitted assessment explains that there is nothing to compare yet and makes no extra reads', async () => {
    const only = submittedAt('assessment-only', '2026-09-10T00:00:00.000Z', mixedResponses());
    const draft = clone(buildFixtures().tenants[0].assessments[0]);
    const { client, reads } = trendClient([only, draft]);
    const dom = setup({ client, options: { initialAssessmentId: only.assessmentId } }); await flush();
    const section = trendSection(dom);
    assert.equal(section.querySelector('h3').textContent, 'Change over time');
    assert.match(section.textContent, /This is the only submitted assessment so far\. Another submitted assessment is needed/);
    // #719: the single-result state says what a second assessment is for.
    assert.match(section.textContent, /A second assessment shows whether the gaps you worked on have closed\. Repeat the check in six to twelve months, or after a big change, like new systems, new staff or a move\./);
    // The interval is advice, not a claim about what other businesses do.
    assert.doesNotMatch(section.textContent, /Most small businesses/);
    assert.equal(section.querySelectorAll('button').length, 0);
    const opened = [];
    const linked = setup({ client: trendClient([only, draft]).client, options: { initialAssessmentId: only.assessmentId, openCyber: (...args) => opened.push(args) } }); await flush();
    // The host opens the saved-assessment list here, so the button says so.
    const again = trendSection(linked).querySelectorAll('button').find(item => item.textContent === 'Go to your assessments');
    again.click(); assert.deepEqual(opened, [[undefined]]);
    assert.match(trendSection(linked).textContent, /You can start another from your assessments\./);
    linked.controller.destroy();
    assert.equal(section.querySelectorAll('button').length, 0);
    assert.equal(section.querySelector('table'), null);
    assert.deepEqual(reads, [only.assessmentId]);
    assert.equal(section.querySelector('.picture-trend-history'), null);
    dom.controller.destroy();
});

test('comparing submitted assessments shows saved ranges and coverage without directional claims or writes', async () => {
    const earlier = submittedAt('assessment-earlier', '2026-09-10T00:00:00.000Z', allResponses('no'));
    const later = submittedAt('assessment-later', '2026-10-10T00:00:00.000Z', allResponses('yes'));
    const draft = clone(buildFixtures().tenants[0].assessments[0]);
    const before = clone([earlier, later]);
    const { client, reads, writes } = trendClient([earlier, later, draft]);
    const dom = setup({ client, options: { initialAssessmentId: later.assessmentId } }); await flush();
    let section = trendSection(dom);
    assert.match(section.textContent, /There is 1 other submitted assessment\. Compare saved results and answer coverage\./);
    assert.deepEqual(reads, [later.assessmentId]);
    const compare = section.querySelectorAll('button').find(button => button.textContent === 'Compare with previous assessment');
    compare.focus(); compare.click(); await flush();
    assert.deepEqual(reads, [later.assessmentId, earlier.assessmentId]);
    section = trendSection(dom);
    assert.match(section.textContent, /Compared with the previous assessment, submitted 10 Sept 2026/);
    // #731: one message, naming the shared question set once and why no change is calculated.
    assert.equal(section.querySelector('.ncsc-warning').textContent, 'Same accepted questions and weights in both and the same saved scope description. ' +
        'That still does not show the same real-world setup, so this is not a measure of improvement or decline. Saved results are shown side by side; no change is calculated.');
    assert.doesNotMatch(section.textContent, /Not comparable|use the same set of questions|accepted profile and included question weights/);
    const rows = trendRows(dom);
    assert.deepEqual(rows[0], ['Overall', '0.0%', '100.0%']);
    // The answers behind the 0% to 100% jump are listed, earlier → selected.
    const changes = section.querySelector('.picture-trend-changes').querySelectorAll('li');
    assert.equal(changes.length, dom.fixtures.metadata.questions.length);
    assert.ok(changes.every(item => / → Yes$/.test(item.textContent) && !/Yes → Yes/.test(item.textContent)));
    assert.equal(rows.length, 1 + dom.fixtures.metadata.domains.length);
    assert.deepEqual(rows.slice(1).map(row => row[0]), dom.fixtures.metadata.domains.map(domain => domain.title));
    assert.ok(rows.slice(1).every(row => row[2] === '100.0%' && row.length === 3));
    assert.match(section.textContent, /Question coverage: Previous 14 of 14; selected 14 of 14 answered Yes, Partial or No/);
    assert.doesNotMatch(section.textContent, /Up \d|Down \d|No change/);
    const history = section.querySelector('.picture-trend-history').querySelectorAll('li');
    assert.equal(history.length, 2);
    assert.equal(history[0].textContent, 'Selected assessment');
    assert.equal(history[0].getAttribute('aria-current'), 'true');
    assert.match(history[1].textContent, /0\.0% reported implementation/);
    // The replaced Compare button hands focus to the section heading.
    assert.ok(dom.document.activeElement === section.querySelector('h3'));
    // The main saved result is unchanged by the comparison.
    assert.match(dom.root.querySelector('.picture-metrics').textContent, /100\.0%/);
    assert.equal(writes(), 0); assert.deepEqual([earlier, later], before);
    dom.controller.destroy();
});

function pendingTrend() {
    const earlier = submittedAt('assessment-earlier', '2026-09-10T00:00:00.000Z', mixedResponses());
    const later = submittedAt('assessment-later', '2026-10-10T00:00:00.000Z', allResponses('yes'));
    const { client } = trendClient([earlier, later]);
    const base = client.read; let release;
    client.read = (id, settings) => id === earlier.assessmentId
        ? new Promise(done => { release = () => done(base(id, settings)); }) : base(id, settings);
    const dom = setup({ client, options: { initialAssessmentId: later.assessmentId } });
    return { dom, release: () => release() };
}

test('completing a comparison does not pull focus back after the user moved to another dashboard control', async () => {
    const { dom, release } = pendingTrend(); await flush();
    const compare = trendSection(dom).querySelectorAll('button').find(button => button.textContent === 'Compare with previous assessment');
    compare.focus(); compare.click(); await flush();
    const elsewhere = dom.document.createElement('button'); elsewhere.focus();
    release(); await flush();
    assert.ok(trendSection(dom).querySelector('table'));
    assert.ok(dom.document.activeElement === elsewhere);
    dom.controller.destroy();
});

test('completing a comparison moves focus from the removed Compare button to the trend heading', async () => {
    const { dom, release } = pendingTrend(); await flush();
    const compare = trendSection(dom).querySelectorAll('button').find(button => button.textContent === 'Compare with previous assessment');
    compare.focus(); compare.click(); await flush();
    release(); await flush();
    assert.ok(trendSection(dom).querySelector('table'));
    assert.ok(dom.document.activeElement === trendSection(dom).querySelector('h3'));
    dom.controller.destroy();
});

test('the board summary supersedes the previous submission and lists the changed answers (#733)', async () => {
    const earlier = submittedAt('assessment-earlier', '2026-09-10T00:00:00.000Z', allResponses('no'));
    const later = submittedAt('assessment-later', '2026-10-10T00:00:00.000Z', mixedResponses());
    const { client, reads, writes } = trendClient([earlier, later]);
    const dom = setup({ client, options: { initialAssessmentId: later.assessmentId } }); await flush(); await flush();
    const walk = node => [node, ...node.children.flatMap(walk)];
    const board = walk(dom.root).find(node => node.tagName === 'TEXTAREA' && /-board-summary$/.test(node.id));
    assert.ok(board);
    assert.match(board.value, /\nThis summary updates and supersedes the summary assessed .+\.\n/);
    const changes = board.value.split('\n\n').find(part => part.startsWith('Changes since the previous assessment:')).split('\n').slice(1);
    const moved = mixedResponses().filter(row => row.optionId !== 'no').length;
    assert.equal(changes.length, moved); assert.ok(moved > 0);
    assert.ok(changes.every(line => /^- .+: No → /.test(line) && !/: No → No$/.test(line)));
    const printed = walk(dom.root).find(node => node.tagName === 'ARTICLE' && node.className.includes('picture-board-print'));
    changes.forEach(change => assert.ok(printed.textContent.includes(change.slice(2))));
    // One extra read of the earlier submission, and no writes.
    assert.deepEqual(reads, [later.assessmentId, earlier.assessmentId]); assert.equal(writes(), 0);
    dom.controller.destroy();
});

test('a refused read of the previous submission clears the picture, as Compare does (#733)', async () => {
    const earlier = submittedAt('assessment-earlier', '2026-09-10T00:00:00.000Z', allResponses('no'));
    const later = submittedAt('assessment-later', '2026-10-10T00:00:00.000Z', mixedResponses());
    const { client } = trendClient([earlier, later], { fail: id => id === earlier.assessmentId ? { statusCode: 403 } : null });
    const dom = setup({ client, options: { initialAssessmentId: later.assessmentId } }); await flush(); await flush();
    assert.match(dom.root.textContent, /unavailable/);
    assert.doesNotMatch(dom.root.textContent, /46\.4%|Board or insurer summary/);
    dom.controller.destroy();
});

test('a failed (not refused) read of the previous submission leaves the summary without the supersedes lines (#733)', async () => {
    const earlier = submittedAt('assessment-earlier', '2026-09-10T00:00:00.000Z', allResponses('no'));
    const later = submittedAt('assessment-later', '2026-10-10T00:00:00.000Z', mixedResponses());
    const { client } = trendClient([earlier, later], { fail: id => id === earlier.assessmentId ? { statusCode: 503 } : null });
    const dom = setup({ client, options: { initialAssessmentId: later.assessmentId } }); await flush(); await flush();
    const walk = node => [node, ...node.children.flatMap(walk)];
    const board = walk(dom.root).find(node => node.tagName === 'TEXTAREA' && /-board-summary$/.test(node.id));
    assert.ok(board); assert.doesNotMatch(board.value, /supersedes|Changes since/);
    dom.controller.destroy();
});

test('a single submission makes no supersedes claim and reads nothing else (#733)', async () => {
    const only = submittedAt('assessment-only', '2026-10-10T00:00:00.000Z', mixedResponses());
    const { client, reads } = trendClient([only]);
    const dom = setup({ client, options: { initialAssessmentId: only.assessmentId } }); await flush(); await flush();
    const walk = node => [node, ...node.children.flatMap(walk)];
    const board = walk(dom.root).find(node => node.tagName === 'TEXTAREA' && /-board-summary$/.test(node.id));
    assert.doesNotMatch(board.value, /supersedes|Changes since/);
    assert.deepEqual(reads, [only.assessmentId]);
    dom.controller.destroy();
});

test('different scopes suppress change, and the earliest record has no previous result', async () => {
    const earlier = submittedAt('assessment-earlier', '2026-09-10T00:00:00.000Z', allResponses('yes'), 'Head office only.');
    const later = submittedAt('assessment-later', '2026-10-10T00:00:00.000Z', mixedResponses());
    const { client, reads } = trendClient([earlier, later]);
    const dom = setup({ client, options: { initialAssessmentId: later.assessmentId } }); await flush();
    click(dom, 'Compare with previous assessment'); await flush();
    assert.deepEqual(trendRows(dom)[0], ['Overall', '100.0%', '46.4%–60.7%']);
    assert.match(trendSection(dom).querySelector('.ncsc-warning').textContent, /your business details \(scope\) differ, so this is not a measure of improvement or decline/);
    change(dom.root.querySelector('.picture-toolbar').querySelector('select'), earlier.assessmentId); await flush();
    // Includes the later view's one read of the earlier result for its board summary (#733).
    assert.equal(reads.length, 4);
    assert.equal(trendSection(dom).querySelectorAll('button').map(button => button.textContent).join(), 'Compare with later assessments');
    click(dom, 'Compare with later assessments'); await flush();
    assert.equal(reads.length, 5);
    assert.match(trendSection(dom).textContent, /earliest submitted assessment shown, so there is nothing earlier to compare/);
    assert.equal(trendSection(dom).querySelector('table'), null);
    assert.equal(trendSection(dom).querySelectorAll('li').length, 2);
    dom.controller.destroy();
});

test('identical ranges do not claim unchanged implementation and history is bounded to five assessments', async () => {
    const records = Array.from({ length: 7 }, (_, index) => submittedAt('assessment-' + index,
        new Date(Date.parse(NOW) + (index + 1) * 86400000).toISOString(), allResponses('yes')));
    const { client, reads } = trendClient(records);
    const dom = setup({ client, options: { initialAssessmentId: 'assessment-6' } }); await flush();
    assert.match(trendSection(dom).textContent, /There are 4 other submitted assessments/);
    click(dom, 'Compare with previous assessment'); await flush();
    assert.equal(reads.length, 5);
    assert.ok(trendRows(dom).every(row => row.length === 3));
    assert.doesNotMatch(trendSection(dom).textContent, /No change/);
    assert.equal(trendSection(dom).querySelector('.picture-trend-history').querySelectorAll('li').length, 5);
    assert.match(trendSection(dom).textContent, /Showing 5 of 7 loaded submitted assessments, newest first\./);
    dom.controller.destroy();
});

test('a failed earlier read leaves the selected result intact, and a denied read clears the picture', async () => {
    const earlier = submittedAt('assessment-earlier', '2026-09-10T00:00:00.000Z', mixedResponses());
    const later = submittedAt('assessment-later', '2026-10-10T00:00:00.000Z', allResponses('yes'));
    let status = 503;
    const { client } = trendClient([earlier, later], { fail: id => id === earlier.assessmentId ? { statusCode: status } : null });
    const dom = setup({ client, options: { initialAssessmentId: later.assessmentId } }); await flush();
    click(dom, 'Compare with previous assessment'); await flush();
    assert.match(trendSection(dom).textContent, /Earlier results could not be loaded, so no change is shown/);
    assert.match(dom.root.querySelector('.picture-metrics').textContent, /100\.0%/);
    status = 403; click(dom, 'Refresh'); await flush();
    click(dom, 'Compare with previous assessment'); await flush();
    assert.match(dom.root.textContent, /This organisation picture is unavailable/);
    assert.equal(dom.root.querySelector('.picture-trend'), null);
    assert.doesNotMatch(dom.root.textContent, /100\.0%|46\.4%/);
    dom.controller.destroy();
});

test('a denied earlier read clears the picture even when another read fails first', async () => {
    const oldest = submittedAt('assessment-oldest', '2026-09-08T00:00:00.000Z', allResponses('yes'));
    const earlier = submittedAt('assessment-earlier', '2026-09-10T00:00:00.000Z', mixedResponses());
    const later = submittedAt('assessment-later', '2026-10-10T00:00:00.000Z', allResponses('yes'));
    let releaseDenial;
    const denial = new Promise(resolve => { releaseDenial = resolve; });
    const { client, reads } = trendClient([oldest, earlier, later]);
    const base = client.read;
    client.read = async (id, options) => {
        if (id === earlier.assessmentId) { reads.push(id); throw { statusCode: 503 }; }
        if (id === oldest.assessmentId) { reads.push(id); await denial; throw { statusCode: 403 }; }
        return base(id, options);
    };
    const dom = setup({ client, options: { initialAssessmentId: later.assessmentId } }); await flush();
    click(dom, 'Compare with previous assessment'); await flush();
    assert.deepEqual(reads.slice().sort(), [earlier.assessmentId, later.assessmentId, oldest.assessmentId].sort());
    releaseDenial(); await flush();
    assert.match(dom.root.textContent, /This organisation picture is unavailable/);
    assert.equal(dom.root.querySelector('.picture-trend'), null);
    assert.equal(dom.root.querySelector('.picture-metrics'), null);
    assert.doesNotMatch(dom.root.textContent, /100\.0%|46\.4%|Earlier results could not be loaded/);
    dom.controller.destroy();
});

test('a stale Compare button cannot start reads after the selection changes', async () => {
    const earlier = submittedAt('assessment-earlier', '2026-09-10T00:00:00.000Z', mixedResponses());
    const later = submittedAt('assessment-later', '2026-10-10T00:00:00.000Z', allResponses('yes'));
    const { client, reads } = trendClient([earlier, later]);
    const dom = setup({ client, options: { initialAssessmentId: later.assessmentId } }); await flush();
    const stale = dom.root.querySelectorAll('button').find(button => button.textContent === 'Compare with previous assessment');
    change(dom.root.querySelector('.picture-toolbar').querySelector('select'), earlier.assessmentId); await flush();
    const count = reads.length; stale.click(); await flush();
    assert.equal(reads.length, count);
    assert.equal(trendSection(dom).querySelector('table'), null);
    dom.controller.destroy();
    const late = dom.root.textContent; stale.click(); await flush();
    assert.equal(reads.length, count); assert.equal(dom.root.textContent, late);
});

test('with assessments still unloaded, the comparison is labelled as against the most recent earlier loaded assessment', async () => {
    // The list pages by assessment ID, not by submission time. The first page
    // holds November and September; October sits on an unloaded later page.
    const november = submittedAt('assessment-a', '2026-11-10T00:00:00.000Z', mixedResponses());
    const september = submittedAt('assessment-b', '2026-09-10T00:00:00.000Z', allResponses('no'));
    const october = submittedAt('assessment-c', '2026-10-10T00:00:00.000Z', allResponses('yes'));
    const all = [november, september, october], reads = [];
    const summary = row => { const value = clone(row); delete value.responses; delete value.submission; return value; };
    const client = {
        list: async input => input.afterAssessmentId === null
            ? { assessments: [november, september].map(summary), nextAfterAssessmentId: september.assessmentId }
            : { assessments: [october].map(summary), nextAfterAssessmentId: null },
        read: async id => { reads.push(id); return { assessment: clone(all.find(row => row.assessmentId === id)) }; }
    };
    const dom = setup({ client, options: { initialAssessmentId: november.assessmentId } }); await flush();
    assert.deepEqual(trendSection(dom).querySelectorAll('button').map(button => button.textContent), ['Compare with an earlier assessment']);
    click(dom, 'Compare with an earlier assessment'); await flush();
    let section = trendSection(dom);
    // Chronological among loaded rows: September is the nearest earlier loaded result.
    assert.deepEqual(trendRows(dom)[0], ['Overall', '0.0%', '46.4%–60.7%']);
    assert.match(section.textContent, /Compared with the most recent earlier assessment loaded so far, submitted 10 Sept 2026, [^.]+\. Other saved assessments are not loaded yet, so there may be one in between\. Load more to check\./);
    assert.doesNotMatch(section.textContent, /the previous assessment|Previous/);
    assert.equal(section.querySelector('caption').textContent, 'Reported implementation, earlier and selected');
    assert.doesNotMatch(section.textContent, /older ones/);
    assert.match(section.textContent, /Other saved assessments are not loaded yet and may be from any date\. Load more to include them\./);
    // Once every page is loaded, October is the true previous submission.
    click(dom, 'Load more'); await flush();
    click(dom, 'Compare with previous assessment'); await flush();
    section = trendSection(dom);
    assert.deepEqual(trendRows(dom)[0], ['Overall', '100.0%', '46.4%–60.7%']);
    assert.match(section.textContent, /Compared with the previous assessment, submitted 10 Oct 2026, [^.]+\./);
    assert.deepEqual(section.querySelector('.picture-trend-history').querySelectorAll('li')
        .map(item => item.textContent.slice(0, 11)), ['Selected as', '10 Oct 2026', '10 Sept 202']);
    dom.controller.destroy();
});

test('the Overview states plan submission usage in plain English, and a contact path once it is used up', async () => {
    const record = mixed(), summary = clone(record);
    delete summary.responses; delete summary.submission;
    for (const [allowance, expected, exhausted] of [[{ used: 3, limit: 5 }, '3 of 5 assessment submissions used on your plan.', false],
        [{ used: 5, limit: 5 }, '5 of 5 assessment submissions used on your plan.', true]]) {
        const client = { list: async () => ({ assessments: [summary], nextAfterAssessmentId: null, submissionAllowance: allowance }),
            read: async () => ({ assessment: clone(record) }) };
        const dom = setup({ client }); await flush();
        const usage = dom.root.querySelector('.picture-allowance');
        assert.ok(usage); assert.ok(usage.textContent.startsWith(expected));
        const link = usage.querySelector('a');
        assert.equal(!!link, exhausted);
        if (exhausted) { assert.equal(link.href, '/contact.html'); assert.match(usage.textContent, /cannot submit another assessment/); }
        assert.doesNotMatch(usage.textContent, /\$|NZD|price|upgrade/i);
        dom.controller.destroy();
    }
    const dom = setup(); await flush();
    assert.equal(dom.root.querySelector('.picture-allowance'), null);
});

test('the Overview loads through the real client when the plan includes no assessment submissions', async () => {
    const fixtures = buildFixtures(), seed = clone(fixtures.tenants[0]);
    seed.assessments = [mixed()];
    const transport = createSyntheticTransport(seed, fixtures.metadata, fixtures);
    // The server reports a zero-capacity product grant as { used: 0, limit: 0 } on the list.
    const fetch = async (url, init) => {
        const response = await transport.fetch(url, init), text = await response.text(), body = JSON.parse(text);
        const patched = Object.hasOwn(body, 'nextAfterAssessmentId') ? JSON.stringify({ ...body, submissionAllowance: { used: 0, limit: 0 } }) : text;
        return { ...response, text: async () => patched };
    };
    const dom = setup({ client: createClient({ metadata: fixtures.metadata, fetch }) }); await flush();
    // Gap guidance may itself say "unavailable" (Patching: "unavailable patch"); check the rest of the view.
    const gapSection = dom.root.querySelector('.picture-ranked-gaps');
    assert.doesNotMatch(dom.root.textContent.replace(gapSection ? gapSection.textContent : '', ''), /unavailable/i);
    assert.ok(dom.root.querySelector('select'));
    const usage = dom.root.querySelector('.picture-allowance');
    assert.ok(usage);
    assert.equal(usage.textContent, 'Your plan does not include assessment submissions. ' +
        'You can still read your saved assessments. Contact No Fries about more submissions');
    assert.equal(usage.querySelector('a').href, '/contact.html');
    dom.controller.destroy();
});

function submittedWith(optionFor) {
    const tenant = ncscFixture({ tenantId: 'synthetic-preview-a', organisationId: 'shared-preview-organisation' });
    const responses = allResponses().map((row, index) => {
        const optionId = optionFor(index);
        return { ...row, optionId, rationale: optionId === 'not_applicable' ? { text: 'Synthetic exclusion.' } : null };
    });
    let version = null;
    for (const command of [createCommand('assessment-gaps', 'create-gaps', 'Synthetic office scope.'),
        saveCommand('assessment-gaps', 0, 'save-gaps', responses), submitCommand('assessment-gaps', 1, 'submit-gaps')]) {
        version = makeVersion({ ...tenant.scope, actorSubjectKey: SUBJECT, assessmentId: command.assessmentId,
            action: command.action, expectedRevision: command.expectedRevision, payload: command.payload },
        command.idempotencyKey, version, tenant.state.tenantAggregate, NOW);
    }
    return projectNcscDetail(version);
}
function gapView(dom) {
    const section = dom.root.querySelector('.picture-ranked-gaps');
    return { section, heading: section.querySelector('h3').textContent,
        items: section.querySelectorAll('.picture-top-gap').map(item => ({ id: item.dataset.gapItem, title: item.querySelector('h4').textContent, text: item.textContent })) };
}

test('top three gaps put priority-tier controls first, then not-in-place before partial, below the metrics (#1098)', async () => {
    const dom = setup(); await flush();
    const { section, heading, items } = gapView(dom), questions = dom.fixtures.metadata.questions;
    assert.equal(heading, 'Your top three gaps');
    // Tier 1 (sensitive-request checks, patching, MFA) outranks the tier 2 password manager "No".
    assert.deepEqual(items.map(item => item.id), [questions[11].id, questions[4].id, questions[5].id]);
    assert.deepEqual(items.map(item => item.title), ['Sensitive-request verification check', 'Patching', 'Multi-factor Authentication']);
    items.forEach((item, index) => {
        const question = questions[[11, 4, 5][index]];
        assert.ok(item.text.includes('Why it matters:') && item.text.includes(question.guidance.summary));
        assert.ok(item.text.includes('What to do next:') && item.text.includes(question.smallBusiness.checks[0]));
        assert.ok(!item.text.includes(question.smallBusiness.meaning), 'the advice does not restate the question (#441 RANGI-13)');
        assert.doesNotMatch(item.text, /Ask your IT provider to help with this\./);
    });
    assert.match(items[0].text, /Your answer: No/);
    assert.match(items[2].text, /Your answer: Partial/);
    const panel = dom.root.querySelector('.organisation-picture') || dom.root;
    const order = panel.querySelectorAll('section').map(node => node.className);
    assert.ok(order.indexOf('picture-ranked-gaps') > order.indexOf('picture-metric picture-primary'));
    assert.ok(order.indexOf('picture-ranked-gaps') > order.indexOf('picture-domains'));
    assert.equal(section.getAttribute('aria-labelledby'), section.querySelector('h3').id);
    // #1551 item 6: the print-only provider summary carries no caveat line;
    // the board summary below keeps the one statement.
    const printed = section.querySelector('.picture-summary-print');
    assert.match(printed.textContent, /^Cyber security assessment\nScope: [^\n]+\nSubmitted: [^\n]+\n/);
    assert.doesNotMatch(printed.textContent, /complian|Self-reported gaps/i);
    assert.match(printed.textContent, /Self-assessment, not certification\./);
    // #441: the board or insurer summary carries one disclaimer of its own.
    const boardPrinted = section.querySelector('.board-paper');
    assert.match(boardPrinted.querySelector('footer').textContent, /Source: self-assessment [^\n]*Not certification or independent assurance\./);
    assert.equal(boardPrinted.textContent.match(/certif|complian/gi).length, 1);
    assert.doesNotMatch(section.textContent.replace(printed.textContent, '').replace(boardPrinted.textContent, ''), /certif|complian/i);
});

test('top gaps show fewer than three when that is all there is', async () => {
    const dom = setup({ records: [submittedWith(index => index === 5 ? 'partial' : index === 8 ? 'no' : 'yes')] }); await flush();
    const { heading, items } = gapView(dom), questions = dom.fixtures.metadata.questions;
    assert.equal(heading, 'Your top gaps');
    assert.deepEqual(items.map(item => item.id), [questions[8].id, questions[5].id]);
});

test('top gaps say so plainly when there are none, and point to unknown answers', async () => {
    const dom = setup({ records: [submittedWith(index => index === 2 ? 'unknown' : index === 4 ? 'not_applicable' : 'yes')] }); await flush();
    const { section, heading, items } = gapView(dom);
    assert.equal(heading, 'Your top gaps'); assert.equal(items.length, 0);
    assert.match(section.textContent, /You did not report any controls as not in place or partly in place\./);
    assert.match(section.textContent, /2 answers are still unknown or to confirm\. Confirm them to check for gaps\./);
});

test('top gap selection uses existing weights before answer and profile order, with careful fallbacks', () => {
    const metadata = { controls: [{ id: 'c1', title: 'First' }, { id: 'c2', title: 'Second' }],
        questions: [{ id: 'q1', controlId: 'c1', guidance: {} }, { id: 'q2', controlId: 'c2', guidance: { startingActions: ['Start here.'] } },
            { id: 'q3', controlId: 'c2', prompt: 'Third prompt', guidance: {} }] };
    const row = (itemId, responseOptionId, weight) => ({ itemId, responseOptionId, weight, answer: responseOptionId });
    const result = { domains: [{ controls: [{ questions: [row('q1', 'no', 1), row('q2', 'partial', 2), row('q3', 'yes', 3)] }] }] };
    const gaps = picture.topGaps(result, metadata);
    assert.deepEqual(gaps.map(gap => gap.itemId), ['q2', 'q1']);
    assert.equal(gaps[0].next, 'Start here.');
    assert.equal(gaps[1].why, 'This control helps lower the chance or impact of a cyber incident for your business.');
    assert.equal(gaps[1].next, 'Agree who will look at this control and when you will check it again.');
    assert.deepEqual(picture.topGaps(null, metadata), []);
    assert.deepEqual(picture.topGaps(result, metadata, 1).map(gap => gap.itemId), ['q2']);
});

test('scoring v2 (#399): top gaps rank by weight × gap factor, count "I don\'t know" and leave v1 order alone', () => {
    const { NCSC_V2_CONTEXT, ACCEPTED_NCSC_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');
    const profile = NCSC_V2_CONTEXT.profile;
    const metadata = { profileRef: { ...NCSC_V2_CONTEXT.profileRef }, controls: profile.controls.map(control => ({ id: control.id, title: control.title })),
        questions: profile.questions.map(question => ({ id: question.id, controlId: question.controlId, guidance: question.guidance })) };
    // The #399 worked example: 7.85 / 31, fix-first scores 3.00, 2.25, 2.00, 2.00, 1.70.
    const EXAMPLE = ['no', 'ad_hoc', 'partly', 'partly', 'partly', 'mfa_text_code', 'unknown', 'partly', 'partly', 'no', 'no',
        'no', 'ad_hoc', 'partly', 'no', 'unknown'];
    const rowsFor = values => ({ domains: [{ controls: [{ questions: profile.questions.map((question, index) =>
        ({ itemId: question.id, responseOptionId: values[index], weight: question.weight, answer: values[index] })) }] }] });
    const result = rowsFor(EXAMPLE);
    // v2 shows up to five by default (#399, 18 Nov); the accepted profile keeps three.
    // #1520: text or email codes take fifth place when no MFA gap in the five names them, so
    // email (fifth by score) moves to sixth. #1551: every length reads that same order.
    assert.deepEqual(picture.topGaps(result, metadata).map(gap => gap.itemId), ['NF-NCSC-MCSS-DR-01-Q2', 'NF-NCSC-CC-SV-01-Q1',
        'NF-NCSC-CC-PM-01-Q1', 'NF-NCSC-CC-SU-01-Q1', 'NF-NCSC-MCSS-MF-01-Q2']);
    assert.deepEqual(picture.topGaps(result, metadata, 6).map(gap => gap.itemId), ['NF-NCSC-MCSS-DR-01-Q2', 'NF-NCSC-CC-SV-01-Q1',
        'NF-NCSC-CC-PM-01-Q1', 'NF-NCSC-CC-SU-01-Q1', 'NF-NCSC-MCSS-MF-01-Q2', 'NF-NCSC-CC-EM-01-Q1']);
    // Every I don't know is confirmed next, in gap order, including email (top five) and logging (#877).
    assert.deepEqual(picture.confirmNext(result, metadata).map(gap => gap.itemId), ['NF-NCSC-CC-EM-01-Q1', 'NF-NCSC-MCSS-DU-01-Q1']);
    const supplier = picture.topGaps(result, metadata, 4)[3];
    assert.deepEqual([supplier.title, supplier.next], ['Limit supplier access',
        'List who has access, turn on the extra login step, and add a breach-notice clause.']);
    // Every gap rung is included, ordered by its factor; Yes, passkey and Not applicable are not gaps.
    const ladder = profile.questions.map(() => 'yes');
    const at = id => profile.questions.findIndex(question => question.id === id);
    ladder[at('NF-NCSC-MCSS-MF-01-Q2')] = 'mfa_number_matching'; ladder[at('NF-NCSC-CC-NS-01-Q1')] = 'not_applicable';
    assert.deepEqual(picture.topGaps(rowsFor(ladder), metadata, 16).map(gap => gap.itemId), ['NF-NCSC-MCSS-MF-01-Q2']);
    ladder[at('NF-NCSC-MCSS-MF-01-Q2')] = 'mfa_key'; ladder[at('NF-NCSC-CC-PM-01-Q1')] = 'ad_hoc';
    ladder[at('NF-NCSC-CC-SU-01-Q1')] = 'partly'; ladder[at('NF-NCSC-CC-EM-01-Q1')] = 'unknown'; ladder[at('NF-NCSC-MCSS-RM-01-Q1')] = 'no';
    // PM 2×0.75=1.50, EM 2×0.85=1.70, SU 2×0.50=1.00, RM 1×1.00=1.00 (lower weight after SU).
    assert.deepEqual(picture.topGaps(rowsFor(ladder), metadata, 16).map(gap => gap.itemId),
        ['NF-NCSC-CC-EM-01-Q1', 'NF-NCSC-CC-PM-01-Q1', 'NF-NCSC-CC-SU-01-Q1', 'NF-NCSC-MCSS-RM-01-Q1']);
    // Metadata for the accepted profile keeps the original rule: unknown is not a gap there.
    const accepted = { ...metadata, profileRef: { ...ACCEPTED_NCSC_CONTEXT.profileRef } };
    assert.deepEqual(picture.topGaps(rowsFor(EXAMPLE), accepted, 16).map(gap => gap.itemId),
        picture.topGaps(rowsFor(EXAMPLE), { ...metadata, profileRef: undefined }, 16).map(gap => gap.itemId));
    assert.equal(picture.topGaps(rowsFor(EXAMPLE), accepted, 16).some(gap => gap.responseOptionId === 'unknown'), false);
    assert.deepEqual(picture.confirmNext(rowsFor(EXAMPLE), accepted), []);
    // A reference that differs from v2 in any field other than the version is not v2.
    for (const key of ['frameworkId', 'frameworkVersion', 'profileId', 'catalogueSha256', 'sourceCatalogueSha256']) {
        const other = { ...metadata, profileRef: { ...metadata.profileRef, [key]: key.endsWith('Sha256') ? 'f'.repeat(64) : 'other' } };
        assert.equal(picture.topGaps(rowsFor(EXAMPLE), other).length, 3, key);
        assert.deepEqual(picture.confirmNext(rowsFor(EXAMPLE), other), [], key);
    }
});

function summarySource() {
    const fixtures = buildFixtures();
    return { questionnaire: require('../api/shared/protectedAssets/ncscQuestionnaire'), record: mixed(), metadata: fixtures.metadata };
}
// #441 M1-13: the board summary opens with the on-screen top gaps; strip that
// section to compare the rest with the answers-only summary.
function withoutTopGaps(text) { return text.replace(/\nWhat needs attention first:(\n\d+\. [^\n]*)+\n/, ''); }

describe('next step under the top gaps', () => {
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    async function withEnquiry(fetch) {
        const fixtures = buildFixtures(), seed = clone(fixtures.tenants[0]); seed.assessments = [mixed()];
        const transport = createSyntheticTransport(seed, fixtures.metadata, fixtures), dom = createDom();
        if (fetch !== undefined) { dom.window.fetch = fetch; dom.window.AbortController = AbortController; }
        const controller = picture.mount(dom.root, { metadata: fixtures.metadata, organisationId: seed.model.context.organisationId,
            client: createClient({ metadata: fixtures.metadata, fetch: transport.fetch }), displayName: 'Synthetic organisation A' });
        await flush();
        const panel = dom.root.querySelector('.picture-next-steps');
        return { dom, controller, panel, handoff: dom.root.querySelector('.picture-summary'), help: panel.querySelector('.picture-next-steps-help'), link: panel.querySelector('a') };
    }
    test('shows a fixed contact link when enquiries are available', async () => {
        const fetch = jest.fn(async () => reply(200, { available: true, promote: false }));
        const { dom, panel, help, link, controller } = await withEnquiry(fetch);
        assert.equal(panel.hidden, false); assert.equal(help.hidden, false);
        assert.equal(link.textContent, 'Fix these with No Fries');
        assert.equal(link.href, '/contact.html?service=managed_it');
        assert.match(help.textContent, /Managed IT/);
        // #657: the dashboard may show the price (owner decision, 28 Nov 2026).
        assert.match(help.textContent, /NZ\$39 \+ GST per user \/ month/);
        assert.doesNotMatch(help.textContent, /opens the contact form/i);
        const pricing = Array.from(help.querySelectorAll('a')).find(item => item.href === '/pricing#pricing-managed-it');
        assert.ok(pricing, 'the offer still links to the full pricing and inclusions');
        assert.equal(panel.querySelector('h3').textContent, 'Get help');
        assert.ok(link.classList.contains('dashboard-button-secondary'));
        assert.ok(dom.root.querySelector('.picture-summary').querySelector('.board-paper'));
        assert.equal(panel.querySelector('.picture-summary'), null);
        assert.doesNotMatch(panel.textContent, /Synthetic organisation A|46\.4%|assessment-mixed/);
        panel.querySelectorAll('a').forEach(a => assert.doesNotMatch(a.href, /Synthetic|46\.4|assessment-mixed/));
        controller.destroy();
    });
    test('reads availability with a bare same-origin GET and sends nothing about the assessment', async () => {
        const fetch = jest.fn(async () => reply(200, { available: true }));
        const { controller } = await withEnquiry(fetch);
        assert.equal(fetch.mock.calls.length, 1);
        const [url, init] = fetch.mock.calls[0];
        assert.equal(url, '/api/enquiry');
        assert.equal(init.method, 'GET'); assert.equal(init.body, undefined);
        assert.equal(init.credentials, 'same-origin'); assert.equal(init.cache, 'no-store');
        assert.equal(JSON.stringify(init.headers), JSON.stringify({ Accept: 'application/json' }));
        assert.ok(init.signal);
        controller.destroy();
    });
    test.each([
        ['unavailable', async () => reply(200, { available: false, promote: false })],
        ['not OK', async () => reply(503, { available: true })],
        ['an error', async () => { throw new Error('synthetic'); }],
        ['missing', undefined]
    ])('hides the help link when the enquiry status is %s', async (_name, fetch) => {
        const { panel, help, handoff, controller } = await withEnquiry(fetch);
        assert.equal(help.hidden, true);
        assert.equal(panel.hidden, false);
        assert.equal(handoff.querySelector('summary').textContent, 'Copy or print a summary');
        controller.destroy();
    });
    test('hides the help link and aborts when the status read takes longer than 5 seconds', async () => {
        let signal;
        const fetch = jest.fn((_url, init) => { signal = init.signal; return new Promise(() => {}); });
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
        try {
            const { help, controller } = await withEnquiry(fetch);
            await jest.advanceTimersByTimeAsync(4999);
            assert.equal(signal.aborted, false);
            await jest.advanceTimersByTimeAsync(1); await flush();
            assert.equal(signal.aborted, true); assert.equal(help.hidden, true);
            controller.destroy();
        } finally { jest.useRealTimers(); }
    });
    test('offers a board or insurer summary built from the same answers, self-reported and without the score', async () => {
        const fetch = jest.fn(async () => reply(200, { available: false }));
        const { handoff, controller } = await withEnquiry(fetch);
        const board = handoff.querySelectorAll('textarea')[1], labels = handoff.querySelectorAll('label');
        assert.ok(board); assert.equal(labels[1].htmlFor, board.id); assert.equal(board.readOnly, true);
        const { questionnaire, record, metadata } = summarySource();
        // #655: the copy names the organisation and the assessment reference, like the paper.
        assert.equal(withoutTopGaps(board.value), withoutTopGaps(questionnaire.boardSummary(record, metadata, [{ title: 'gap', answer: 'No' }], undefined, { organisationName: 'Synthetic organisation A' }).text));
        assert.match(board.value, /^Cyber security position: summary for the board or insurer\nOrganisation: Synthetic organisation A\nAssessment reference: [^\n]{8}\n/);
        assert.match(board.value, /What needs attention first:\n1\. /);
        assert.match(board.value, /^Cyber security position: summary for the board or insurer\nOrganisation: Synthetic organisation A\nAssessment reference: [^\n]{8}\nScope: Synthetic office and cloud scope\./);
        assert.match(board.value, /Not certification or independent assurance\./);
        assert.match(board.value, /\nNext steps: Agree [^\n]+$/);
        // #655: the board copy names its own organisation once, never another one, and still leaves the score to the paper.
        assert.equal(board.value.split("Synthetic organisation A").length, 2);
        assert.doesNotMatch(board.value, /shared-preview-organisation|46\.4%/);
        const report = handoff.querySelector('.board-paper');
        assert.match(report.textContent, /Synthetic organisation A/);
        assert.match(report.textContent, /Author and role are not available/);
        assert.match(report.textContent, /Agree who will take the first gap/);
        assert.ok(report.querySelector('ol').children.length > 0);
        assert.equal(handoff.querySelectorAll('a').length, 0);
        controller.destroy();
    });
    test('offers Copy or print this summary with the same text as the results view', async () => {
        const fetch = jest.fn(async () => reply(200, { available: false }));
        const { dom, handoff, controller } = await withEnquiry(fetch);
        assert.equal(handoff.className, 'picture-summary');
        assert.equal(handoff.querySelector('summary').textContent, 'Copy or print a summary');
        const input = handoff.querySelector('textarea'), label = handoff.querySelector('label');
        assert.equal(label.htmlFor, input.id); assert.equal(input.readOnly, true);
        const { questionnaire, record, metadata } = summarySource();
        assert.equal(input.value, questionnaire.providerSummary(record, metadata).text);
        assert.match(input.value, /^Cyber security assessment\nScope: Synthetic office and cloud scope\./);
        assert.doesNotMatch(input.value, /Synthetic organisation A|shared-preview-organisation|46\.4%/);
        assert.equal(handoff.querySelectorAll('a').length, 0);
        // The scrolling field is swapped for the full text on paper, so every follow-up prints.
        const printed = handoff.querySelector('pre');
        assert.equal(printed.className, 'picture-summary-print'); assert.equal(printed.textContent, input.value);
        assert.equal(printed.getAttribute('aria-hidden'), 'true');
        const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '../app/dashboard.css'), 'utf8');
        assert.match(css, /\.picture-summary-print \{ display: none;[^}]*white-space: pre-wrap;/);
        assert.match(css, /@media print \{ \.picture-summary textarea \{ display: none; \} \.picture-summary-print \{ display: block; \} \}/);
        assert.equal(dom.window.print, undefined);
        assert.deepEqual(handoff.querySelectorAll('button').map(button => button.textContent), ['Copy summary', 'Copy board summary']);
        controller.destroy();
    });
    test('copies with the shared clipboard behaviour, falls back to selecting, prints, and calls no new endpoint', async () => {
        const writeText = jest.fn(async () => undefined), print = jest.fn();
        const fixtures = buildFixtures(), seed = clone(fixtures.tenants[0]); seed.assessments = [mixed()];
        const transport = createSyntheticTransport(seed, fixtures.metadata, fixtures), dom = createDom();
        const fetch = jest.fn(async () => reply(200, { available: true }));
        Object.assign(dom.window, { fetch, AbortController, print, navigator: { clipboard: { writeText } } });
        const controller = picture.mount(dom.root, { metadata: fixtures.metadata, organisationId: seed.model.context.organisationId,
            client: createClient({ metadata: fixtures.metadata, fetch: transport.fetch }), displayName: 'Synthetic organisation A' });
        await flush();
        const handoff = dom.root.querySelector('.picture-summary');
        const input = handoff.querySelector('textarea'), status = handoff.querySelector('[role="status"]');
        const press = label => handoff.querySelectorAll('button').find(button => button.textContent === label).click();
        assert.deepEqual(handoff.querySelectorAll('button').map(button => button.textContent), ['Copy summary', 'Copy board summary', 'Print board summary', 'Print these results']);
        press('Copy summary'); await flush();
        expect(writeText).toHaveBeenCalledWith(input.value); assert.equal(status.textContent, 'Summary copied.');
        writeText.mockRejectedValueOnce(new Error('denied'));
        press('Copy summary'); await flush();
        assert.equal(status.textContent, 'Summary selected. Press Ctrl+C or Cmd+C to copy it.');
        assert.equal(dom.document.activeElement, input);
        // #662: paper gets the summary alone; the rest of the page is hidden for print only, then restored.
        const summaryPrinted = handoff.querySelectorAll('.picture-summary-print').find(item => !item.classList.contains('picture-board-print'));
        assert.equal(summaryPrinted.textContent, input.value);
        print.mockImplementationOnce(() => {
            assert.ok(summaryPrinted.classList.contains('picture-print-only'));
            assert.ok(input.classList.contains('picture-print-hide'));
        });
        press('Print these results'); assert.equal(print.mock.calls.length, 1);
        assert.equal(summaryPrinted.classList.contains('picture-print-only'), false);
        assert.equal(dom.root.querySelectorAll('.picture-print-hide').length, 0);
        // Print board summary hides everything else for print only, then restores the page.
        const boardPrinted = handoff.querySelector('.picture-board-print');
        print.mockImplementationOnce(() => {
            assert.ok(boardPrinted.classList.contains('picture-print-only'));
            assert.ok(handoff.querySelector('textarea').classList.contains('picture-print-hide'));
        });
        press('Print board summary'); assert.equal(print.mock.calls.length, 2);
        assert.equal(boardPrinted.classList.contains('picture-print-only'), false);
        assert.equal(dom.root.querySelectorAll('.picture-print-hide').length, 0);
        expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/enquiry']);
        controller.destroy();
    });
    test('a late availability answer after teardown changes nothing', async () => {
        let resolve; const fetch = () => new Promise(done => { resolve = done; });
        const { help, controller } = await withEnquiry(fetch);
        controller.destroy(); resolve(reply(200, { available: true })); await flush();
        assert.equal(help.hidden, true);
    });
});

// Overview "Actions" card (I4): display-only over improvement/list responses.
const ACTIONS_AS_OF = '2026-11-12T03:00:00.000Z';
const SUBJECT_KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
function planAction(actionId, status, dueDate, extra = {}) {
    return { actionId, status, dueDate, ownerSubjectKey: null, ...extra,
        isOverdue: status !== 'completed' && dueDate !== null && dueDate < ACTIONS_AS_OF.slice(0, 10),
        rationale: { suggestedAction: 'Synthetic action ' + actionId } };
}
const planList = actions => ({ schemaVersion: 1, asOf: ACTIONS_AS_OF, actions });
function actionsCard(settings = {}) {
    const opened = [], reads = [], targeted = [];
    const readActions = settings.readActions || (() => { reads.push(1); return Promise.resolve(settings.value); });
    const dom = setup({ ...settings, options: { openImprovement: value => opened.push(value),
        openAction: value => targeted.push(value), readActions, ...settings.options } });
    return { ...dom, opened, reads, targeted };
}

test('Overview gives the work directly while retaining the saved suggestion and owner', () => {
    const action = planAction('mail', 'open', null, { ownerLabel: 'Office manager' });
    const stored = 'Ask your email or IT provider to switch on anti-spoofing and phishing filters.';
    action.rationale.suggestedAction = stored;
    const summary = picture.actionSummary({ more: false, lists: [planList([action])] });
    assert.equal(summary.next[0].title, 'Switch on anti-spoofing and phishing filters.');
    assert.equal(summary.next[0].owner, 'Office manager');
    assert.equal(action.rationale.suggestedAction, stored);
});

test('Actions card shows overdue and next-14-day counts with up to three titles and label owners only', async () => {
    const value = { more: false, lists: [planList([
        planAction('o1', 'open', '2026-11-01', { ownerLabel: 'Aroha (office manager)' }),
        planAction('o2', 'blocked', '2026-11-02', { ownerSubjectKey: SUBJECT_KEY }),
        planAction('o3', 'in_progress', '2026-11-03'), planAction('o4', 'open', '2026-11-04'),
        planAction('done', 'completed', '2026-10-01'), planAction('none', 'open', null)
    ]), planList([
        planAction('s1', 'open', '2026-11-12'), planAction('s2', 'open', '2026-11-26', { ownerLabel: '<b>Kiri</b>' }),
        planAction('late', 'open', '2026-11-27')
    ])] };
    value.lists[0].actions[2].rationale.suggestedAction = '<img src=x onerror=alert(1)>';
    value.lists[0].scope = { planId: 'plan-first' }; value.lists[0].planRevision = 4;
    value.lists[1].scope = { planId: 'plan-second' }; value.lists[1].planRevision = 1;
    const dom = actionsCard({ value }); await flush();
    const card = dom.root.querySelector('.picture-actions');
    assert.ok(card); assert.equal(dom.root.children[0], card);
    assert.equal(card.getAttribute('aria-labelledby'), card.querySelector('h3').id);
    assert.equal(card.querySelector('h3').textContent, 'Next open actions');
    assert.deepEqual(card.querySelectorAll('h4').map(node => node.textContent), ['Overdue (4)', 'Due in the next 14 days (2)']);
    const next = card.querySelector('.picture-actions-next');
    assert.deepEqual([...next.querySelectorAll('a')].map(node => node.textContent),
        ['<img src=x onerror=alert(1)>', 'Synthetic action o1', 'Synthetic action o2']);
    assert.match(next.textContent, /In progress · Due 3 Nov 2026/);
    assert.match(next.textContent, /Open · Due 1 Nov 2026 · Owner: Aroha \(office manager\)/);
    assert.match(next.textContent, /Blocked · Due 2 Nov 2026/);
    assert.equal(next.querySelector('img'), null);
    next.querySelector('a').click();
    assert.deepEqual(dom.targeted, [{ planId: 'plan-first', actionId: 'o3', planRevision: 4 }]);
    const [overdue, soon] = card.querySelectorAll('.picture-actions-list');
    assert.deepEqual(overdue.querySelectorAll('.picture-action-title').map(node => node.textContent),
        ['Synthetic action o4']);
    assert.equal(card.querySelector('img'), null);
    assert.deepEqual(soon.querySelectorAll('.picture-action-title').map(node => node.textContent), ['Synthetic action s1', 'Synthetic action s2']);
    assert.match(overdue.textContent, /Due 4 Nov 2026/);
    assert.match(soon.textContent, /Owner: <b>Kiri<\/b>/);
    assert.doesNotMatch(card.textContent, /aaaaaaaa|bbbbbbbb|Synthetic action (done|none|late)/);
    const link = card.querySelector('.picture-actions-plan');
    assert.equal(link.textContent, 'View the full plan'); assert.equal(link.href, '#improvement-plan');
    link.click(); assert.deepEqual(dom.opened, [undefined]);
    assert.match(dom.root.textContent, /46\.4%–60\.7%/);
    click(dom, 'Refresh'); await flush();
    assert.equal(dom.root.querySelectorAll('.picture-actions').length, 1);
    dom.controller.destroy();
});

test('a newer submission warns before the action list and links to the plan without selecting a job', async () => {
    const list = planList([planAction('assigned', 'open', '2026-12-20')]);
    list.source = { assessmentId: 'assessment-earlier', scoreAsOf: '2020-01-01T00:00:00.000Z' };
    const dom = actionsCard({ records: [mixed()], value: { more: false, lists: [list] } });
    await flush();
    const card = dom.root.querySelector('.picture-actions');
    const notice = card.querySelector('.picture-actions-superseded');
    assert.ok(notice.classList.contains('ncsc-warning'));
    assert.match(notice.querySelector('[role="alert"]').textContent, /may be out of date/);
    assert.ok(card.children.indexOf(notice) < card.children.indexOf(card.querySelector('.picture-actions-next')));
    const link = notice.querySelector('a');
    assert.equal(link.textContent, 'Open the Improvement Plan');
    assert.equal(link.href, '#improvement-plan');
    link.click();
    assert.deepEqual(dom.opened, [undefined]);
    assert.deepEqual(dom.targeted, []);
    dom.controller.destroy();
    link.click();
    assert.equal(dom.opened.length, 1);
});

test('Actions card stays hidden until there is a submitted result', async () => {
    const draft = buildFixtures().tenants[0].assessments.find(record => record.status !== 'submitted');
    for (const records of [[], [draft]]) {
        const dom = actionsCard({ records, value: { more: false, lists: [] }, options: { openCyber() {} } }); await flush(); await flush();
        assert.equal(dom.root.querySelector('.picture-actions'), null);
        assert.doesNotMatch(dom.root.textContent, /No actions yet|Start with your top three gaps/);
        dom.controller.destroy();
    }
});

test('the first recommendation has its own Plan this control and links to the remaining checks', async () => {
    const dom = actionsCard({ value: { more: false, lists: [] }, options: { planGap: async () => true } }); await flush();
    const card = dom.root.children[0].querySelector('.picture-priority');
    assert.ok(card.classList.contains('picture-priority'));
    assert.equal(card.querySelector('.picture-actions-empty').textContent, 'No improvement-plan actions saved yet.');
    assert.equal(card.querySelector('button').getAttribute('aria-label'), 'Plan this: ' + card.querySelector('h3').textContent);
    assert.equal(card.querySelector('button').classList.contains('dashboard-button-secondary'), false);
    const others = dom.root.querySelector('.picture-ranked-gaps'), heading = others.querySelector('h3');
    assert.equal(others.querySelectorAll('.picture-top-gap').length, 2);
    assert.ok(others.querySelectorAll('.picture-top-gap').every(item => item.dataset.gapItem !== card.dataset.gapItem));
    const link = card.querySelector('a');
    assert.equal(link.textContent, 'View 2 more recommended checks');
    link.click(); assert.equal(dom.document.activeElement, heading);
    dom.controller.destroy();
});

test('unassigned plan suggestions follow the recommendation and assigned work leads it', async () => {
    for (const ownerLabel of ['', 'Workshop lead']) {
        const dom = actionsCard({ value: { more: false, lists: [planList([planAction('gap', 'open', null, { ownerLabel })])] },
            options: { planGap: async () => true } });
        await flush();
        const priority = dom.root.querySelector('.picture-priority'), card = dom.root.querySelector('.picture-actions');
        if (ownerLabel) {
            assert.equal(dom.root.children[0], card);
            assert.match(card.textContent, /Owner: Workshop lead/);
        } else {
            assert.deepEqual(priority.parentElement.children, [priority, card]);
            assert.match(card.textContent, /Unassigned plan actions/);
        }
        dom.controller.destroy();
    }
});

test('the Actions read starts beside the assessment read and does not wait for it', async () => {
    const fixtures = buildFixtures(), seed = clone(fixtures.tenants[0]); seed.assessments = [mixed()];
    const transport = createSyntheticTransport(seed, fixtures.metadata, fixtures);
    const inner = createClient({ metadata: fixtures.metadata, fetch: transport.fetch });
    let release; const gate = new Promise(resolve => { release = resolve; });
    const client = { list: async input => { await gate; return inner.list(input); }, read: (...args) => inner.read(...args) };
    const dom = actionsCard({ client, value: { more: true, lists: [planList([planAction('o1', 'open', '2026-11-01')])] } });
    await flush();
    assert.equal(dom.reads.length, 1);
    assert.match(dom.root.querySelector('.picture-actions').textContent, /Overdue \(1\).*Counts cover the first five saved plans/s);
    release(); await flush();
    assert.equal(dom.root.querySelectorAll('.picture-actions').length, 1);
    assert.match(dom.root.textContent, /46\.4%–60\.7%/);
    dom.controller.destroy();
});

test('a failed, invalid or unavailable Actions read leaves no card and the rest of Overview intact', async () => {
    const invalid = { more: false, lists: [planList([{ ...planAction('o1', 'open', '2026-11-01'), rationale: null }])] };
    for (const settings of [{ readActions: () => Promise.reject(new Error('synthetic')) },
        { readActions: () => { throw new Error('synthetic'); } }, { value: invalid }, { value: null }]) {
        const dom = actionsCard(settings); await flush();
        assert.equal(dom.root.querySelector('.picture-actions'), null);
        assert.match(dom.root.textContent, /46\.4%–60\.7%/);
        dom.controller.destroy();
    }
    let called = 0;
    const dom = setup({ options: { readActions: () => { called++; return Promise.resolve({ more: false, lists: [] }); } } }); await flush();
    assert.equal(called, 0); assert.equal(dom.root.querySelector('.picture-actions'), null);
    dom.controller.destroy();
});

describe('honest saved-assessment comparisons', () => {
    test.each([
        ['greater coverage', allResponses('unknown'), allResponses('yes'), 'Previous 0 of 14; selected 14 of 14', 0, true],
        ['same counts, different questions', allResponses().map((row, index) => ({ ...row, optionId: index === 0 ? 'unknown' : 'yes' })),
            allResponses().map((row, index) => ({ ...row, optionId: index === 1 ? 'unknown' : 'yes' })),
            'Previous 13 of 14; selected 13 of 14', 12, true],
        ['unchanged unresolved coverage', mixedResponses(), mixedResponses(), 'Previous 12 of 14; selected 12 of 14', 12, false]
    ])('%s stays descriptive, never an improvement or decline', async (_label, before, after, coverage, shared, differs) => {
        const earlier = submittedAt('assessment-before', '2026-09-10T00:00:00.000Z', before);
        const later = submittedAt('assessment-after', '2026-10-10T00:00:00.000Z', after);
        const original = clone([earlier, later]), { client, writes } = trendClient([earlier, later]);
        const dom = setup({ client }); await flush();
        const metrics = dom.root.querySelector('.picture-metrics').textContent;
        click(dom, 'Compare with previous assessment'); await flush();
        const section = trendSection(dom);
        assert.ok(section.querySelector('.picture-trend-coverage').textContent.includes(coverage));
        assert.ok(section.textContent.includes(shared + ' questions have one of these answers in both.'));
        assert.match(section.textContent, /Unknown and Not applicable answers stay unresolved/);
        assert.doesNotMatch(section.textContent, /unapproved N\/A|approval workflow/);
        assert.match(section.textContent, /same saved scope description\. That still does not show the same real-world setup, so this is not a measure of improvement or decline/);
        assert.doesNotMatch(section.textContent, /use the same set of questions/);
        assert.equal(section.textContent.includes('The set of questions answered Yes, Partial or No also differs.'), differs);
        if (_label === 'unchanged unresolved coverage') assert.equal(section.querySelector('.picture-trend-changes-none').textContent, 'No answers changed.');
        assert.doesNotMatch(section.textContent, /Up \d|Down \d|No change|Lower-bound change/);
        assert.deepEqual(section.querySelector('thead').querySelectorAll('th').map(cell => cell.textContent), ['Area', 'Previous', 'Selected']);
        assert.equal(dom.root.querySelector('.picture-metrics').textContent, metrics);
        assert.deepEqual([earlier, later], original); assert.equal(writes(), 0);
        dom.controller.destroy();
    });

    test.each(['profile', 'weights', 'tenant'])('a rejected %s binding cannot supply comparison coverage', async field => {
        const earlier = submittedAt('assessment-before', '2026-09-10T00:00:00.000Z', allResponses('yes'));
        const later = submittedAt('assessment-after', '2026-10-10T00:00:00.000Z', allResponses('no'));
        const { client } = trendClient([earlier, later]), read = client.read;
        client.read = async id => {
            const response = await read(id);
            if (id === earlier.assessmentId) {
                if (field === 'profile') response.assessment.profileRef.profileVersion = 'unaccepted-profile';
                if (field === 'weights') response.assessment.submission.evaluation.atoms[0].weight = 2;
                if (field === 'tenant') response.assessment.submission.evaluation.provenance.organisationId = 'another-organisation';
            }
            return response;
        };
        const dom = setup({ client }); await flush();
        click(dom, 'Compare with previous assessment'); await flush();
        const section = trendSection(dom);
        assert.match(section.textContent, /results could not be shown, so no change is shown/);
        assert.equal(section.querySelector('table'), null);
        assert.equal(section.querySelector('.picture-trend-coverage'), null);
        assert.match(dom.root.querySelector('.picture-metrics').textContent, /0.0%/);
        dom.controller.destroy();
    });
});

test('one live status announces loading and its end without leaving the page', async () => {
    let release; const record = mixed();
    const client = { list: () => new Promise(done => { release = () => done({ assessments: [record], nextAfterAssessmentId: null }); }),
        read: async () => ({ assessment: record }) };
    const dom = setup({ client });
    const status = dom.root.querySelector('.picture-status');
    assert.equal(status.getAttribute('role'), 'status');
    assert.equal(status.textContent, 'Loading saved assessment…'); assert.equal(status.hidden, false);
    assert.ok(!status.classList.contains('picture-status-quiet'));
    release(); await flush();
    // The same element stays in place, so screen readers hear the change.
    assert.equal(dom.root.querySelector('.picture-status'), status);
    assert.equal(status.parentElement, dom.root);
    assert.equal(status.textContent, 'Saved assessment loaded.');
    assert.ok(status.classList.contains('picture-status-quiet'));
    assert.match(dom.root.textContent, /46\.4%–60\.7%/);
    dom.controller.destroy();
});

test('an empty organisation hears that there are no saved assessments yet', async () => {
    const dom = setup({ records: [] }); await flush();
    const status = dom.root.querySelector('.picture-status');
    assert.equal(status.textContent, 'No saved assessments yet.');
    assert.ok(status.classList.contains('picture-status-quiet'));
    dom.controller.destroy();
});

// #878: actions from a plan whose assessment has a later submitted one say so,
// while that earlier plan is the newest plan there is.
test('Next open actions labels actions from a plan built on an earlier assessment', async () => {
    const current = mixed();
    const older = planList([planAction('old-mfa', 'open', '2026-12-20', { ownerLabel: 'Named owner' })]);
    older.scope = { planId: 'plan-old' }; older.planRevision = 2;
    older.source = { assessmentId: 'assessment-earlier', scoreAsOf: '2020-01-01T00:00:00.000Z' };
    const dom = actionsCard({ records: [current], value: { more: false, lists: [older] } }); await flush();
    const card = dom.root.querySelector('.picture-actions');
    const rows = card.querySelector('.picture-actions-next').children;
    const text = id => rows.find(row => row.textContent.includes('Synthetic action ' + id)).textContent;
    assert.match(text('old-mfa'), /Owner: Named owner · From the earlier assessment submitted 1 Jan 2020/);
    assert.match(card.querySelector('.picture-actions-superseded').textContent, /come from an earlier assessment and may be out of date/);
    dom.controller.destroy();
});

// #903: once a plan exists from the newer assessment, the earlier plan's actions and the notice go.
test('Next open actions drops an earlier plan\'s actions once a plan from the newer assessment exists', async () => {
    const current = mixed();
    const older = planList([planAction('old-mfa', 'open', '2026-12-20', { ownerLabel: 'Named owner' }),
        planAction('old-overdue', 'open', '2020-01-02')]);
    older.scope = { planId: 'plan-old' }; older.planRevision = 2;
    older.source = { assessmentId: 'assessment-earlier', scoreAsOf: '2020-01-01T00:00:00.000Z' };
    const fresh = planList([planAction('new-one', 'open', '2026-12-21', { ownerLabel: 'Site manager (synthetic)' })]);
    fresh.scope = { planId: 'plan-new' }; fresh.planRevision = 0;
    fresh.source = { assessmentId: current.assessmentId, scoreAsOf: current.updatedAt };
    const dom = actionsCard({ records: [current], value: { more: false, lists: [older, fresh] } }); await flush();
    const card = dom.root.querySelector('.picture-actions');
    assert.doesNotMatch(card.textContent, /Synthetic action old-/);
    assert.match(card.querySelector('.picture-actions-next').textContent, /Synthetic action new-one[\s\S]*Due 21 Dec 2026 · Owner: Site manager \(synthetic\)/);
    assert.doesNotMatch(card.textContent, /earlier assessment/);
    assert.equal(card.querySelector('.picture-actions-superseded'), null);
    assert.match(card.textContent, /Overdue \(0\)/);
    dom.controller.destroy();
});

// #903 (review): a newer plan with no actions still supersedes the earlier plan's actions.
test('an empty plan from the newer assessment still hides the earlier plan\'s actions', async () => {
    const current = mixed();
    const older = planList([planAction('old-mfa', 'open', '2026-12-20'), planAction('old-overdue', 'open', '2020-01-02')]);
    older.scope = { planId: 'plan-old' }; older.planRevision = 2;
    older.source = { assessmentId: 'assessment-earlier', scoreAsOf: '2020-01-01T00:00:00.000Z' };
    const fresh = planList([]);
    fresh.scope = { planId: 'plan-new' }; fresh.planRevision = 0;
    fresh.source = { assessmentId: current.assessmentId, scoreAsOf: current.updatedAt };
    const summary = picture.actionSummary({ more: false, lists: [older, fresh] });
    assert.equal(summary.next.length, 0);
    assert.equal(summary.overdue.count, 0);
});

test('Next open actions adds no label when the plan is from the latest assessment', async () => {
    const current = mixed();
    const list = planList([planAction('only', 'open', '2026-12-20')]);
    list.scope = { planId: 'plan-only' }; list.planRevision = 0;
    list.source = { assessmentId: current.assessmentId, scoreAsOf: current.updatedAt };
    const dom = actionsCard({ records: [current], value: { more: false, lists: [list] } }); await flush();
    const card = dom.root.querySelector('.picture-actions');
    assert.doesNotMatch(card.textContent, /earlier assessment/);
    assert.equal(card.querySelector('.picture-actions-superseded'), null);
    dom.controller.destroy();
});
