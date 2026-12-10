'use strict';
const assert = require('node:assert/strict');
const test = global.test || require('node:test');
const crypto = require('node:crypto');
const { approvedStarterPlan, accountWindow, compileStarterSchedule, compileStarterPreparation, compileStarterActivation } = require('../api/shared/customerSignup/customerStarterPlan');
const { createBootstrapOperations } = require('../api/shared/appLifecycle/postgresDashboardBootstrap');
const { resolveEntitlements, consumeEntitlementLimit } = require('../api/shared/appLifecycle/entitlementDomain');
const { normaliseMembershipState } = require('../api/shared/appLifecycle/membershipDomain');
const { hash } = require('../api/shared/appLifecycle/dashboardRuntimeRecords');
const SUBJECT = '10000000-0000-4000-8000-000000000001:10000000-0000-4000-8000-000000000002';
const ISSUER = '10000000-0000-4000-8000-000000000001:10000000-0000-4000-8000-000000000003';
const AT = '2026-09-29T00:00:00.000Z', LATER = '2026-10-04T12:00:00.000Z';
function offerInput(overrides = {}) {
    return { tenantId: crypto.randomUUID(), organisationId: crypto.randomUUID(), organisationName: 'Test fries limited',
        accountType: 'company', kind: 'own', grantId: crypto.randomUUID(), scheduleId: crypto.randomUUID(),
        contact: { name: 'Synthetic Tester', role: 'Authorised tester', email: 'tester@gmail.com',
            address: 'Synthetic test address', registrationId: null, authorityEvidenceId: 'synthetic-declaration' },
        framework: { moduleId: 'cyber_security', profileId: 'synthetic-cyber', version: '1.0', scoringVersion: 'synthetic-1' }, ...overrides };
}
function fixture(overrides = {}) {
    const source = { offerInput: offerInput(overrides), subjectKey: SUBJECT, invitationId: crypto.randomUUID(),
        issuerSubjectKey: ISSUER, createdAt: AT };
    const preparation = compileStarterPreparation(source);
    const acceptance = { receiptId: crypto.randomUUID(), invitationId: preparation.invitationId,
        subjectKey: SUBJECT, ...preparation.scope, ...preparation.terms, scheduleId: preparation.schedule.scheduleId,
        scheduleDigest: preparation.schedule.scheduleDigest, acceptedAt: Date.parse(LATER) - 1000,
        status: 'pending_admission', dashboardAccess: false };
    const input = { preparation, accountId: crypto.randomUUID(), activationId: crypto.randomUUID(),
        membershipId: crypto.randomUUID(), acceptance, occurredAt: LATER,
        accountActivatedAt: overrides.kind === 'client' ? AT : null };
    return { source, preparation, acceptance, input, activate: () => compileStarterActivation(input) };
}
test('approved starter defaults are finite, immutable, free and preserve data at expiry', () => {
    const p = approvedStarterPlan();
    assert.equal(p.durationDays, 14); assert.equal(p.assessmentSubmissionsPerOrganisation, 5);
    assert.equal(p.usersPerOrganisation, 1); assert.equal(p.consultantClientOrganisations, 3);
    assert.equal(p.priceNzd, 0); assert.equal(p.automaticPaidConversion, false); assert.equal(p.deleteDataAtExpiry, false);
    assert.equal(p.aiRequests + p.evidenceBytes + p.reportExports, 0); assert.ok(Object.isFrozen(p));
    assert.throws(() => { p.durationDays = 365; }, TypeError);
});
test('fourteen-day access uses UTC from the retained account activation, including calendar boundaries', () => {
    assert.deepEqual(accountWindow('2026-12-25T12:30:45.000Z'), {
        validFrom: '2026-12-25T12:30:45.000Z', validUntil: '2027-01-08T12:30:45.000Z' });
    assert.throws(() => accountWindow('2026-09-01T00:00:00.000Z'));
    assert.throws(() => accountWindow('2026-09-29'));
});
test('personal email and unrelated organisation name produce a stable immutable offer without a predicted start', () => {
    const source = offerInput(), a = compileStarterSchedule(source), b = compileStarterSchedule(source);
    assert.deepEqual(a, b);
    assert.equal(a.schedule.scheduleDigest, crypto.createHash('sha256').update(a.schedule.scheduleText).digest('hex'));
    assert.match(a.schedule.scheduleText, /tester@gmail\.com/);
    assert.match(a.schedule.scheduleText, /records no acceptance/);
    assert.match(a.schedule.scheduleText, /14 days from account activation/);
    assert.doesNotMatch(a.schedule.scheduleText, /2026-09-29T/);
    assert.throws(() => compileStarterSchedule({ ...source, activatedAt: AT }));
});
test('pre-consent preparation has no grant, member, invitation, allowance or trial clock and passes the actual bootstrap codec', () => {
    const { preparation: p } = fixture(), state = p.initialState;
    assert.deepEqual(state.entitlementState.grants, []);
    assert.deepEqual(state.membershipState.memberships, []); assert.deepEqual(state.membershipState.invitations, []);
    assert.deepEqual(state.flags.enabled, {}); assert.deepEqual(state.advisorAssignments, []);
    assert.equal(p.validFrom, undefined); assert.equal(p.validUntil, undefined);
    assert.equal(state.tenantAggregate.organisations[0].domains.length, 0);
    assert.equal(resolveEntitlements(state.entitlementState, state.tenantAggregate, p.scope, AT, state.flags).product, null);
    const result = createBootstrapOperations({ clock: () => AT, authoriseAdministration: () => false }).prepareInitialisation({
        ...p.scope, operationId: crypto.randomUUID(), actorSubjectKey: ISSUER, type: 'organisation.initialise',
        expectedRevisions: { tenant: null, organisation: null, membership: null, entitlement: null, flags: null,
            advisorAssignments: [], usage: [] }, payload: {} }, state);
    assert.equal(result.tenantId, p.scope.tenantId);
});
test('delayed consent starts a full fourteen-day term at activation and binds the dates and accepted offer into the transaction intent', () => {
    const f = fixture(), { nextState: s, activationIntent: r } = f.activate(), grant = s.entitlementState.grants[0];
    assert.equal(grant.validFrom, LATER); assert.equal(grant.validUntil, '2026-10-18T12:00:00.000Z');
    assert.equal(r.accountActivatedAt, LATER); assert.equal(r.occurredAt, LATER); assert.equal(r.validUntil, grant.validUntil);
    assert.equal(r.acceptanceSha256, hash(f.acceptance)); assert.equal(r.acceptanceReceiptId, f.acceptance.receiptId);
    assert.equal(r.scheduleDigest, f.preparation.schedule.scheduleDigest);
    assert.equal(r.initialStateSha256, hash(f.preparation.initialState)); assert.equal(r.nextStateSha256, hash(s));
    assert.deepEqual(f.preparation.schedule, compileStarterSchedule(f.source.offerInput).schedule);
    assert.equal(s.membershipState.memberships[0].createdAt, LATER);
    assert.equal(s.membershipState.memberships[0].grantEvidenceId, 'synthetic-declaration');
    assert.deepEqual(normaliseMembershipState(s.membershipState), s.membershipState);
    assert.ok(Object.isFrozen(r)); assert.ok(Object.isFrozen(s));
});
test('starter eligibility has no staff/adviser/provider, evidence-file, export or AI expansion and continues past the recorded end', () => {
    const f = fixture(), { nextState: s, activationIntent: r } = f.activate();
    const e = resolveEntitlements(s.entitlementState, s.tenantAggregate, f.preparation.scope, LATER, s.flags);
    assert.equal(e.product.code, 'dashboard_score'); assert.equal(e.modules.cyber_security.eligible, true);
    assert.equal(e.modules.services.eligible, false);
    // The AI use check and IT review are free checks on every plan (Joel, 6 Dec 2026), with no AI allowance.
    for (const module of ['ai_governance', 'it_optimisation']) assert.deepEqual([e.modules[module].eligible, e.modules[module].free], [true, true]);
    // Joel, 6 Dec 2026: the Evidence and Board Reports pages are free on every plan,
    // but the starter allowance for evidence files, exports and AI stays zero.
    for (const module of ['evidence', 'board_reports']) assert.equal(e.modules[module].eligible, true);
    assert.equal(e.product.limits.evidence_bytes, 0); assert.equal(e.product.limits.report_exports, 0); assert.equal(e.product.limits.ai_requests, 0);
    assert.equal(e.admissionGranted, false); assert.equal(e.providerAccessGranted, false);
    assert.equal(e.governanceWorkflowEligible, false);
    // Accounts do not expire: the same product and limits apply after the recorded 14 days.
    const later = resolveEntitlements(s.entitlementState, s.tenantAggregate, f.preparation.scope, '2027-01-01T00:00:00.000Z', s.flags);
    assert.deepEqual(later.product, e.product); assert.equal(later.product.validUntil, r.validUntil);
    assert.equal(later.product.limits.assessment_runs, 5);
    assert.equal(s.tenantAggregate.organisations[0].recordStatus, 'active');
});
test('consultant client activation shares the original term and creates no backdated membership', () => {
    const f = fixture({ accountType: 'consultant', kind: 'client' }), { nextState: s, activationIntent: r } = f.activate();
    assert.equal(r.accountActivatedAt, AT); assert.equal(r.validUntil, accountWindow(AT).validUntil);
    assert.equal(s.membershipState.memberships[0].validFrom, LATER);
    assert.equal(s.membershipState.memberships[0].validUntil, r.validUntil);
    assert.match(f.preparation.schedule.scheduleText, /1 workspace plus up to 3 client organisations/);
    assert.throws(() => fixture({ accountType: 'company', kind: 'client' }));
    assert.throws(() => compileStarterActivation({ ...f.input, accountActivatedAt: null }));
    assert.throws(() => compileStarterActivation({ ...f.input, accountActivatedAt: '2026-10-05T00:00:00.000Z' }));
    // A client activated at or after the account's recorded end records the plan's period
    // from its own activation: the shared end would precede its own start.
    const late = '2026-12-25T08:00:00.000Z';
    for (const occurredAt of [r.validUntil, late]) {
        const result = compileStarterActivation({ ...f.input, occurredAt });
        assert.equal(result.activationIntent.accountActivatedAt, AT); assert.equal(result.activationIntent.validUntil, accountWindow(occurredAt).validUntil);
        const grant = result.nextState.entitlementState.grants[0], member = result.nextState.membershipState.memberships[0];
        assert.deepEqual([grant.validFrom, grant.validUntil], [AT, accountWindow(occurredAt).validUntil]);
        assert.deepEqual([member.validFrom, member.validUntil], [occurredAt, accountWindow(occurredAt).validUntil]);
        assert.equal(grant.limits.assessment_runs, 5); assert.equal(grant.limits.memberships, 1);
    }
    const lastInside = new Date(Date.parse(r.validUntil) - 1).toISOString();
    assert.equal(compileStarterActivation({ ...f.input, occurredAt: lastInside }).activationIntent.validUntil, r.validUntil);
});
test('the no-fixed-end access policy changes only new schedule wording; retained schedules, limits, price and terms are unchanged', () => {
    for (const options of [{}, { accountType: 'consultant', kind: 'client' }]) {
        const old = fixture(options), f = fixture({ ...options, accessPolicy: 'no-fixed-end-v1' }), text = f.preparation.schedule.scheduleText;
        assert.match(text, /\nAccess period: no fixed end date\. Access continues until it is suspended or the agreement ends\.\n/);
        assert.match(text, /\nClient organisations can be added at any time\.\n/);
        assert.match(text, /\nAllowance: 5 assessment submissions and 1 user per organisation\.\n/);
        assert.match(text, /\nSuspension or the end of the agreement does not delete saved work\. Existing retention and lawful-hold rules apply\.\n/);
        assert.doesNotMatch(text, /14 days|[Ee]xpir|for this access period|does not start another period/);
        // Everything else in the schedule is the retained text, line for line.
        const changed = (a, b) => a.split('\n').filter((line, i) => line !== b.split('\n')[i]).length;
        assert.equal(text.split('\n').length, old.preparation.schedule.scheduleText.split('\n').length);
        assert.ok(changed(text, old.preparation.schedule.scheduleText) <= 6);
        assert.match(old.preparation.schedule.scheduleText, /Access period: 14 days from account activation/);
        assert.deepEqual(f.preparation.terms, old.preparation.terms);
        assert.deepEqual(f.activate().nextState.entitlementState.grants[0].limits,
            { assessment_runs: 5, memberships: 1, ai_requests: 0, evidence_bytes: 0, report_exports: 0 });
        for (const accessPolicy of [null, false, '', 'no-fixed-end', 'unlimited-v1']) {
            assert.throws(() => compileStarterSchedule({ ...f.source.offerInput, accessPolicy }));
        }
    }
});
test('the new consultant count policy changes only new schedule wording and preserves price, term, seats and consent', () => {
    const f = fixture({ accountType: 'consultant', kind: 'client', consultantOrganisationPolicy: 'unlimited-v1' });
    const { nextState, activationIntent } = f.activate();
    assert.match(f.preparation.schedule.scheduleText, /No product limit on the number of client organisations managed/);
    assert.match(f.preparation.schedule.scheduleText, /each organisation still requires its own authority, accepted scope and active access/);
    assert.doesNotMatch(f.preparation.schedule.scheduleText, /up to 3 client organisations/);
    assert.match(f.preparation.schedule.scheduleText, /Price: NZ\$0\. No payment authority, automatic renewal or conversion to paid access/);
    assert.match(f.preparation.schedule.scheduleText, /Extra services require separate express agreement/);
    assert.equal(activationIntent.validUntil, accountWindow(AT).validUntil);
    assert.deepEqual(nextState.entitlementState.grants[0].limits,
        { assessment_runs: 5, memberships: 1, ai_requests: 0, evidence_bytes: 0, report_exports: 0 });
    for (const consultantOrganisationPolicy of [null, false, 'unlimited', 'free-organisations']) {
        assert.throws(() => compileStarterSchedule({ ...f.source.offerInput, consultantOrganisationPolicy }));
    }
    assert.throws(() => compileStarterSchedule(offerInput({ consultantOrganisationPolicy: 'unlimited-v1' })));
    assert.throws(() => compileStarterActivation({ ...f.input, acceptance: null }));
    const historical = { ...f.source.offerInput }; delete historical.consultantOrganisationPolicy;
    const oldSchedule = compileStarterSchedule(historical);
    assert.match(oldSchedule.schedule.scheduleText, /up to 3 client organisations/);
    assert.notEqual(oldSchedule.schedule.scheduleDigest, f.preparation.schedule.scheduleDigest);
    assert.throws(() => compileStarterActivation({ ...f.input, acceptance: { ...f.acceptance,
        scheduleDigest: oldSchedule.schedule.scheduleDigest } }));
});
test('historical consultant schedules reproduce their original exact digests for both retained plans', () => {
    const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const input = { tenantId: id(1), organisationId: id(2), organisationName: 'Synthetic retained consultant',
        accountType: 'consultant', kind: 'client', grantId: id(3), scheduleId: id(4),
        contact: { name: 'Synthetic representative', role: 'Owner', email: 'synthetic@example.test',
            address: 'Synthetic address', registrationId: null, authorityEvidenceId: 'synthetic-declaration' },
        framework: { moduleId: 'cyber_security', profileId: 'synthetic-cyber', version: '1', scoringVersion: '1' } };
    assert.equal(compileStarterSchedule(input).schedule.scheduleDigest, 'b2a9f3c6c731bd9a7a68145c20e50f2549104005854b7a791756fb02e584e764');
    assert.equal(compileStarterSchedule({ ...input, planId: 'nf-starter-2026-10-r2' }).schedule.scheduleDigest,
        '1e455d1af6348acb28b33659f5953da9c6d2ca4c8c1c0a950698c54058ad69aa');
    const old = compileStarterSchedule({ ...input, planId: 'nf-starter-2026-10-r2' });
    const current = compileStarterSchedule({ ...input, planId: 'nf-starter-2026-10-r2', consultantOrganisationPolicy: 'unlimited-v1' });
    assert.deepEqual(current.terms, old.terms);
    assert.match(current.schedule.scheduleText, /3 calendar months/);
    assert.match(current.schedule.scheduleText, /Price: NZ\$0/);
});
test('the first member consumes the only seat and the existing quota engine permits exactly five submissions', () => {
    const f = fixture(), { nextState: s } = f.activate(), grant = s.entitlementState.grants[0];
    assert.deepEqual(grant.limits, { assessment_runs: 5, memberships: 1, ai_requests: 0, evidence_bytes: 0, report_exports: 0 });
    let usage = s.usage[0]; assert.equal(usage.counters.memberships, 1); assert.equal(usage.revision, 1);
    const spend = (limit, moduleId, framework) => {
        usage = consumeEntitlementLimit(s.entitlementState, s.tenantAggregate, usage, { ...f.preparation.scope,
            grantId: grant.grantId, expectedEntitlementRevision: 1, expectedFlagRevision: 1,
            expectedUsageRevision: usage.revision, moduleId, limit, amount: 1, framework }, LATER, s.flags);
    };
    assert.throws(() => spend('memberships', 'overview', null), /limit_exceeded/);
    for (let i = 0; i < 5; i++) spend('assessment_runs', 'cyber_security', { profileId: 'synthetic-cyber', version: '1.0' });
    assert.throws(() => spend('assessment_runs', 'cyber_security', { profileId: 'synthetic-cyber', version: '1.0' }), /limit_exceeded/);
    assert.throws(() => spend('ai_requests', 'cyber_security', null), /feature_disabled/);
    assert.equal(usage.counters.assessment_runs, 5);
});
test('foreign or altered consent and pre-consent activation are rejected', () => {
    const f = fixture();
    for (const change of [{ subjectKey: ISSUER }, { organisationId: crypto.randomUUID() }, { tenantId: crypto.randomUUID() },
        { invitationId: crypto.randomUUID() }, { scheduleId: crypto.randomUUID() }, { scheduleDigest: 'a'.repeat(64) },
        { termsDigest: 'b'.repeat(64) }, { termsVersion: 'unapproved' }, { acceptedAt: Date.parse(AT) - 1 },
        { acceptedAt: Date.parse(LATER) + 1 }, { dashboardAccess: true }]) {
        assert.throws(() => compileStarterActivation({ ...f.input, acceptance: { ...f.acceptance, ...change } }));
    }
    assert.throws(() => compileStarterActivation({ ...f.input, acceptance: null }));
    assert.throws(() => compileStarterActivation({ ...f.input, accountActivatedAt: AT }));
});
test('unknown plan/role fields, invalid IDs and generic plan approval as representative evidence fail closed', () => {
    const source = offerInput();
    for (const extra of [{ plan: 'unlimited' }, { roles: ['operator'] }, { priceNzd: 100 }, { activatedAt: AT }]) {
        assert.throws(() => compileStarterSchedule({ ...source, ...extra }));
    }
    assert.throws(() => compileStarterSchedule({ ...source, tenantId: source.organisationId }));
    assert.throws(() => compileStarterSchedule({ ...source, accountType: 'operator' }));
    for (const authorityEvidenceId of ['', approvedStarterPlan().approvalRef, approvedStarterPlan().planId]) {
        assert.throws(() => compileStarterSchedule({ ...source, contact: { ...source.contact, authorityEvidenceId } }));
    }
    assert.throws(() => compileStarterSchedule({ ...source, organisationName: 'Name\nExtra terms' }));
});
test('a preparation must come from the compiler and restarting from the same durable inputs preserves the activation proposal', () => {
    const f = fixture();
    const clone = value => JSON.parse(JSON.stringify(value));
    assert.throws(() => compileStarterActivation({ ...f.input, preparation: clone(f.preparation) }));
    const restored = compileStarterPreparation(clone(f.source));
    assert.deepEqual(compileStarterActivation({ ...f.input, preparation: restored }), f.activate());
});

test('the count policy predicate recognises only the consultant policy marker', () => {
    const { usesUnlimitedConsultantPolicy } = require('../api/shared/customerSignup/customerStarterPlan');
    assert.equal(usesUnlimitedConsultantPolicy({accountType:'consultant',consultantOrganisationPolicy:'unlimited-v1'}),true);
    for(const value of [undefined,null,{}, {accountType:'company',consultantOrganisationPolicy:'unlimited-v1'},
        {accountType:'consultant'}, {accountType:'consultant',consultantOrganisationPolicy:'future'},
        {accountType:'consultant',consultantOrganisationPolicy:true}]) assert.equal(usesUnlimitedConsultantPolicy(value),false);
});
test('#760: new schedules name New Zealand North storage and the 28 November privacy notice; retained ones keep their text', () => {
    const source = offerInput({ accessPolicy: 'no-fixed-end-v1' });
    const retained = compileStarterSchedule(source).schedule.scheduleText;
    const current = compileStarterSchedule({ ...source, providersPolicy: 'nz-north-v1' }).schedule.scheduleText;
    assert.match(retained, /agreement\/access archives — private Azure Storage, Australia East; identity — Microsoft Entra ID;/);
    assert.match(retained, /Privacy notice: privacy\.html, 29 September 2026\./);
    assert.doesNotMatch(current, /Australia East|29 September 2026/);
    assert.match(current, /agreement\/access archives — private Azure Storage, New Zealand North; identity — Microsoft Entra\nExternal ID \(sign-in identities kept in Australia\); verification email — Resend\.\n/);
    assert.doesNotMatch(current, /B2B/);
    assert.match(current, /Privacy notice: privacy\.html, 28 November 2026\./);
    assert.equal(retained.replace(/\nProviders:[\s\S]*?Privacy notice:[^\n]*/, ''), current.replace(/\nProviders:[\s\S]*?Privacy notice:[^\n]*/, ''));
    for (const providersPolicy of [null, false, '', 'nz-north', 'nz-north-v2', 'no-fixed-end-v1']) {
        assert.throws(() => compileStarterSchedule({ ...source, providersPolicy }));
    }
});
test('owner decision 5 Dec 2026: new schedules offer the one-page agreement; retained ones keep theirs', () => {
    const fs = require('node:fs'), path = require('node:path');
    const { TERMS_POLICY, SHORT_TERMS_VERSION, SHORT_TERMS_DIGEST } = require('../api/shared/customerSignup/customerStarterPlan');
    const text = fs.readFileSync(path.join(__dirname, '../api/shared/customerSignup/terms', SHORT_TERMS_VERSION + '.txt'), 'utf8');
    assert.equal(crypto.createHash('sha256').update(text).digest('hex'), SHORT_TERMS_DIGEST);
    assert.ok(text.startsWith('No Fries Dashboard Agreement\nVersion: ' + SHORT_TERMS_VERSION + '\n'));
    assert.ok(text.split(/\s+/).length < 900);
    for (const point of ['section 43', 'section 5D', 'sections 9, 12A and 13', 'NZ$100', 'unfair contract terms', 'earlier valid ISC grants'])
        assert.ok(text.includes(point), point);
    const source = offerInput({ accessPolicy: 'no-fixed-end-v1', providersPolicy: 'nz-north-v1' });
    const retained = compileStarterSchedule(source), current = compileStarterSchedule({ ...source, termsPolicy: TERMS_POLICY });
    assert.deepEqual(retained.terms, { termsVersion: 'nf-dashboard-2026-09-r2', termsDigest: approvedStarterPlan().termsDigest });
    assert.deepEqual(current.terms, { termsVersion: SHORT_TERMS_VERSION, termsDigest: SHORT_TERMS_DIGEST });
    assert.match(current.schedule.scheduleText, new RegExp(`Agreement: ${SHORT_TERMS_VERSION}; SHA-256: ${SHORT_TERMS_DIGEST}\\.`));
    assert.match(current.schedule.scheduleText, /Privacy notice: privacy\.html, 5 December 2026\./);
    assert.match(retained.schedule.scheduleText, /Privacy notice: privacy\.html, 28 November 2026\./);
    for (const termsPolicy of [null, false, '', 'short', 'short-2026-12-v2']) assert.throws(() => compileStarterSchedule({ ...source, termsPolicy }));
    // Only with New Zealand providers, and only on the original plan.
    const { providersPolicy, ...withoutProviders } = source;
    assert.throws(() => compileStarterSchedule({ ...withoutProviders, termsPolicy: TERMS_POLICY }));
});
test('owner decision 6 Dec 2026 (#1106): new free schedules include report downloads; uploads only with paid access', () => {
    const { TERMS_POLICY, EXTRAS_POLICY } = require('../api/shared/customerSignup/customerStarterPlan');
    const source = offerInput({ accessPolicy: 'no-fixed-end-v1', providersPolicy: 'nz-north-v1', termsPolicy: TERMS_POLICY });
    const retained = compileStarterSchedule(source), current = compileStarterSchedule({ ...source, extrasPolicy: EXTRAS_POLICY });
    assert.match(retained.schedule.scheduleText, /AI, evidence uploads and report exports: disabled\./);
    assert.match(current.schedule.scheduleText, /Report downloads: included\. AI and evidence uploads: not included; evidence uploads come with paid NIST CSF 2\.0 or ISO 27001 access\. Extra services require separate express agreement\./);
    assert.doesNotMatch(current.schedule.scheduleText, /report exports: disabled/);
    assert.deepEqual(current.terms, retained.terms);
    const line = /\n(?:AI, evidence uploads and report exports|Report downloads)[^\n]*/;
    assert.equal(current.schedule.scheduleText.replace(line, ''), retained.schedule.scheduleText.replace(line, ''));
    for (const extrasPolicy of [null, false, '', 'report-downloads', 'report-downloads-v2']) assert.throws(() => compileStarterSchedule({ ...source, extrasPolicy }));
    // Only on top of the one-page agreement.
    const { termsPolicy, ...withoutTerms } = source;
    assert.throws(() => compileStarterSchedule({ ...withoutTerms, extrasPolicy: EXTRAS_POLICY }));
});
test('owner request 10 Dec 2026: new schedules can offer the plain schedule and agreement r5; retained ones keep theirs', () => {
    const fs = require('node:fs'), path = require('node:path');
    const { TERMS_POLICY, EXTRAS_POLICY, SHORT_TERMS_VERSION, PLAIN_TERMS_POLICY, PLAIN_TERMS_VERSION, PLAIN_TERMS_DIGEST } = require('../api/shared/customerSignup/customerStarterPlan');
    const text = fs.readFileSync(path.join(__dirname, '../api/shared/customerSignup/terms', PLAIN_TERMS_VERSION + '.txt'), 'utf8');
    assert.equal(crypto.createHash('sha256').update(text).digest('hex'), PLAIN_TERMS_DIGEST);
    assert.ok(text.startsWith('No Fries Dashboard Agreement\nVersion: ' + PLAIN_TERMS_VERSION + '\n'));
    assert.ok(text.split(/\s+/).length < 500);
    // The protections of r4 stay.
    for (const point of ['section 43', 'section 5D', 'sections 9, 12A and 13', 'NZ$100', 'unfair contract terms', 'earlier valid ISC grants',
        '30 days', '14 days', '12 months', '7 years', '13 months', '35 days', 'New Zealand law', 'mediation', 'indirect loss'])
        assert.ok(text.includes(point), point);
    const source = offerInput({ accessPolicy: 'no-fixed-end-v1', providersPolicy: 'nz-north-v1' });
    const retained = compileStarterSchedule({ ...source, termsPolicy: TERMS_POLICY, extrasPolicy: EXTRAS_POLICY });
    const current = compileStarterSchedule({ ...source, termsPolicy: PLAIN_TERMS_POLICY });
    assert.equal(retained.terms.termsVersion, SHORT_TERMS_VERSION);
    assert.deepEqual(current.terms, { termsVersion: PLAIN_TERMS_VERSION, termsDigest: PLAIN_TERMS_DIGEST });
    const schedule = current.schedule.scheduleText;
    assert.ok(schedule.startsWith('Your No Fries schedule\n'));
    assert.ok(schedule.split(/\s+/).length < 200);
    assert.match(schedule, /\nPrice: free \(NZ\$0\)\. Never turns into paid access automatically\.\n/);
    assert.match(schedule, /\n- AI use check and other free self-checks\n- Report downloads\n/);
    assert.match(schedule, /NZ\$9\.90 \+ GST a month/);
    assert.match(schedule, /Assessments: up to 5 per organisation\./);
    assert.ok(schedule.includes(`Reference: schedule ${source.scheduleId}; agreement ${PLAIN_TERMS_VERSION} (SHA-256 ${PLAIN_TERMS_DIGEST}).`));
    // No internal identifiers or machine wording in what people read.
    assert.doesNotMatch(schedule, /AI and evidence uploads: not included|canonical|lawful-hold|deterministic|authority evidence|Organisation ID/);
    assert.ok(!schedule.includes(source.organisationId) && !schedule.includes(source.contact.authorityEvidenceId));
    // Only with New Zealand providers, an open access period and the original plan, and never with the extras wording.
    const { providersPolicy, ...withoutProviders } = source;
    assert.throws(() => compileStarterSchedule({ ...withoutProviders, termsPolicy: PLAIN_TERMS_POLICY }));
    const { accessPolicy, ...withoutAccess } = source;
    assert.throws(() => compileStarterSchedule({ ...withoutAccess, termsPolicy: PLAIN_TERMS_POLICY }));
    assert.throws(() => compileStarterSchedule({ ...source, termsPolicy: PLAIN_TERMS_POLICY, extrasPolicy: EXTRAS_POLICY }));
    for (const termsPolicy of ['plain', 'plain-2026-12-v1', 'plain-2026-12-v3']) assert.throws(() => compileStarterSchedule({ ...source, termsPolicy }));
});
