'use strict';
const assert = require('node:assert/strict');
const { buildRetainedTrialReadDocument, contentSecurityPolicy } = require('../lib/retainedTrialReadDocument');
const { createRetainedTrialAssessmentReader } = require('../api/shared/customerSignup/retainedTrialAssessmentReader');
const { retainedTrialFixture } = require('./fixtures/retainedTrialReadFixture');

test('saved result document renders original accepted-profile results and escapes every customer text field', async () => {
    const f = await retainedTrialFixture(), result = JSON.parse(JSON.stringify(await createRetainedTrialAssessmentReader(f.options).read({}, f.input)));
    result.assessment.scopePopulation.description = '<img src=x onerror="alert(1)">& original scope';
    result.assessment.responses[0].rationale = { text: '</p><script>alert(2)</script>' };
    result.assessment.assessmentId = '<script>not-an-identifier</script>';
    const html = buildRetainedTrialReadDocument({ selection: f.input, result, status: 'result' });
    assert.match(html, /Reported attainment: <strong>100.0%<\/strong>/);
    assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp; original scope'));
    assert.ok(html.includes('&lt;/p&gt;&lt;script&gt;alert(2)&lt;/script&gt;'));
    assert.ok(html.includes('Assessment reference: <strong>&lt;script&gt;not-an-identifier&lt;/script&gt;</strong>'));
    assert.doesNotMatch(html, /<(?:script|input|textarea|select)\b|<[^>]+\s(?:onerror|contenteditable)=/i);
    assert.equal((html.match(/<form\b/g) || []).length, 1);
    assert.match(html, /<form method="post" action="\/api\/retained-results">/);
    assert.equal((html.match(/<li>/g) || []).length, result.assessment.responses.length);
    assert.ok(!html.includes(f.identity.oid));
});

test('saved result identifies the returned assessment and precise submission in UTC', async () => {
    const f = await retainedTrialFixture();
    const result = await createRetainedTrialAssessmentReader(f.options).read({}, f.input);
    const html = buildRetainedTrialReadDocument({ selection: { ...f.input, assessmentId: 'other-selection' }, result, status: 'result' });
    assert.ok(html.includes('Assessment reference: <strong>saved-assessment</strong>'));
    assert.ok(!html.includes('other-selection'));
    assert.ok(html.includes('<time datetime="2026-11-02T12:00:02.000Z">2026-11-02 12:00:02.000 UTC</time>'));
    // Accounts do not expire: the page no longer announces a trial end date.
    assert.ok(!html.includes('2027-02-01T12:00:00.000Z')); assert.ok(!/trial|expir/i.test(html.replace(/<head>.*?<\/head>/s, '')));
    assert.ok(html.includes('This saved assessment is read only.'));
    assert.ok(html.includes('You cannot change answers or submit another assessment from this page.'));
    const later = JSON.parse(JSON.stringify(result));
    later.assessment.assessmentId = 'later-assessment';
    later.assessment.submission.submittedAt = '2026-11-02T15:30:45.678Z';
    later.assessment.submission.evaluation.attainment.lowerDisplay = '37.5%';
    later.assessment.submission.evaluation.attainment.upperDisplay = '62.5%';
    const laterHtml = buildRetainedTrialReadDocument({ result: later, status: 'result' });
    for (const document of [html, laterHtml]) {
        assert.ok(document.includes('<h2>Saved result</h2>'));
        assert.ok(document.includes('These are the saved self-assessment results for this submission.'));
        assert.doesNotMatch(document, /Original result|from your original submission/);
    }
    assert.ok(laterHtml.includes('Assessment reference: <strong>later-assessment</strong>'));
    assert.ok(laterHtml.includes('<time datetime="2026-11-02T15:30:45.678Z">2026-11-02 15:30:45.678 UTC</time>'));
    assert.ok(laterHtml.includes('Reported attainment: <strong>37.5% to 62.5%</strong>'));
    assert.ok(!laterHtml.includes('Reported attainment: <strong>100.0%</strong>'));
    assert.ok(!laterHtml.includes('2026-11-02 12:00:02.000 UTC'));
});

test.each(['signin', 'unavailable'])('%s explains retained access without exposing result details or promising renewal', async status => {
    const f = await retainedTrialFixture();
    for (const selection of [null, f.input]) {
        const html = buildRetainedTrialReadDocument({ selection, status });
        assert.ok(html.includes('Saved results are read only.')); assert.ok(!/restart your trial/.test(html));
        assert.doesNotMatch(html, /Assessment reference:|Reported attainment:|<time\b|14[ -]days?/i);
        assert.ok(html.includes('<h1 id="saved-results-title" tabindex="-1">'));
        assert.doesNotMatch(html, /<(?:script|form|input|textarea|select)\b/i);
    }
});

test('anonymous document offers one exact-result sign-in link without protected data or automatic provider navigation', async () => {
    const f = await retainedTrialFixture(), html = buildRetainedTrialReadDocument({ selection: f.input });
    const href = /href="([^"]+)">Sign in to saved results<\/a>/.exec(html)[1].replaceAll('&amp;', '&');
    const url = new URL(href, 'https://nofries.invalid');
    assert.equal(url.pathname, '/api/retained-results');
    assert.deepEqual(Object.fromEntries(url.searchParams), { ...f.input, signin: '1' });
    assert.doesNotMatch(html, /<(?:script|form|iframe)\b|<meta\s[^>]*http-equiv=/i);
    assert.ok(!html.includes('Reported attainment'));
    assert.doesNotMatch(contentSecurityPolicy, /unsafe-inline|unsafe-eval|connect-src/);
});

test('the browser transport has one exact anonymous GET/POST handoff before the protected catch-all', () => {
    const routes = require('../staticwebapp.config.json').routes.filter(route => route.route === '/retained-results' || route.route.startsWith('/api/retained-results'));
    assert.deepEqual(routes, [{ route: '/api/retained-results', methods: ['GET', 'POST'], allowedRoles: ['anonymous'] }]);
    // Admission is not authentication. The actual source/built first-match
    // transport tests still require the production purpose-bound BFF session.
});

// #682: a saved 16-question result is shown with its own profile's questions and answers.
describe('saved result on the 16-question profile', () => {
    const { ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT } = require('../api/shared/assessmentEngine/ncscProfileSet');
    const EXAMPLE = ['no', 'ad_hoc', 'partly', 'partly', 'partly', 'mfa_text_code', 'unknown', 'partly', 'partly', 'no', 'no',
        'no', 'ad_hoc', 'partly', 'no', 'unknown'];
    const v2Responses = NCSC_V2_CONTEXT.questionIds.map((itemId, index) => ({ itemId, optionId: EXAMPLE[index], rationale: null }));
    const row = ref => ({ moduleId: 'cyber_security', profileId: ref.profileId, version: ref.profileVersion });
    const original = process.env.NOFRIES_NCSC_PROFILE_V2;
    afterEach(() => {
        if (original === undefined) delete process.env.NOFRIES_NCSC_PROFILE_V2;
        else process.env.NOFRIES_NCSC_PROFILE_V2 = original;
    });
    async function v2Result() {
        process.env.NOFRIES_NCSC_PROFILE_V2 = 'true';
        const f = await retainedTrialFixture({ profileContext: NCSC_V2_CONTEXT, responses: v2Responses });
        for (const fact of f.scopes.values()) {
            fact.snapshot.entitlementState.grants.find(grant => grant.code === 'dashboard_score').frameworks = [row(NCSC_V2_CONTEXT.profileRef)];
            fact.snapshot.flags.frameworks = [row(NCSC_V2_CONTEXT.profileRef)];
        }
        return { f, result: JSON.parse(JSON.stringify(await createRetainedTrialAssessmentReader(f.options).read({}, f.input))) };
    }
    const decode = text => text.replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

    test('renders all 16 questions, the four new ones included, with the answers given', async () => {
        const { f, result } = await v2Result();
        const html = buildRetainedTrialReadDocument({ selection: f.input, result, status: 'result' });
        const items = [...html.matchAll(/<li><h3>(.*?)<\/h3><p><strong>(.*?)<\/strong><\/p>/g)].map(match => [decode(match[1]), decode(match[2])]);
        assert.equal(items.length, 16);
        const profile = NCSC_V2_CONTEXT.profile, labels = new Map(profile.responseOptions.map(item => [item.id, item.label]));
        const prompts = new Map(profile.questions.map(question => [question.id, question.prompt]));
        // Each saved answer sits under its own question, in the saved order.
        assert.deepEqual(items, result.assessment.responses.map(response => [prompts.get(response.itemId), labels.get(response.optionId)]));
        assert.deepEqual(new Set(result.assessment.responses.map(response => response.itemId)), new Set(NCSC_V2_CONTEXT.questionIds));
        assert.deepEqual(result.assessment.responses.map(response => response.optionId).sort(), [...EXAMPLE].sort());
        for (const itemId of ['MF-01-Q2', 'DR-01-Q2', 'CC-SU-01-Q1', 'CC-EM-01-Q1']) {
            const question = profile.questions.find(item => item.id.endsWith(itemId));
            assert.ok(question, itemId); assert.ok(items.some(([prompt]) => prompt === question.prompt), itemId);
        }
        assert.ok(html.includes(profile.profile.title + ' · Submitted'));
        assert.match(html, /Reported attainment: <strong>26\.1%/);
        assert.doesNotMatch(html, /<(?:script|input|textarea|select)\b/i);
    });

    test('a 14-question result still shows the 14-question profile while the flag is on', async () => {
        process.env.NOFRIES_NCSC_PROFILE_V2 = 'true';
        const f = await retainedTrialFixture(), result = await createRetainedTrialAssessmentReader(f.options).read({}, f.input);
        const html = buildRetainedTrialReadDocument({ selection: f.input, result, status: 'result' });
        assert.equal((html.match(/<li>/g) || []).length, ACCEPTED_NCSC_CONTEXT.questionIds.length);
        assert.ok(html.includes(ACCEPTED_NCSC_CONTEXT.profile.profile.title + ' · Submitted'));
        assert.match(html, /Reported attainment: <strong>100.0%<\/strong>/);
    });

    test('refuses a result whose profile, question or answer does not belong together', async () => {
        const { f, result } = await v2Result(), build = changed => () => buildRetainedTrialReadDocument({ selection: f.input, result: changed, status: 'result' });
        const change = edit => { const copy = JSON.parse(JSON.stringify(result)); edit(copy.assessment); return copy; };
        const invalid = { message: 'retained_read_document_invalid' };
        // The 16 answers are never read against the 14-question profile, or the reverse.
        assert.throws(build(change(a => { a.profileRef = { ...ACCEPTED_NCSC_CONTEXT.profileRef }; })), invalid);
        assert.throws(build(change(a => { a.profileRef = { ...a.profileRef, profileVersion: '2026-01-01.1' }; })), invalid);
        assert.throws(build(change(a => { delete a.profileRef; })), invalid);
        assert.throws(build(change(a => { a.responses[0].itemId = 'NF-NCSC-NOT-A-QUESTION'; })), invalid);
        // An answer that exists in the profile but is not offered for that question.
        assert.throws(build(change(a => { a.responses[0].optionId = 'mfa_text_code'; })), invalid);
        assert.throws(build(change(a => { a.responses[1] = { ...a.responses[0] }; })), invalid);
        assert.throws(build(change(a => { a.responses.push({ ...a.responses[0] }); })), invalid);
        // With the flag off the 16-question profile cannot be read at all.
        delete process.env.NOFRIES_NCSC_PROFILE_V2;
        assert.throws(build(result), invalid);
    });
});
