'use strict';

// #872: wherever v2 asks someone to act on patching, it names the NCSC NZ targets.
const view = require('../api/shared/protectedAssets/ncscQuestionnaire');
const { createNcscQuestionnaireMetadata: v1, createNcscQuestionnaireMetadataV2: v2 } = require('../api/shared/ncscQuestionnaireMetadata');

const PATCHING = 'NF-NCSC-MCSS-PA-01-Q1';
const TARGETS = /within 2 days for anything reachable from the internet or already being attacked, and within 2 weeks for everything else/;
const result = (metadata, option) => ({ domains: [{ controls: [{ questions: metadata.questions.map(question => ({
    itemId: question.id, weight: 1, answer: question.id === PATCHING ? option : 'Yes',
    responseOptionId: question.id === PATCHING ? option : question.id === 'NF-NCSC-MCSS-MF-01-Q2' ? 'mfa_key' : 'yes' })) }] }] });
const assessment = (metadata, option) => ({ scopePopulation: { description: 'Synthetic scope.' },
    submission: { submittedAt: '2026-12-03T00:00:00.000Z' },
    responses: metadata.questions.map(question => ({ itemId: question.id,
        optionId: question.id === PATCHING ? option : question.id === 'NF-NCSC-MCSS-MF-01-Q2' ? 'mfa_key' : 'yes' })) });

test.each(['partly', 'no', 'unknown'])('v2 Patching %s: the Results card, follow-up and copy summary name the 2-day and 2-week targets', option => {
    const metadata = v2();
    const [gap] = view.topGaps(result(metadata, option), metadata);
    expect(gap.itemId).toBe(PATCHING);
    expect(gap.firstCheck).toMatch(TARGETS);
    const summary = view.providerSummary(assessment(metadata, option), metadata, [gap]);
    const step = summary.items.find(item => item.title.startsWith('Patching') || /patch|update/i.test(item.title));
    expect(step.action).toMatch(TARGETS);
    expect(summary.text).toMatch(TARGETS);
});

test('Not applicable patching and the accepted profile do not add the targets', () => {
    const metadata = v2();
    expect(view.providerSummary(assessment(metadata, 'not_applicable'), metadata, []).text).not.toMatch(TARGETS);
    const accepted = v1();
    const responses = assessment(accepted, 'no');
    expect(view.providerSummary(responses, accepted, []).text).not.toMatch(TARGETS);
});

test('#900: the Improvement Plan wording in the dashboard loader uses the same targets sentence as Results', () => {
    const fs = require('node:fs'), path = require('node:path');
    const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const sentence = source => source.match(/'(Install critical fixes within 2 days[^']+)'/)[1];
    expect(sentence(read('js/dashboard-loader.js'))).toBe(sentence(read('api/shared/protectedAssets/ncscQuestionnaire.js')));
});

test('#900: the Plan follow-up for v2 patching names the targets; other questions and the accepted profile do not', () => {
    const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
    const source = fs.readFileSync(path.join(__dirname, '..', 'js/dashboard-loader.js'), 'utf8');
    // Run the loader's own planFollowUps (and its targets constant) on real profile metadata.
    const start = source.indexOf('        const PLAN_PATCHING_TARGETS');
    const end = source.indexOf('        };', source.indexOf('const planFollowUps = function')) + '        };'.length;
    const planFollowUps = vm.runInNewContext(source.slice(start, end) + '\nplanFollowUps;', {});
    const current = v2(), accepted = v1();
    const plan = planFollowUps(current);
    expect(plan[PATCHING]).toMatch(TARGETS);
    expect(plan[PATCHING].startsWith(current.questions.find(item => item.id === PATCHING).guidance.startingActions[0])).toBe(true);
    Object.keys(plan).filter(id => id !== PATCHING).forEach(id => expect(plan[id]).not.toMatch(TARGETS));
    expect(Object.values(planFollowUps(accepted)).join(' ')).not.toMatch(TARGETS);
});
