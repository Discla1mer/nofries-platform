'use strict';

// Scoring v2 (#399), browser slice: questionnaire metadata for profile
// 2026-11-28.1 and the questionnaire's results for a retained v2 assessment.
// The real service, handlers, store transitions and evaluator run; only the
// durable transaction is replaced, as in ncscQuestionnaire.test.js.
const crypto = require('crypto');
const { createNcscQuestionnaireMetadata, createNcscQuestionnaireMetadataV2 } = require('../api/shared/ncscQuestionnaireMetadata');
const clientModule = require('../api/shared/protectedAssets/ncscAssessmentClient');
const questionnaire = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');
const { createNcscFrameworkProfileV2 } = require('../api/shared/assessmentEngine/ncscFrameworkProfileV2');
const { createNcscAssessmentHandlers } = require('../api/shared/ncscAssessmentHandlers');
const { createNcscAssessmentService, normaliseNcscCommand, projectNcscDetail, projectNcscSummary } = require('../api/shared/ncscAssessmentService');
const { makeVersion, stableIntent } = require('../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { ncscFixture, createClock, createContext, createCommand, saveCommand, submitCommand, clone } = require('./fixtures/ncscAssessmentFixture');
const { createDom } = require('./fixtures/dashboardDom');

const PREFIX = '/api/dashboard/ncsc/assessments';
const V1 = () => createNcscQuestionnaireMetadata();
const V2 = () => createNcscQuestionnaireMetadataV2();
// The worked example in #399, in profile order: 26.1% with two "I don't know" answers (25.3% before patching weight 3, #729).
const EXAMPLE = ['no', 'ad_hoc', 'partly', 'partly', 'partly', 'mfa_text_code', 'unknown', 'partly', 'partly', 'no', 'no',
    'no', 'ad_hoc', 'partly', 'no', 'unknown'];
const pause = () => new Promise(resolve => setImmediate(resolve));
const sha256 = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status,
    headers: { 'content-type': 'application/json; charset=utf-8' } });
const v2Answers = (answers = EXAMPLE) => NCSC_V2_CONTEXT.questionIds.map((itemId, index) => ({ itemId, optionId: answers[index],
    rationale: answers[index] === 'not_applicable' ? { text: 'Synthetic: no office network.' } : null }));

let flag;
beforeEach(() => { flag = process.env.NOFRIES_NCSC_PROFILE_V2; process.env.NOFRIES_NCSC_PROFILE_V2 = 'true'; });
afterEach(() => { if (flag === undefined) delete process.env.NOFRIES_NCSC_PROFILE_V2; else process.env.NOFRIES_NCSC_PROFILE_V2 = flag; });

// New assessments are created on `createWith` (create-on-v2 is a later step of #399).
async function backend(createWith = NCSC_V2_CONTEXT, settings = {}) {
    // After 2026-11-18, when the v2 profile takes effect.
    const at = '2026-11-30T09:00:00.000Z', fixture = ncscFixture({ now: at }), clock = createClock(at);
    const context = await createContext(fixture.scope, clock);
    const versions = new Map();
    const repository = {
        async listNcscAssessments(_context, page) {
            const ids = [...versions.keys()].sort().filter(id => !page.afterAssessmentId || id > page.afterAssessmentId);
            const selected = ids.slice(0, page.limit);
            return { schemaVersion: 1, assessments: selected.map(id => projectNcscSummary(versions.get(id))),
                nextAfterAssessmentId: ids.length > selected.length ? selected.at(-1) : null };
        },
        async readNcscAssessment(_context, selector) {
            return { schemaVersion: 1, assessment: projectNcscDetail(versions.get(selector.assessmentId)) };
        },
        async executeNcscAssessment(current, input) {
            const command = normaliseNcscCommand(input), intent = stableIntent(current, command);
            const value = makeVersion(intent, command.idempotencyKey, versions.get(command.assessmentId) || null,
                fixture.state.tenantAggregate, clock.now(), command.action === 'create' ? createWith : undefined);
            versions.set(command.assessmentId, value);
            return clone({ schemaVersion: 1, action: command.action, assessment: projectNcscDetail(value) });
        }
    };
    const service = createNcscAssessmentService({ repository, requestContext: { resolve: async () => context } });
    const handlers = createNcscAssessmentHandlers({ service, guardMutation: async () => true });
    const fetch = jest.fn(async (url, init) => {
        const parsed = new URL(url, 'https://synthetic.invalid');
        const request = { method: init.method || 'GET', query: Object.fromEntries(parsed.searchParams),
            ...(init.body === undefined ? {} : { body: JSON.parse(init.body) }) };
        const response = await handlers.handleRequest(request, decodeURIComponent(parsed.pathname.slice(PREFIX.length).replace(/^\//, '')));
        return reply(response.body, response.status);
    });
    const profileMetadata = settings.profileMetadata === undefined ? [V2()] : settings.profileMetadata;
    return { fetch, versions, clock, organisationId: fixture.scope.organisationId,
        client: clientModule.createClient({ metadata: V1(), ...(profileMetadata ? { profileMetadata } : {}), fetch }),
        execute: command => repository.executeNcscAssessment(context, command) };
}
async function submittedV2(answers = EXAMPLE, id = 'assessment-a') {
    const h = await backend();
    await h.execute(createCommand(id, 'create-' + id)); await h.execute(saveCommand(id, 0, 'save-' + id, v2Answers(answers)));
    const response = await h.execute(submitCommand(id, 1, 'submit-' + id));
    return { h, assessment: response.assessment };
}
function mountUi(h, settings = {}) {
    const dom = createDom(); dom.root = dom.document.createElement('div');
    const controller = questionnaire.mount(dom.root, { metadata: V1(), profileMetadata: [V2()], client: h.client,
        organisationId: h.organisationId, presentationMode: 'editable', window: dom.window, autosaveIdleMs: 0, autoAdvanceMs: 0, ...settings });
    return { ...dom, controller };
}
async function until(predicate) {
    const end = Date.now() + 4000;
    while (!predicate() && Date.now() < end) await pause();
    expect(Boolean(predicate())).toBe(true);
}
const listButton = ui => (ui.root.querySelector('.ncsc-assessment-list')?.querySelectorAll('button') || [])[0];

describe('v2 questionnaire metadata', () => {
    test('v1 metadata is byte-identical to main and v2 projects the 16-question profile without scoring data', () => {
        // Digest of JSON.stringify(createNcscQuestionnaireMetadata()) at main 136a264.
        expect(sha256(V1())).toBe('c15efe24838eea00c3e84b0a3874d4825539a6ed48a449889c64dd4250a5c3ba');
        const v2 = V2(), profile = createNcscFrameworkProfileV2();
        expect(v2.profileRef).toEqual(NCSC_V2_CONTEXT.profileRef);
        expect(v2.questions.map(question => question.id)).toEqual(NCSC_V2_CONTEXT.questionIds);
        v2.questions.forEach(question => {
            const source = profile.questions.find(row => row.id === question.id);
            expect(question.prompt).toBe(source.prompt);
            if (question.id === 'NF-NCSC-CC-SV-01-Q1') {
                const callback = 'When bank details change, pause the payment. Call a number already in your records. If you cannot confirm the change, do not pay.';
                expect(question.guidance).toEqual({ ...source.guidance, summary: callback, startingActions: [callback] });
            } else expect(question.guidance).toEqual(source.guidance);
            expect(question).not.toHaveProperty('smallBusiness');
        });
        expect(v2.limitations).toContain('This is a No Fries planning score from your answers, not an official NCSC or CS-CMM rating.');
        expect(JSON.stringify(v2)).not.toMatch(/implementationFactor|"weight"|"sourceIds"|sourceReferences/);
        expect(Object.isFrozen(v2.questions[0])).toBe(true);
        expect(() => clientModule.createClient({ metadata: V1(), profileMetadata: [V2()], fetch: jest.fn() })).not.toThrow();
    });

    test('the browser pins equal the server profile and evaluator for every answer and question', async () => {
        const profile = createNcscFrameworkProfileV2();
        // Each answer on its own: the browser's per-atom check accepts the server's credit only if its table agrees.
        for (const optionId of ['yes', 'partly', 'ad_hoc', 'no', 'unknown']) {
            const { h, assessment } = await submittedV2(EXAMPLE.map((_, index) => index === 5 ? 'mfa_key' : optionId), 'a-' + optionId);
            expect(questionnaire.resultModel(assessment, V2(), h.organisationId)).not.toBeNull();
        }
        for (const optionId of profile.questions[5].responseOptionIds) {
            const { h, assessment } = await submittedV2(EXAMPLE.map((answer, index) => index === 5 ? optionId : answer), 'm-' + optionId);
            const model = questionnaire.resultModel(assessment, V2(), h.organisationId);
            expect(model).not.toBeNull();
            const row = model.domains.flatMap(domain => domain.controls.flatMap(control => control.questions)).find(item => item.itemId === 'NF-NCSC-MCSS-MF-01-Q2');
            expect(row).toMatchObject({ responseOptionId: optionId, weight: 2 });
        }
    });
});

describe('v2 results in the questionnaire', () => {
    test('#732: Correct answers starts a new assessment with the same scope and the submitted answers filled in', async () => {
        const answers = EXAMPLE.slice(); answers[13] = 'not_applicable';
        const { h, assessment } = await submittedV2(answers, 'assessment-first');
        const ui = mountUi(h, { autosaveIdleMs: 5 }); await until(() => listButton(ui)); listButton(ui).click();
        const correct = () => ui.root.querySelectorAll('button').find(b => b.textContent === 'Correct answers');
        await until(() => correct());
        expect(ui.root.querySelector('.ncsc-correction').textContent).toContain('This result stays in your history.');
        correct().click();
        await until(() => h.versions.size === 2);
        const id = [...h.versions.keys()].find(key => key !== 'assessment-first');
        const created = h.versions.get(id);
        expect(projectNcscDetail(created).scopePopulation.description).toBe(assessment.scopePopulation.description);
        // The answers are filled in as unsaved changes and autosaved into the new draft, never into the submitted one.
        await until(() => (h.versions.get(id).envelope.state.responses || []).length === 16);
        const saved = h.versions.get(id).envelope.state.responses.map(r => [r.itemId, r.optionId]).sort();
        expect(saved).toEqual(assessment.responses.map(r => [r.itemId, r.optionId]).sort());
        expect(h.versions.get('assessment-first').envelope.state.status).toBe('submitted');
        expect(h.versions.get(id).envelope.state.status).not.toBe('submitted');
    });

    test('#732: a correction whose create is retried through "Try the save again" still fills in the submitted answers', async () => {
        const { h, assessment } = await submittedV2(EXAMPLE, 'assessment-first');
        const real = h.fetch.getMockImplementation(); let failCreate = true;
        h.fetch.mockImplementation(async (url, init) => {
            if (failCreate && init.method === 'POST') { failCreate = false; return reply({ code: 'ncsc_unavailable' }, 503); }
            return real(url, init);
        });
        const ui = mountUi(h, { autosaveIdleMs: 5 }); await until(() => listButton(ui)); listButton(ui).click();
        const find = text => ui.root.querySelectorAll('button').find(b => b.textContent === text);
        await until(() => find('Correct answers')); find('Correct answers').click();
        await until(() => find('Try the save again')); expect(h.versions.size).toBe(1);
        find('Try the save again').click();
        await until(() => h.versions.size === 2);
        const id = [...h.versions.keys()].find(key => key !== 'assessment-first');
        await until(() => (h.versions.get(id).envelope.state.responses || []).length === 16);
        expect(h.versions.get(id).envelope.state.responses.map(r => [r.itemId, r.optionId]).sort())
            .toEqual(assessment.responses.map(r => [r.itemId, r.optionId]).sort());
    });

    test('#632 Not applicable rule: a claimed not-applicable answer is left out of the range and counts, and Results says so once', async () => {
        const answers = EXAMPLE.slice(); answers[13] = 'not_applicable';
        const base = questionnaire.resultModel((await submittedV2()).assessment, V2(), 'shared-organisation');
        const { h, assessment } = await submittedV2(answers, 'assessment-na');
        const model = questionnaire.resultModel(assessment, V2(), h.organisationId);
        expect(model).not.toBeNull();
        expect(model).toMatchObject({ notApplicable: 1, pending: 0, total: 15 });
        expect(model.denominatorWeight).toBe(base.denominatorWeight - 1);
        expect(model.unknown).toBe(base.unknown);
        const ui = mountUi(h); await until(() => listButton(ui)); listButton(ui).click();
        await until(() => ui.root.querySelector('.ncsc-result-metric'));
        const panel = ui.root.querySelector('.ncsc-results');
        expect(panel.textContent).toContain('1 question marked not applicable, with your reason, is left out.');
        expect(panel.textContent).toContain('(1 not applicable)');
        expect(panel.textContent).not.toContain('The higher figure adds answers still to confirm: Unknown, and Not applicable.');
        expect(questionnaire.notApplicableLeftOut(3)).toBe('3 questions marked not applicable, with your reason, are left out.');
    });

    test('#873: Not applicable on a critical question is not confirmed, and Results and the board summary say how much weight', async () => {
        expect(questionnaire.notApplicableNotConfirmedItemIds).toEqual(
            require('../api/shared/assessmentEngine/assessmentEvaluatorV2').NOT_APPLICABLE_NOT_CONFIRMED['nz-ncsc-mcss-2025-v3-sme']);
        // Patching (weight 3, critical) and the network question (weight 1) both marked Not applicable.
        const answers = EXAMPLE.slice(); answers[3] = 'not_applicable'; answers[13] = 'not_applicable';
        const base = questionnaire.resultModel((await submittedV2()).assessment, V2(), 'shared-organisation');
        const { h, assessment } = await submittedV2(answers, 'assessment-critical-na');
        const model = questionnaire.resultModel(assessment, V2(), h.organisationId);
        expect(model).toMatchObject({ notApplicable: 1, notConfirmedNotApplicable: 1, pending: 0, total: 15,
            notApplicableWeight: { leftOut: 1, notConfirmed: 3, total: 32 } });
        expect(model.denominatorWeight).toBe(base.denominatorWeight - 1);
        expect(model.unknown).toBe(base.unknown + 1);
        const note = '1 of 32 weight left out as not applicable; 3 of 32 weight not confirmed (not applicable on a critical question).';
        expect(model.notApplicableNote).toBe(note);
        const board = questionnaire.boardSummary(assessment, V2()).text;
        expect(board).toContain('Not applicable answers: ' + note + ' ' + questionnaire.notApplicableRule(true));
        const ui = mountUi(h); await until(() => listButton(ui)); listButton(ui).click();
        await until(() => ui.root.querySelector('.ncsc-result-metric'));
        const panel = ui.root.querySelector('.ncsc-results');
        expect(panel.textContent).toContain(note);
        // #665: one wording for the rule, the same on Results and the board summary.
        expect(panel.textContent).toContain(questionnaire.notApplicableRule(true));
        expect(questionnaire.notApplicableRule(true, 'NF-NCSC-MCSS-PA-01-Q1')).toContain('counts as not confirmed');
        expect(questionnaire.notApplicableWeightNote(questionnaire.notApplicableWeight([]))).toBe('');
    });

    test('#632 a saved draft needs a fresh review, and never changes the pack or the check', async () => {
        const { h, assessment } = await submittedV2();
        const item = require('../api/shared/reporting/questionnaireAnswerPack').buildQuestionnaireAnswerPack(assessment).items[0];
        const previous = { ...item, version: 1, originalAnswer: item.answer, answer: 'Prior wording',
            sourceRevisionSha256: '0'.repeat(64), sourceAssessmentId: 'older',
            submittedAt: '2025-01-02T00:00:00.000Z', reviewedAt: '2025-02-02T00:00:00.000Z' };
        const reviewedAnswers = jest.fn(async (_, body) => {
            if (!body) return { answers: [previous] };
            Object.assign(previous, { version: 2, answer: body.answer, sourceRevisionSha256: body.revisionSha256, sourceAssessmentId: assessment.assessmentId });
            return { version: 2 };
        });
        const ui = mountUi(h, { reviewedAnswers });
        const find = label => ui.root.querySelectorAll('button').find(b => b.textContent === label);
        await until(() => listButton(ui)); listButton(ui).click();
        await until(() => find('Review and reuse answers'));
        expect(reviewedAnswers).not.toHaveBeenCalled();
        find('Review and reuse answers').click();
        await until(() => find('Review saved draft'));
        find('Review saved draft').click();
        const row = ui.root.querySelector('.ncsc-answer-list').querySelector('li');
        expect(row.textContent).toContain('Earlier check');
        expect(row.textContent).toContain('2025');
        const field = row.querySelector('textarea'), check = row.querySelector('input');
        expect(field.value).toBe(item.answer);
        find('Use previous wording').click();
        expect(field.value).toBe('Prior wording');
        const save = find('Save reviewed draft');
        expect(save.disabled).toBe(true);
        const confirm = () => { check.checked = true; for (const fn of check.events.change) fn(); };
        confirm(); expect(save.disabled).toBe(false);
        field.value = 'We need to check the accounts.';
        for (const fn of field.events.input) fn();
        expect(save.disabled).toBe(true);
        confirm(); save.click();
        await until(() => find('Copy reviewed draft'));
        expect(reviewedAnswers.mock.calls[1][1]).toEqual({ id: item.id, answer: field.value,
            expectedVersion: 1, reviewed: true, reuse: true, revisionSha256: assessment.revisionSha256 });
        find('Copy reviewed draft').click();
        await until(() => field.hidden === false);
        expect(field.value).toContain('We need to check the accounts.');
        expect(field.value).toContain(item.answer);
        expect(field.value).toContain(item.sourceQuestion);
        expect(ui.root.querySelector('.ncsc-questionnaire-answers').querySelector('textarea').value).not.toContain('Prior wording');
        expect((await h.client.read(assessment.assessmentId)).assessment).toEqual(assessment);
        ui.controller.destroy();
    });

    test('#632 unavailable storage leaves the existing answer pack usable', async () => {
        const { h } = await submittedV2();
        const ui = mountUi(h, { reviewedAnswers: async () => { throw new Error('unavailable'); } });
        await until(() => listButton(ui)); listButton(ui).click();
        const open = () => ui.root.querySelectorAll('button').find(b => b.textContent === 'Review and reuse answers');
        await until(open); open().click();
        await until(() => ui.root.textContent.includes('Saved drafts are unavailable'));
        expect(open().disabled).toBe(false);
        expect(ui.root.querySelector('.ncsc-questionnaire-answers').textContent).toContain('Copy all');
        ui.controller.destroy();
    });

    test('the worked example renders 26.1% (patching weight 3, #729) with v2 question text, weights and answer labels', async () => {
        const { h, assessment } = await submittedV2(), before = clone(assessment);
        const model = questionnaire.resultModel(assessment, V2(), h.organisationId);
        expect(model).toMatchObject({ lowerDisplay: '26.1%', upperDisplay: '35.5%', unknown: 2, denominatorWeight: 32,
            lowerCreditUnits: 835, completed: 14, total: 16 });
        expect(assessment).toEqual(before);
        // Never by the v1 metadata, and never by profileVersion alone.
        expect(questionnaire.resultModel(assessment, V1(), h.organisationId)).toBeNull();
        const near = clone(V2()); near.profileRef.catalogueSha256 = V1().profileRef.catalogueSha256;
        expect(questionnaire.resultModel(assessment, near, h.organisationId)).toBeNull();

        const ui = mountUi(h); await until(() => listButton(ui)); listButton(ui).click();
        await until(() => ui.root.querySelector('.ncsc-result-metric'));
        const panel = ui.root.querySelector('.ncsc-results');
        expect(panel.querySelector('.ncsc-result-value').textContent).toBe('26% in place');
        const card = panel.querySelector('.ncsc-scorecard');
        expect(card.querySelectorAll('.ncsc-result-value')).toHaveLength(1);
        expect(card.querySelector('.ncsc-answer-totals').textContent).toMatch(/16 submitted.*14 of 16.*87.5%/);
        expect(card.querySelectorAll('button')).toHaveLength(1);
        const action = card.querySelector('.ncsc-result-action');
        expect(action.textContent).toBe('Review 2 unknown answers');
        action.click();
        const confirm = panel.querySelector('.picture-confirm-next');
        expect(confirm.parentElement.open).toBe(true);
        expect(confirm.querySelectorAll('li')).toHaveLength(2);
        expect(ui.document.activeElement).toBe(confirm.querySelector('h4'));
        // #1551 item 6: one short line under the score, no caveat in the method notes.
        expect(panel.querySelectorAll('.ncsc-result-basis').map(p => p.textContent)).toEqual(['Based on your own answers.']);
        expect(panel.textContent).not.toContain('not an official NCSC or CS-CMM rating');
        expect(panel.textContent).not.toContain('No Fries weights every question equally');
        expect(panel.textContent).toContain(NCSC_V2_CONTEXT.profile.questions[14].prompt);
        expect(panel.textContent).toContain('Limit supplier access');
        expect(panel.textContent).not.toMatch(/(?:your|our|email or) IT provider/i);
        expect(panel.textContent).toContain('No Fries');
        expect(panel.textContent).toContain('Saved answer: Text or email code only. Weight: 2.');
        expect(panel.textContent).toContain('Saved answer: Sometimes, but not written down or checked. Weight: 2.');
        const report = require('../api/shared/reporting/questionnaireAnswerPack').buildQuestionnaireAnswerPack(assessment);
        const output = panel.querySelector('.ncsc-questionnaire-answers');
        expect(output.querySelectorAll('li').map(row => row.querySelector('p').textContent)).toEqual(report.items.map(item => item.answer));
        expect(output.querySelector('textarea').value).toContain(report.items[0].answer);
        expect(output.textContent).toContain(report.attribution);
        // 9 graded part-credit answers and 5 No: 14 gaps to fix, 2 "I don't know" to check.
        expect(panel.querySelector('.ncsc-verdict').textContent).toBe('You have 14 gaps to fix and 2 answers to check.');
        ui.controller.destroy();
    });

    test('the restore rows share a source but return to the chosen draft, keeping the filter and qualifications', async () => {
        const answers = EXAMPLE.slice();
        answers[NCSC_V2_CONTEXT.questionIds.indexOf('NF-NCSC-MCSS-DR-01-Q2')] = 'ad_hoc';
        answers[NCSC_V2_CONTEXT.questionIds.indexOf('NF-NCSC-MCSS-AI-01-Q1')] = 'yes';
        const { h, assessment } = await submittedV2(answers);
        const ui = mountUi(h);
        try {
            await until(() => listButton(ui)); listButton(ui).click();
            await until(() => ui.root.querySelector('.ncsc-questionnaire-answers'));
            const pack = ui.root.querySelector('.ncsc-questionnaire-answers');
            const { items } = require('../api/shared/reporting/questionnaireAnswerPack').buildQuestionnaireAnswerPack(assessment);
            const remaining = items.filter(item => item.followUp).length;
            expect(pack.textContent).toContain(remaining + ' of ' + items.length + ' answers to check.');
            const filter = pack.querySelectorAll('button').find(button => button.textContent === 'Show only answers to check');
            const list = pack.querySelector('ol');
            filter.click();
            expect(list.classList.contains('ncsc-to-check')).toBe(true);
            expect(list.querySelectorAll('.ncsc-checked-row')).toHaveLength(items.length - remaining);
            const csv = decodeURIComponent(pack.querySelectorAll('a').find(a => a.getAttribute('download')).getAttribute('href'));
            for (const id of ['restore', 'restore-timing']) {
                const item = items.find(value => value.id === id);
                const row = list.querySelectorAll('li').find(value => value.getAttribute('data-answer-id') === id);
                row.querySelector('a').click();
                expect(ui.document.activeElement.textContent).toBe(item.sourceQuestion);
                expect(ui.document.activeElement.closest('details').open).toBe(true);
                pack.closest('details').open = false;
                ui.root.querySelectorAll('button').find(button => button.textContent === 'Back to this insurer answer').click();
                expect(pack.closest('details').open).toBe(true);
                expect(ui.document.activeElement).toBe(row.querySelector('h4'));
                expect(pack.querySelector('textarea').value).toContain(item.question + '\n' + item.answer + '\nNext step: ' + item.followUp);
                expect(csv).toContain([item.question, item.answer, item.followUp].join('","'));
            }
            expect(filter.textContent).toBe('Show all answers');
            filter.click();
            expect(list.classList.contains('ncsc-to-check')).toBe(false);
        } finally { ui.controller.destroy(); }
    });

    test.each([['yes', 'Yes'], ['partly', 'Partly'], ['ad_hoc', 'Partly'], ['no', 'No'],
        ['unknown', 'Not confirmed'], ['not_applicable', 'Marked not applicable']])('insurer answers use the v2 source question and its own option: %s', (saved, expected) => {
        const md = V2(), assessment = { status: 'submitted', profileRef: md.profileRef,
            scopePopulation: { description: 'Fictional office' }, responses: md.questions.map(q => ({ itemId: q.id, optionId: saved })) };
        const report = questionnaire.questionnaireAnswers(assessment, md), byId = Object.fromEntries(report.items.map(row => [row.id, row]));
        for (const id of ['mfa', 'backup-storage', 'restore-tests', 'patch-speed', 'training', 'incident-plan', 'admin-rights', 'payment-checks', 'assets', 'supplier-access', 'email-protection']) {
            expect(byId[id].answer).toBe(expected);
            expect(byId[id].question).toMatch(/\?$/);
            if (saved === 'ad_hoc') expect(byId[id].basis).toContain('Sometimes, but not written down or checked');
        }
        // #702: patch speed answers from "kept up to date" and says the deadline still needs confirming;
        // v2 has no EDR question, so EDR says so rather than reading as a blank.
        if (!['unknown', 'not_applicable'].includes(saved)) expect(byId['patch-speed'].basis).toContain('Check this meets the deadline on this form.');
        expect(byId['patch-speed'].basis).not.toContain('did not ask');
        expect(byId['patch-speed'].question).toContain('deadline');
        expect(byId.endpoint.answer).toBe('Not covered by this check');
        expect(byId.endpoint.basis).toBe('This check does not ask about this. Confirm it before answering.');
        if (saved === 'unknown') expect(byId.assets.basis).toBe("Your saved answer: I don't know. Confirm this before answering.");
        // The copied text is the answers only; coaching stays on screen.
        expect(report.text).not.toContain('Do this first'); expect(report.text).not.toContain('To answer Yes'); expect(report.text).not.toContain('Check the exact coverage');
        expect(byId['restore-tests'].question).toContain('three months');
        expect(byId['backup-storage'].question).toContain('out of reach of ransomware');
    });

    test('MFA method does not imply coverage, and backup storage does not imply a restore test', () => {
        const md = V2(), a = { status: 'submitted', profileRef: md.profileRef, scopePopulation: { description: 'Test' },
            responses: [{ itemId: 'NF-NCSC-MCSS-MF-01-Q2', optionId: 'mfa_key' },
                { itemId: 'NF-NCSC-MCSS-DR-01-Q1', optionId: 'yes' }] };
        const rows = () => Object.fromEntries(questionnaire.questionnaireAnswers(a, md).items.map(item => [item.id, item.answer]));
        expect(rows()).toMatchObject({ mfa: 'Not answered', 'backup-storage': 'Yes', 'restore-tests': 'Not answered' });
        a.responses.push(...a.responses);
        expect(rows()['backup-storage']).toBe('Not answered');
        a.responses = [{ itemId: 'NF-NCSC-MCSS-MF-01-Q1', optionId: 'mfa_key' }];
        expect(rows().mfa).toBe('Not answered');
        a.responses[0].optionId = 'yes';
        a.profileRef = { ...md.profileRef, sourceCatalogueSha256: 'a'.repeat(64) };
        const { endpoint, ...others } = rows();
        expect(endpoint).toBe('Not covered by this check');
        expect(Object.values(others).every(answer => answer === 'Not answered')).toBe(true);
    });

    test('provider and board summaries group v2 answers by credit, with each answer\'s own label', async () => {
        const answers = EXAMPLE.slice(); answers[0] = 'yes'; answers[5] = 'mfa_key'; answers[13] = 'not_applicable';
        const { assessment } = await submittedV2(answers);
        const provider = questionnaire.providerSummary(assessment, V2());
        const title = id => V2().controls.find(control => control.id === id).title;
        expect(provider.items.map(item => item.title)).toContain(title('NF-NCSC-MCSS-MF-01') + ' — Partly in place');
        expect(provider.items.some(item => item.title.endsWith(' — Sometimes, but not written down or checked'))).toBe(true);
        expect(provider.items.some(item => item.title.endsWith(' — I don\'t know'))).toBe(true);
        expect(provider.items.find(item => item.title.startsWith('Limit supplier access')).action)
            .toBe('List who has access, turn on the extra login step, and add a breach-notice clause.');
        const board = questionnaire.boardSummary(assessment, V2()).text;
        const section = heading => board.split('\n\n').find(part => part.startsWith(heading + ':')) || '';
        expect(section('In place')).toContain(title('NF-NCSC-MCSS-RM-01'));
        // #887: Sometimes (ad_hoc) has its own group, so it is not read as Partly in place.
        expect(section('Done sometimes, not written down or checked')).toContain(title('NF-NCSC-MCSS-SA-01'));
        expect(section('Partly in place')).not.toContain(title('NF-NCSC-MCSS-SA-01'));
        expect(section('Partly in place')).toContain(title('NF-NCSC-MCSS-MF-01'));
        expect(section('Not in place yet')).toContain('Limit supplier access');
        expect(section('Not yet confirmed')).toContain('Protect your business email');
        expect(section('Marked not applicable')).toContain('Protect and separate your network');
    });

    test('a later board summary says it supersedes the earlier one and lists the changed answers (#733)', async () => {
        const answers = EXAMPLE.slice(); answers[0] = 'yes';
        const { assessment } = await submittedV2(answers);
        const earlier = JSON.parse(JSON.stringify(assessment));
        earlier.assessmentId = 'assessment-earlier'; earlier.submission.submittedAt = '2026-11-29T04:17:00.000Z';
        const metadata = V2();
        earlier.responses = earlier.responses.map(row => row.itemId === metadata.questions[0].id ? { ...row, optionId: 'no' } : row);
        const title = metadata.controls.find(control => control.id === metadata.questions[0].controlId).title;
        const label = id => metadata.responseOptions.find(option => option.id === id).label;
        const only = questionnaire.boardSummary(assessment, metadata).text;
        expect(only).not.toMatch(/supersedes|Changes since/);
        const board = questionnaire.boardSummary(assessment, metadata, [], earlier).text;
        const lines = board.split('\n');
        expect(lines[lines.findIndex(line => line.startsWith('Assessed: ')) + 1]).toMatch(/^This summary updates and supersedes the summary assessed .+\.$/);
        const changes = board.split('\n\n').find(part => part.startsWith('Changes since the previous assessment:'));
        expect(changes.split('\n').slice(1)).toEqual([`- ${title}${metadata.questions.filter(q => q.controlId === metadata.questions[0].controlId).length > 1 ? ' (question 1)' : ''}: ${label('no')} → ${label('yes')}`]);
        // Same answers: the summary still supersedes, and says nothing changed.
        const same = questionnaire.boardSummary(assessment, metadata, [], { ...earlier, responses: assessment.responses }).text;
        expect(same).toContain('Changes since the previous assessment:\n- No answers changed.');
        // Not an earlier submission on the same questions: no claim at all.
        for (const other of [{ ...earlier, submission: { ...earlier.submission, submittedAt: '2027-01-01T00:00:00.000Z' } },
            { ...earlier, assessmentId: assessment.assessmentId }, { ...earlier, profileRef: { ...earlier.profileRef, profileVersion: 'other' } }, null]) {
            expect(questionnaire.boardSummary(assessment, metadata, [], other).text).toBe(only);
        }
    });

    test('Results reads the previous submission once and its board summary supersedes it (#733)', async () => {
        const h = await backend(), earlierAnswers = EXAMPLE.slice(), laterAnswers = EXAMPLE.slice(); laterAnswers[0] = 'yes';
        await h.execute(createCommand('assessment-a', 'create-a')); await h.execute(saveCommand('assessment-a', 0, 'save-a', v2Answers(earlierAnswers)));
        await h.execute(submitCommand('assessment-a', 1, 'submit-a'));
        h.clock.advance(3600000);
        await h.execute(createCommand('assessment-b', 'create-b')); await h.execute(saveCommand('assessment-b', 0, 'save-b', v2Answers(laterAnswers)));
        await h.execute(submitCommand('assessment-b', 1, 'submit-b'));
        const ui = mountUi(h);
        try {
            await until(() => listButton(ui)); listButton(ui).click();
            const walk = node => [node, ...node.children.flatMap(walk)];
            const board = () => walk(ui.root).find(node => node.id === 'ncsc-board-summary');
            await until(() => board() && board().value.includes('supersedes'));
            expect(board().value).toMatch(/\nChanges since the previous assessment:\n- [^\n]+: No → Yes, in place and checked\n/);
            const reads = h.fetch.mock.calls.map(([url]) => decodeURIComponent(new URL(url, 'https://synthetic.invalid').pathname)).filter(path => path.endsWith('/assessment-a'));
            expect(reads).toHaveLength(1);
        } finally { ui.controller.destroy(); }
    });

    test('Results opened directly reads the history once and still supersedes; a refused read denies (#733)', async () => {
        for (const refuse of [false, true]) {
            const h = await backend(), laterAnswers = EXAMPLE.slice(); laterAnswers[0] = 'yes';
            await h.execute(createCommand('assessment-a', 'create-a')); await h.execute(saveCommand('assessment-a', 0, 'save-a', v2Answers(EXAMPLE)));
            await h.execute(submitCommand('assessment-a', 1, 'submit-a'));
            h.clock.advance(3600000);
            await h.execute(createCommand('assessment-b', 'create-b')); await h.execute(saveCommand('assessment-b', 0, 'save-b', v2Answers(laterAnswers)));
            await h.execute(submitCommand('assessment-b', 1, 'submit-b'));
            const client = refuse ? { ...h.client, read: async (id, settings) => {
                if (id === 'assessment-a') { const error = new Error('denied'); error.statusCode = 403; error.code = 'ncsc_access_denied'; throw error; }
                return h.client.read(id, settings);
            } } : h.client;
            const ui = mountUi(h, { client, initialAssessmentId: 'assessment-b' });
            try {
                const walk = node => [node, ...node.children.flatMap(walk)];
                const board = () => walk(ui.root).find(node => node.id === 'ncsc-board-summary');
                if (!refuse) {
                    await until(() => board() && board().value.includes('supersedes'));
                    expect(board().value).toContain('Changes since the previous assessment:');
                } else {
                    await until(() => ui.root.textContent.includes('This assessment is not available.'));
                    expect(board()).toBeUndefined();
                }
            } finally { ui.controller.destroy(); }
        }
    });

    test.each([[14, ACCEPTED_NCSC_CONTEXT], [16, NCSC_V2_CONTEXT]])(
        'signed-in progress counts the actual retained questions when either profile is available: %i', async (total, profile) => {
            const h = await backend(profile); await h.execute(createCommand());
            const ui = mountUi(h);
            try {
                await until(() => listButton(ui)); listButton(ui).click();
                await until(() => ui.root.textContent.includes('0 of ' + total + ' answered'));
            } finally { ui.controller.destroy(); }
        });

    test('v1 results are unchanged when v2 metadata is also supplied', async () => {
        const h = await backend(ACCEPTED_NCSC_CONTEXT);
        const ids = ACCEPTED_NCSC_CONTEXT.questionIds;
        await h.execute(createCommand()); await h.execute(saveCommand('assessment-a', 0, 'save-a', ids.map(itemId => ({ itemId, optionId: 'partial', rationale: null }))));
        await h.execute(submitCommand());
        const html = async profileMetadata => {
            const dom = createDom(); dom.root = dom.document.createElement('div');
            const client = clientModule.createClient({ metadata: V1(), ...(profileMetadata ? { profileMetadata } : {}), fetch: h.fetch });
            const controller = questionnaire.mount(dom.root, { metadata: V1(), ...(profileMetadata ? { profileMetadata } : {}), client,
                organisationId: h.organisationId, presentationMode: 'editable', window: dom.window, autosaveIdleMs: 0 });
            await until(() => listButton(dom)); listButton(dom).click();
            await until(() => dom.root.querySelector('.ncsc-result-metric'));
            const text = dom.root.textContent; controller.destroy(); return text;
        };
        const without = await html(null), withV2 = await html([V2()]);
        expect(withV2).toBe(without);
        expect(without).toContain('No Fries weights every question equally');
    });

    test('a supplied profile that is not exactly the pinned v2 profile is refused (fail closed)', async () => {
        const h = await backend(ACCEPTED_NCSC_CONTEXT, { profileMetadata: null });
        const mount = profileMetadata => () => {
            const dom = createDom(); dom.root = dom.document.createElement('div');
            questionnaire.mount(dom.root, { metadata: V1(), ...(profileMetadata === undefined ? {} : { profileMetadata }), client: h.client,
                organisationId: h.organisationId, presentationMode: 'editable', window: dom.window, autosaveIdleMs: 0 }).destroy();
        };
        const ref = V2().profileRef;
        const near = Object.keys(ref).map(key => ({ ...V2(), profileRef: { ...ref, [key]: key.endsWith('Sha256') ? 'e'.repeat(64) : ref[key] + 'x' } }));
        near.push({ ...V2(), profileRef: { ...ref, extra: 'x' } });
        near.push({ ...V2(), profileRef: Object.fromEntries(Object.entries(ref).slice(1)) });
        for (const profile of near) {
            expect(mount([profile])).toThrow('ncsc_composition_required');
            expect(mount([V2(), profile])).toThrow('ncsc_composition_required');
        }
        expect(mount([V1()])).toThrow('ncsc_composition_required');
        expect(mount(undefined)).not.toThrow();
        expect(mount([V2()])).not.toThrow();
    });

    test('without v2 metadata (flag off) the client refuses a v2 assessment exactly as before', async () => {
        const { h } = await submittedV2();
        const client = clientModule.createClient({ metadata: V1(), fetch: h.fetch });
        await expect(client.read('assessment-a')).rejects.toMatchObject({ code: 'ncsc_unavailable' });
        await expect(client.list()).rejects.toMatchObject({ code: 'ncsc_unavailable' });
        await expect((await backend(NCSC_V2_CONTEXT, { profileMetadata: [V2()] })).client.list()).resolves.toMatchObject({ assessments: [] });
    });

    test('a v2 draft opens with v2 questions and answers, and saves through the client against its own profile', async () => {
        const h = await backend();
        await h.execute(createCommand());
        const ui = mountUi(h); await until(() => listButton(ui)); listButton(ui).click();
        await until(() => ui.root.querySelector('fieldset'));
        expect(ui.root.querySelector('legend').textContent).toBe(NCSC_V2_CONTEXT.profile.questions[0].prompt);
        expect(ui.root.textContent).toContain('Sometimes, but not written down or checked');
        expect(ui.root.textContent).toContain('It happens sometimes, but it is not written down, owned or checked.');
        expect(ui.root.textContent).toContain('Not sure? You can check later.');
        // v1 worked examples are keyed by question id and never shown on a v2 question with the same id.
        expect(ui.root.textContent).not.toContain('This matches Partial');
        ui.controller.destroy();
        const saved = await h.client.save(saveCommand('assessment-a', 0, 'save-new', [{ itemId: 'NF-NCSC-CC-SU-01-Q1', optionId: 'ad_hoc', rationale: null }]));
        expect(saved.assessment.responses).toEqual([{ itemId: 'NF-NCSC-CC-SU-01-Q1', optionId: 'ad_hoc', rationale: null }]);
        // An assessment this client has not seen has no known profile: the
        // synchronous check is shape only, never another profile's questions.
        expect(h.client.normaliseCommand(saveCommand('assessment-z', 0, 'save-z', [{ itemId: 'NF-NCSC-CC-SU-01-Q1', optionId: 'ad_hoc', rationale: null }]))
            .payload.responses).toHaveLength(1);
        expect(() => h.client.normaliseCommand(saveCommand('assessment-z', 0, 'save-z', [{ itemId: 'not an id', optionId: 'ad_hoc', rationale: null }])))
            .toThrow(expect.objectContaining({ code: 'ncsc_input_invalid' }));
    });

    test('scoring v2 (#399): a save to an assessment the client has not seen reads its profile first', async () => {
        const h = await backend();
        await h.execute(createCommand());
        const calls = [];
        const fetch = (path, options) => { calls.push((options && options.method) + ' ' + path); return h.fetch(path, options); };
        // A fresh client: the v2 assessment is checked against v2, so a v1-only question is refused before any write.
        const fresh = clientModule.createClient({ metadata: V1(), profileMetadata: [V2()], fetch });
        await expect(fresh.save(saveCommand('assessment-a', 0, 'save-v1', [{ itemId: 'NF-NCSC-CC-AC-01-Q1', optionId: 'partial', rationale: null }])))
            .rejects.toMatchObject({ code: 'ncsc_input_invalid' });
        expect(calls).toEqual(['GET ' + PREFIX + '/assessment-a']);
        const other = clientModule.createClient({ metadata: V1(), profileMetadata: [V2()], fetch });
        const saved = await other.save(saveCommand('assessment-a', 0, 'save-v2', [{ itemId: 'NF-NCSC-CC-SU-01-Q1', optionId: 'ad_hoc', rationale: null }]));
        expect(saved.assessment.responses).toEqual([{ itemId: 'NF-NCSC-CC-SU-01-Q1', optionId: 'ad_hoc', rationale: null }]);
        expect(calls.slice(1)).toEqual(['GET ' + PREFIX + '/assessment-a', 'POST ' + PREFIX + '/assessment-a/save']);
        // A second save needs no read: the profile is now known.
        await other.save(saveCommand('assessment-a', 1, 'save-v2b', [{ itemId: 'NF-NCSC-CC-EM-01-Q1', optionId: 'partly', rationale: null }]));
        expect(calls.slice(3)).toEqual(['POST ' + PREFIX + '/assessment-a/save']);
        // With one profile (flag off) nothing is read first.
        const single = clientModule.createClient({ metadata: V1(), fetch });
        await expect(single.save(saveCommand('assessment-a', 2, 'save-x', [{ itemId: 'NF-NCSC-CC-SU-01-Q1', optionId: 'ad_hoc', rationale: null }])))
            .rejects.toMatchObject({ code: 'ncsc_input_invalid' });
        expect(calls).toHaveLength(4);
    });
});

test('board commitments distinguish two questions on one control and a ranked unknown', async () => {
    const metadata = V2();
    const backup = metadata.questions.filter(question => question.id.includes('-DR-'));
    const unknown = metadata.questions.find(question => question.id.endsWith('MF-01-Q1'));
    const expected = [unknown, ...backup];
    const answers = metadata.questions.map(question => question === unknown ? 'unknown' : backup.includes(question) ? 'no' : question.responseOptionIds[0]);
    const { h, assessment } = await submittedV2(answers);
    const dom = createDom();
    const readBoardPlan = jest.fn(async () => expected.map((q, i) => ({ itemId: q.id, controlId: q.controlId,
        kind: q === unknown ? 'assessment' : 'implementation', owner: 'Synthetic owner ' + i, dueDate: '2026-11-24', editTarget: null })));
    const picture = require('../api/shared/protectedAssets/organisationPicture');
    const controller = picture.mount(dom.root, { client: h.client, metadata, organisationId: h.organisationId, readBoardPlan, openAction: jest.fn() });
    await until(() => dom.root.querySelector('.picture-summary'));
    const board = dom.root.querySelector('.picture-summary'); board.open = true;
    for (const callback of board.events.toggle) callback();
    await until(() => board.querySelector('.picture-board-actions').querySelectorAll('li').length === 3);
    const items = board.querySelector('.picture-board-print').querySelectorAll('li').filter(item => item.querySelector('dl'));
    expect(items).toHaveLength(3);
    // Each question on a shared control keeps its own action and owner.
    ['Multi-factor Authentication: coverage', 'Data Recovery: backups', 'Data Recovery: restore tests'].forEach((title, i) => {
        const item = items.find(row => row.querySelector('strong').textContent === title);
        expect(item.querySelector('dd').textContent).toBe('Synthetic owner ' + i);
    });
    expect(readBoardPlan.mock.calls[0][0].outputSha256).toBe(assessment.submission.evaluation.outputSha256);
    controller.destroy();
});

test('two questions on one control never share a title in the board summary or the top gaps (#696)', async () => {
    const metadata = V2(), ids = metadata.questions.map(question => question.id);
    const at = suffix => ids.findIndex(id => id.endsWith(suffix));
    const answers = metadata.questions.map(question => question.responseOptionIds[0]);
    // Backups partly in place, restore tests not; MFA required everywhere but by text code.
    answers[at('DR-01-Q1')] = 'partly'; answers[at('DR-01-Q2')] = 'no'; answers[at('MF-01-Q2')] = 'mfa_text_code';
    const { h, assessment } = await submittedV2(answers);
    const result = questionnaire.resultModel(assessment, metadata, h.organisationId);
    const gaps = questionnaire.topGaps(result, metadata, 5), titles = gaps.map(gap => gap.title);
    expect(new Set(titles).size).toBe(titles.length);
    expect(titles).toEqual(expect.arrayContaining(['Data Recovery: backups', 'Data Recovery: restore tests', 'Multi-factor Authentication: method']));
    const board = questionnaire.boardSummary(assessment, metadata, gaps).text;
    const grouped = board.slice(board.indexOf('\nIn place:')).split('\n').filter(line => line.startsWith('- '));
    expect(new Set(grouped).size).toBe(grouped.length);
    expect(board).toMatch(/In place:[\s\S]*- Multi-factor Authentication: coverage\n/);
    expect(board).toMatch(/Partly in place:[\s\S]*- Data Recovery: backups\n/);
    expect(board).toMatch(/Not in place yet:[\s\S]*- Data Recovery: restore tests/);
    expect(board).not.toMatch(/- (?:Data Recovery|Multi-factor Authentication)\n/);
    // A control with one question keeps its plain title.
    expect(board).toMatch(/- Patching\n/);
});

test('Improvement Plan names match Overview for all four split questions (#791)', async () => {
    const { actionTitle } = require('../api/shared/protectedAssets/improvementActionPlanView');
    const metadata = V2();
    const expected = {
        'NF-NCSC-MCSS-MF-01-Q1': 'Multi-factor Authentication: coverage',
        'NF-NCSC-MCSS-MF-01-Q2': 'Multi-factor Authentication: method',
        'NF-NCSC-MCSS-DR-01-Q1': 'Data Recovery: backups',
        'NF-NCSC-MCSS-DR-01-Q2': 'Data Recovery: restore tests'
    };
    const answers = metadata.questions.map(q => Object.hasOwn(expected, q.id) ? 'unknown' : q.responseOptionIds[0]);
    const { h, assessment } = await submittedV2(answers);
    const result = questionnaire.resultModel(assessment, metadata, h.organisationId);
    const gaps = questionnaire.topGaps(result, metadata);
    const titles = questionnaire.splitQuestionTitles(metadata);
    for (const [itemId, name] of Object.entries(expected)) {
        const gap = gaps.find(g => g.itemId === itemId);
        expect(gap?.title).toBe(name);
        const controlId = metadata.questions.find(q => q.id === itemId).controlId;
        expect(actionTitle({ itemId, controlId, rationale: { kind: 'assessment' } }, titles))
            .toBe(gap.title + ' · Answer to check');
    }
});

// #714: results explain a gap by the harm it prevents, never by how to answer the question.
test('every v2 "Why it matters" line names a harm in 25 words or fewer and holds no answering instruction', () => {
    const { createNcscQuestionnaireMetadataV2, createNcscQuestionnaireMetadata } = require('../api/shared/ncscQuestionnaireMetadata');
    const client = require('../api/shared/protectedAssets/ncscQuestionnaire');
    const metadata = createNcscQuestionnaireMetadataV2();
    expect(metadata.questions).toHaveLength(16);
    const lines = metadata.questions.map(question => client.gapWhy(metadata, question));
    expect(new Set(lines).size).toBe(16);
    for (const line of lines) {
        expect(line).not.toMatch(/answer (Partly|Sometimes|Yes|No)|Choose the weakest|choose Not applicable/i);
        expect(line.split(/\s+/).length).toBeLessThanOrEqual(25);
        expect(line).toMatch(/\.$/);
    }
    // The earlier profile keeps its own text.
    const accepted = createNcscQuestionnaireMetadata();
    expect(client.gapWhy(accepted, accepted.questions[0])).toBe(accepted.questions[0].guidance.summary);
});

test('v2 payment guidance asks the owner to pause, call a number on record and wait for confirmation', () => {
    const metadata = V2();
    const question = metadata.questions.find(row => row.id === 'NF-NCSC-CC-SV-01-Q1');
    expect(question.guidance.summary).toMatch(/pause the payment.*number already in your records.*do not pay/);
    expect(question.guidance.startingActions[0]).toBe(question.guidance.summary);
    expect(questionnaire.gapWhy(metadata, question)).toMatch(/Pause, call a number on record, and do not pay unless confirmed/);
});

test.each([['mfa_text_code', true], ['mfa_mixed', true], ['mfa_push', true], ['mfa_key', false]])(
    '#701: the coverage gap reports the saved method without changing the coverage answer (%s)', async (method, needsAdvice) => {
        const metadata = V2(), answers = metadata.questions.map(q => q.responseOptionIds[0]);
        answers[4] = 'partly'; answers[5] = method;
        const { h, assessment } = await submittedV2(answers);
        const gaps = questionnaire.topGaps(questionnaire.resultModel(assessment, metadata, h.organisationId), metadata, 5);
        const gap = gaps.find(g => g.itemId.endsWith('MF-01-Q1'));
        expect(/Move those accounts off|Replace tap-only/.test(gap.firstCheck)).toBe(needsAdvice);
        const label = metadata.responseOptions.find(o => o.id === method).label;
        expect(questionnaire.boardSummary(assessment, metadata, gaps).text).toContain('weakest method: ' + label);
        const insurer = questionnaire.questionnaireAnswers(assessment, metadata).items.find(i => i.id === 'mfa');
        expect(insurer.answer).toBe('Partly');
        expect(insurer.basis).toContain('Weakest method: ' + label);
    });

describe('question talking points and a simpler footer', () => {
    const card = ui => ui.root.querySelector('.ncsc-talking-points');
    const byId = (ui, id) => ui.root.querySelectorAll('button').concat(ui.root.querySelectorAll('p')).find(item => item.id === id);
    const visible = (ui, name) => ui.root.querySelectorAll('button').filter(item => item.textContent === name && !item.hidden);
    function questionForLegend(ui) {
        const legend = ui.root.querySelector('legend').textContent;
        return NCSC_V2_CONTEXT.profile.questions.find(item => item.prompt.replace(
            'including your IT provider and NCSC if needed', 'including technical help and NCSC if needed') === legend);
    }
    async function open(answers) {
        const h = await backend();
        await h.execute(createCommand());
        if (answers) await h.execute(saveCommand('assessment-a', 0, 'save-a', v2Answers(answers)));
        const ui = mountUi(h); await until(() => listButton(ui)); listButton(ui).click();
        await until(() => ui.root.querySelector('fieldset'));
        return ui;
    }

    test('every v2 question shows its own talking points with an example in one of its answers; NZISM starts closed', async () => {
        const ui = await open();
        const seen = [];
        const nzismText = {};
        const whyText = {};
        for (let index = 0; index < 16; index++) {
            const question = questionForLegend(ui);
            const section = card(ui);
            expect(section.id).toBe('ncsc-talking-points-' + question.id);
            expect(section.textContent).toContain('Question ' + (index + 1) + ' of 16');
            expect(section.querySelector('h3').textContent).toBe('Why this matters');
            const label = section.querySelector('figcaption').querySelector('strong').textContent;
            const options = question.responseOptionIds.map(id => NCSC_V2_CONTEXT.profile.responseOptions.find(option => option.id === id).label);
            expect(options).toContain(label);
            const nzism = section.querySelector('.ncsc-talking-nzism');
            if (['NF-NCSC-CC-SU-01-Q1', 'NF-NCSC-CC-EM-01-Q1'].includes(question.id)) expect(nzism).toBeNull();
            else { expect(Boolean(nzism.open)).toBe(false); expect(nzism.textContent).toMatch(/\(CIDs [\d, ]+\)/); nzismText[question.id] = nzism.textContent; }
            whyText[question.id] = section.textContent;
            seen.push(question.id);
            if (index < 15) visible(ui, 'Next question')[0].click();
        }
        expect(new Set(seen).size).toBe(16);
        // #915: the MFA method card cites the phishing-resistant MFA controls, not the same tuple as Question 5,
        // and does not group number matching with phishing-resistant methods.
        expect(nzismText['NF-NCSC-MCSS-MF-01-Q2']).toContain('CIDs 7566, 7567');
        expect(nzismText['NF-NCSC-MCSS-MF-01-Q2']).not.toBe(nzismText['NF-NCSC-MCSS-MF-01-Q1']);
        expect(whyText['NF-NCSC-MCSS-MF-01-Q2']).toContain('Only passkeys and security keys resist real-time phishing.');
        // #1522: say outright that number matching is not phishing-resistant.
        expect(whyText['NF-NCSC-MCSS-MF-01-Q2']).toContain('Number matching is better than a plain tap, but it is not phishing-resistant.');
        expect(whyText['NF-NCSC-MCSS-MF-01-Q2']).not.toContain('Number matching, passkeys and security keys');
        // #914: the patching card cites the NZISM 2-day critical-patch control and says NZISM sets its own deadline.
        expect(nzismText['NF-NCSC-MCSS-PA-01-Q1']).toContain('12.4.4.C.01');
        expect(nzismText['NF-NCSC-MCSS-PA-01-Q1']).toContain('CIDs 3448');
        expect(nzismText['NF-NCSC-MCSS-PA-01-Q1']).toContain('within 2 days, for all systems');
        expect(ui.root.textContent).not.toContain('Download workshop slides');
        expect(ui.root.querySelector('.ncsc-provenance').textContent).toContain('NZISM starting points are No Fries interpretations of NZISM v3.9');
        ui.controller.destroy();
    });

    test('#885 #886: incident-plan and backup questions get extra answering help, without changing the profile', async () => {
        const ui = await open();
        const helpFor = {};
        for (let index = 0; index < 16; index++) {
            const question = questionForLegend(ui);
            const extra = ui.root.querySelectorAll('p').find(item => item.id === 'ncsc-answer-help-' + question.id);
            if (extra) helpFor[question.id] = { text: extra.textContent, links: ui.root.querySelectorAll('a').map(link => link.href) };
            if (index < 15) visible(ui, 'Next question')[0].click();
        }
        expect(Object.keys(helpFor).sort()).toEqual(['NF-NCSC-MCSS-DR-01-Q1', 'NF-NCSC-MCSS-RP-01-Q1']);
        const plan = helpFor['NF-NCSC-MCSS-RP-01-Q1'];
        expect(plan.text).toContain('who to call (No Fries, your insurer, a lawyer and NCSC)');
        expect(plan.text).toContain('printed copy');
        expect(plan.text).toContain('Privacy Commissioner');
        expect(plan.text).toContain('ideally within 72 hours');
        expect(plan.text).not.toMatch(/must[^.]*72 hours|72 hours is (a|the) legal/i);
        expect(plan.links).toEqual(expect.arrayContaining(['https://www.ncsc.govt.nz/report/', 'https://www.privacy.org.nz/responsibilities/privacy-breaches/notify-us/']));
        expect(helpFor['NF-NCSC-MCSS-DR-01-Q1'].links).not.toContain('https://www.ncsc.govt.nz/report/');
        const backup = helpFor['NF-NCSC-MCSS-DR-01-Q1'].text;
        ['synced folder', 'Microsoft 365 or Google', 'website', 'encrypted', 'alert if they fail'].forEach(text => expect(backup).toContain(text));
        // The published v2 profile keeps its own hints, so stored assessments keep their profile digest.
        expect(NCSC_V2_CONTEXT.profile.questions.find(item => item.id === 'NF-NCSC-MCSS-RP-01-Q1').guidance.summary).not.toContain('printed');
        ui.controller.destroy();
    });

    test('part-way through: one Review and submit below the question, and only jumps that go somewhere', async () => {
        const ui = await open(EXAMPLE);
        // Clear one answer so the draft is incomplete.
        byId(ui, 'ncsc-clear-answer').click();
        expect(visible(ui, 'Review and submit')).toHaveLength(1);
        expect(visible(ui, 'Review and submit')[0].id).toBe('ncsc-actions-review');
        // Whatever jumps are shown can be used; none is left on screen disabled.
        for (const name of ['Next unanswered question', 'Next question still to confirm']) visible(ui, name).forEach(item => expect(item.disabled).toBe(false));
        expect(visible(ui, 'Next unanswered question')).toHaveLength(1);
        ui.controller.destroy();
    });

    test('all answered: the bar offers the only Review and submit, and empty jumps are hidden, not greyed out', async () => {
        const ui = await open(EXAMPLE.map(value => value === 'unknown' ? 'no' : value));
        expect(visible(ui, 'Review and submit')).toHaveLength(1);
        expect(visible(ui, 'Review and submit')[0].id).toBe('ncsc-navigation-review');
        expect(byId(ui, 'ncsc-actions-review').hidden).toBe(true);
        for (const name of ['Next unanswered question', 'Next question still to confirm']) expect(visible(ui, name)).toHaveLength(0);
        expect(byId(ui, 'ncsc-navigation-more-toggle').hidden).toBe(true);
        expect(byId(ui, 'ncsc-navigation-ready').textContent).toBe('All 16 answered. Review and submit when ready.');
        ui.controller.destroy();
    });

    test('accepted-profile questions show no v2 talking points or workshop downloads', async () => {
        const h = await backend(ACCEPTED_NCSC_CONTEXT);
        await h.execute(createCommand());
        const ui = mountUi(h); await until(() => listButton(ui)); listButton(ui).click();
        await until(() => ui.root.querySelector('fieldset'));
        expect(ui.root.querySelector('.ncsc-talking-points')).toBeNull();
        expect(ui.root.textContent).not.toContain('Download workshop slides');
        expect(ui.root.querySelector('.ncsc-provenance').textContent).not.toContain('NZISM');
        ui.controller.destroy();
    });
});

test('#1522: the MFA answer tiles, shown at every width, say which methods are phishing-resistant', () => {
    const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'api/shared/protectedAssets/ncscQuestionnaire.js'), 'utf8');
    const tiles = source.slice(source.indexOf('const TILE_HINT = {'), source.indexOf('const QUESTION_INPUT_GUIDANCE'));
    expect(tiles).toContain("mfa_number_matching: 'Match a number in an app. Not phishing-resistant.'");
    expect(tiles).toContain("mfa_key: 'Passkey or physical key. Phishing-resistant.'");
    const meanings = source.slice(source.indexOf('const ANSWER_GUIDANCE = {'), source.indexOf('const TALKING_POINTS'));
    expect(meanings).toMatch(/mfa_number_matching: '[^']*not phishing-resistant\.'/);
});

describe('#1551: plain words on every question, and moving on once an answer is picked', () => {
    const find = (ui, tag, id) => ui.root.querySelectorAll(tag).find(item => item.id === id);
    const shown = (ui, name) => ui.root.querySelectorAll('button').find(item => item.textContent === name && !item.hidden);
    const legend = ui => ui.root.querySelector('legend');
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function open(settings = {}) {
        const h = await backend(); await h.execute(createCommand());
        const ui = mountUi(h, settings); await until(() => listButton(ui)); listButton(ui).click();
        await until(() => ui.root.querySelector('fieldset'));
        return ui;
    }
    function pick(ui, question, optionId, key) {
        if (key) for (const handler of ui.root.querySelector('.ncsc-answer-tiles').events.keydown || []) handler({ key });
        const input = find(ui, 'input', 'ncsc-answer-' + question.id + '-' + optionId);
        input.checked = true; for (const handler of input.events.change || []) handler({ currentTarget: input, target: input });
    }

    test('every v2 question has a short "In plain words" line under it, in place of the framework summary', async () => {
        const md = V2();
        md.questions.forEach(question => expect(question.plainWords).toMatch(/^[^—–]{20,120}\.$/));
        expect(() => clientModule.createClient({ metadata: V1(), profileMetadata: [md], fetch: jest.fn() })).not.toThrow();
        const ui = await open();
        for (let index = 0; index < 16; index++) {
            const question = md.questions[index], hint = find(ui, 'p', 'ncsc-input-guidance-' + question.id);
            expect(hint.textContent).toBe('In plain words: ' + question.plainWords);
            expect(ui.root.querySelector('fieldset').getAttribute('aria-describedby')).toBe(hint.id);
            expect(ui.root.querySelectorAll('.ncsc-plain-meaning')).toHaveLength(1);
            if (index < 15) shown(ui, 'Next question').click();
        }
        ui.controller.destroy();
    });

    test('a picked answer moves to the next question and focuses its heading; Previous goes back and the answer can change', async () => {
        const md = V2(), [first, second] = md.questions, ui = await open({ autoAdvanceMs: 300 });
        pick(ui, first, 'partly');
        expect(legend(ui).textContent).toBe(first.prompt);
        await until(() => legend(ui).textContent === second.prompt);
        expect(ui.document.activeElement).toBe(legend(ui));
        shown(ui, 'Previous question').click();
        expect(find(ui, 'input', 'ncsc-answer-' + first.id + '-partly').checked).toBe(true);
        pick(ui, first, 'no');
        await until(() => legend(ui).textContent === second.prompt);
        shown(ui, 'Previous question').click();
        expect(find(ui, 'input', 'ncsc-answer-' + first.id + '-no').checked).toBe(true);
        ui.controller.destroy();
    });

    test('an arrow key, Not applicable or the last question does not move on; the last question offers Review', async () => {
        const md = V2(), ui = await open({ autoAdvanceMs: 20 });
        pick(ui, md.questions[0], 'yes', 'ArrowDown'); await wait(80);
        expect(legend(ui).textContent).toBe(md.questions[0].prompt);
        pick(ui, md.questions[0], 'not_applicable'); await wait(80);
        expect(legend(ui).textContent).toBe(md.questions[0].prompt);
        for (let index = 0; index < 15; index++) shown(ui, 'Next question').click();
        pick(ui, md.questions[15], 'yes'); await wait(80);
        expect(legend(ui).textContent).toBe(md.questions[15].prompt);
        expect(shown(ui, 'Review and submit')).toBeDefined();
        ui.controller.destroy();
    });
});

describe('submitted NZISM reference view', () => {
    test('uses only the submitted answer and evidence level, preserving the source result and unmapped topics', async () => {
        const answers = EXAMPLE.slice();
        answers[13] = 'not_applicable';
        const { h, assessment } = await submittedV2(answers);
        const ui = mountUi(h);
        try {
            await until(() => listButton(ui)); listButton(ui).click();
            await until(() => ui.root.querySelector('.ncsc-nzism-view'));
            const view = ui.root.querySelector('.ncsc-nzism-view');
            const card = ui.root.querySelector('.ncsc-scorecard').textContent;
            const reads = h.fetch.mock.calls.length;
            expect(Boolean(view.parentElement.open)).toBe(false);
            expect(view.textContent).toContain('No Fries NCSC check ' + assessment.profileRef.profileVersion);
            expect(view.textContent).toContain('NZISM v3.9, November 2025');
            expect(view.textContent).toContain('Topics without a mapping · Limit supplier access · Protect your business email');
            expect(view.textContent).not.toContain('Synthetic: no office network.');
            expect(view.querySelectorAll('li')).toHaveLength(14);
            const result = questionnaire.resultModel(assessment, V2(), h.organisationId);
            const questions = result.domains.flatMap(d => d.controls.flatMap(c => c.questions));
            for (const item of view.querySelectorAll('li')) {
                const ref = item.querySelector('a');
                expect(ref.href).toBe('https://nzism.gcsb.govt.nz/ism-document/pdf');
                expect(ref.rel).toBe('noopener noreferrer');
                expect(ref.textContent).toMatch(/^NZISM v3\.9 · .+\(CIDs [\d, ]+\)$/);
                item.querySelector('button').click();
                const target = ui.document.activeElement;
                const question = questions.find(q => 'ncsc-source-' + q.itemId === target.id);
                if (question.itemId === 'NF-NCSC-MCSS-RP-01-Q1') expect(target.textContent).toContain('including technical help and NCSC if needed');
                else expect(target.textContent).toBe(question.prompt);
                expect(target.closest('details').open).toBe(true);
                expect(item.textContent).toContain('Saved answer · ' + question.answer);
                expect(item.textContent).toContain('Evidence · ' + question.evidence);
            }
            const search = value => {
                const input = view.querySelector('input');
                input.value = value;
                input.events.input.forEach(fn => fn());
                return view.querySelector('ul').textContent;
            };
            expect(search(' 16.7.42.c.06 ')).toContain('Text or email code only');
            expect(search('16.7.42.C.02')).not.toContain('Text or email code only');
            expect(search('5815')).toContain('Saved answer · Not applicable');
            expect(search('2013')).toContain("Saved answer · I don't know");
            expect(search('2013')).toContain('Evidence · Not provided');
            expect(search('patching')).toContain('12.4.4.C.01');
            expect(search('unknown-topic')).toBe('');
            expect(view.textContent).toContain('No matching answers');
            search('');
            expect(view.querySelectorAll('li')).toHaveLength(14);
            expect(ui.root.querySelector('.ncsc-scorecard').textContent).toBe(card);
            expect(h.fetch.mock.calls).toHaveLength(reads);
        } finally { ui.controller.destroy(); }
    });
    test('an earlier submitted profile never acquires a new mapping', async () => {
        const h = await backend(ACCEPTED_NCSC_CONTEXT);
        await h.execute(createCommand()); await h.execute(saveCommand()); await h.execute(submitCommand());
        const ui = mountUi(h);
        try {
            await until(() => listButton(ui)); listButton(ui).click();
            await until(() => ui.root.querySelector('.ncsc-result-metric'));
            expect(ui.root.querySelector('.ncsc-nzism-view')).toBeNull();
        } finally { ui.controller.destroy(); }
    });
});
