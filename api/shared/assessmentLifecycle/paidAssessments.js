'use strict';

const { createFrameworkRegistry } = require('../assessmentEngine/frameworkProfileRegistry');
const { createNistFrameworkProfile } = require('../assessmentEngine/nistFrameworkProfile');
const { createAssessment, applyAssessmentCommand, normaliseAssessmentState, AssessmentDomainError } = require('./assessmentDomain');
const { normaliseAssessmentWrite, NcscAssessmentError } = require('../ncscAssessmentService');
const { resolveAssessmentAccess } = require('../appLifecycle/dashboardResourceAuthority');
const { consumeEntitlementLimit } = require('../appLifecycle/entitlementDomain');
const { dataStorage } = require('../appLifecycle/postgresDashboardBootstrap');
const { hash, fields } = require('../appLifecycle/dashboardRuntimeRecords');

const MODULE = 'cyber_security';
const WHERE = 'tenant_id=$1 AND organisation_id=$2 AND profile_id=$3 AND profile_version=$4';
const TABLE = 'nofries.dashboard_framework_revisions';
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const statuses = { input_invalid: 400, access_denied: 403, not_found: 404, too_large: 413, conflict: 409, quota_exceeded: 409, unavailable: 503 };
class PaidAssessmentError extends Error {
    constructor(reason = 'unavailable') {
        super('framework_' + reason);
        this.code = this.message;
        this.statusCode = statuses[reason];
    }
}
function fail(reason) { throw new PaidAssessmentError(reason); }

const catalogues = new Map();
function publication(id, version) {
    const key = id + '@' + version;
    if (!catalogues.has(key)) {
        let profile;
        if (key === 'nf-nist-csf-2-0-core@2026-09-08.1') {
            profile = createNistFrameworkProfile();
        } else if (key === 'nf-health-level-2-readiness@2026-12-08.1') {
            profile = require('../assessmentEngine/healthLevel2Profile').createHealthLevel2Profile();
        } else if (key === 'nf-iso-27001-2022-readiness@2026-11-19.1') {
            // The separately reviewed ISO-2 publication may be absent during rollout.
            // Only that absence is a 404. A broken publication must fail closed.
            try { require.resolve('../assessmentEngine/iso27001FrameworkProfile'); }
            catch (error) { if (error.code === 'MODULE_NOT_FOUND') fail('not_found'); throw error; }
            profile = require('../assessmentEngine/iso27001FrameworkProfile').createIso27001FrameworkProfile();
        } else fail('not_found');
        const registry = createFrameworkRegistry([profile]);
        catalogues.set(key, Object.freeze({ profile: registry.getProfile(id, version), registry }));
    }
    return catalogues.get(key);
}
// A status read requires each entitled tuple's publication; absence is unavailable.
function requirePublication(profileId, version) {
    try { publication(profileId, version); } catch { fail('unavailable'); }
}
// #948: `amend` and `confirm` exist only while the live assessment is on.
function parsePaidRoute(path, liveEnabled = false) {
    const match = /^frameworks\/([\w.-]+)\/([\w.-]+)\/assessments(?:\/([\w.:%-]+)(?:\/(save|submit|amend|confirm))?)?$/.exec(path);
    if (!match || (['amend', 'confirm'].includes(match[4]) && liveEnabled !== true)) return null;
    const [, profileId, version, rawId, mutation] = match;
    let assessmentId = null;
    if (rawId) {
        try { assessmentId = decodeURIComponent(rawId); } catch { return null; }
        if (!ID.test(assessmentId) || encodeURIComponent(assessmentId) !== rawId) return null;
    }
    return { profileId, version, assessmentId, mutation: mutation || null };
}
function prepareRequest(route, body, cursor) {
    const { profile, registry } = publication(route.profileId, route.version);
    const profileRef = { frameworkId: profile.framework.id, frameworkVersion: profile.framework.version,
        profileId: profile.profile.id, profileVersion: profile.profile.version,
        catalogueSha256: profile.catalogueSha256, sourceCatalogueSha256: profile.sourceCatalogueSha256 };
    if (body === undefined) return { registry, profile, profileRef, assessmentId: route.assessmentId, cursor, command: null,
        live: route.live ? normaliseLive(route.live) : null };
    try {
        if (route.mutation === 'confirm') {
            // #948 extras: the route names the current assessment; the body names its answers.
            fields(body, ['schemaVersion', 'itemIds']);
            if (body.schemaVersion !== 1 || !Array.isArray(body.itemIds) || body.itemIds.length < 1 || body.itemIds.length > 200 ||
                body.itemIds.some(id => typeof id !== 'string' || !ID.test(id)) || new Set(body.itemIds).size !== body.itemIds.length) fail('input_invalid');
            return { registry, profile, profileRef, assessmentId: route.assessmentId, command: { action: 'confirm',
                assessmentId: route.assessmentId, itemIds: [...body.itemIds].sort() } };
        }
        if (route.mutation === 'amend') {
            // #948: the route names the superseded assessment; the body names the new one.
            fields(body, ['assessmentId', 'expectedRevision', 'idempotencyKey', 'payload']);
            const options = new Map(profile.responseOptions.map(option => [option.id, option]));
            const questionOptions = id => {
                const question = profile.questions.find(item => item.id === id);
                return question && new Map(question.responseOptionIds.map(key => [key, options.get(key)]));
            };
            const save = normaliseAssessmentWrite({ ...body, action: 'save' }, () => profile.questions.length, questionOptions);
            if (save.assessmentId === route.assessmentId || save.idempotencyKey.length > 100 ||
                save.payload.responses.some(row => row.optionId === null)) fail('input_invalid');
            return { registry, profile, profileRef, assessmentId: route.assessmentId, command: { ...save, action: 'amend',
                supersedesAssessmentId: route.assessmentId } };
        }
        const create = !route.assessmentId;
        fields(body, [...(create ? ['assessmentId'] : []), 'expectedRevision', 'idempotencyKey', 'payload']);
        const options = new Map(profile.responseOptions.map(option => [option.id, option]));
        const questionOptions = id => {
            const question = profile.questions.find(item => item.id === id);
            return question && new Map(question.responseOptionIds.map(key => [key, options.get(key)]));
        };
        const command = normaliseAssessmentWrite({ ...body, assessmentId: create ? body.assessmentId : route.assessmentId,
            action: create ? 'create' : route.mutation }, () => profile.questions.length, questionOptions);
        return { registry, profile, profileRef, assessmentId: command.assessmentId, command };
    } catch (error) {
        if (error instanceof NcscAssessmentError && error.statusCode === 413) fail('too_large');
        fail('input_invalid');
    }
}

function normaliseLive(input) {
    if (input.view === 'current' && input.before === null) return { view: 'current', before: null };
    // The score trend is NCSC only; paid readiness is worked out in the browser.
    if (input.view !== 'history' || (input.before !== null && !ID.test(input.before))) fail('input_invalid');
    return { view: 'history', before: input.before };
}
// #948: changes per organisation per 24 hours (all frameworks with NCSC), and the history page size.
const AMENDMENTS_PER_DAY = 200, HISTORY_PAGE = 20;
// #948 extras: answers an organisation can confirm as still true in any 24 hours (shared with NCSC).
const CONFIRMATIONS_PER_DAY = 2000;

function paidAccess(authority, context, write, ref, at) {
    try {
        return resolveAssessmentAccess(authority, context, write ? 'assessment.write' : 'assessment.read', at,
            rows => rows.some(row => row.moduleId === MODULE && row.profileId === ref.profileId && row.version === ref.profileVersion));
    } catch { fail('access_denied'); }
}
function checkRecord(row, scope, ref, registry) {
    if (hash(row.record) !== row.record_sha256) fail();
    fields(row.record, ['state', 'scopePopulation', 'rationales']);
    const { state, scopePopulation, rationales } = row.record;
    fields(scopePopulation, ['description']);
    const validText = value => typeof value === 'string' && value.length <= 4000 && value.trim().length > 0;
    if (!validText(scopePopulation.description) || !Array.isArray(rationales)) fail();
    for (const reason of rationales) {
        fields(reason, ['itemId', 'rationale']);
        fields(reason.rationale, ['text']);
        if (!validText(reason.rationale.text)) fail();
    }
    if (state.tenantId !== scope.tenantId || state.organisationId !== scope.organisationId ||
        state.assessmentId !== scope.assessmentId || state.moduleId !== MODULE || hash(state.profileRef) !== hash(ref) ||
        state.revision !== row.revision || hash(scopePopulation) !== state.scopePopulationSha256) fail();
    if (!['created', 'in-progress', 'submitted'].includes(state.status)) fail();
    normaliseAssessmentState(state, registry);
    const reasons = new Map(rationales.map(r => [r.itemId, r.rationale]));
    if (reasons.size !== rationales.length || reasons.size !== state.responses.filter(r => r.applicabilityRationaleSha256).length) fail();
    for (const answer of state.responses) {
        if (answer.applicabilityRationaleSha256 && (!reasons.has(answer.itemId) ||
            hash(reasons.get(answer.itemId)) !== answer.applicabilityRationaleSha256)) fail();
    }
    return row.record;
}
function project({ state, rationales, scopePopulation }) {
    const { assessmentId, moduleId, profileRef, status, revision, submission } = state;
    const reasons = new Map(rationales.map(r => [r.itemId, r.rationale]));
    return { schemaVersion: 1, assessment: { assessmentId, moduleId, profileRef, status, revision, scopePopulation,
        responses: state.responses.map(({ itemId, optionId }) => ({ itemId, optionId, rationale: reasons.get(itemId) || null })),
        submission: submission && { revision: submission.revision, submittedAt: submission.submittedAt,
            responseSetSha256: submission.responseSetSha256 } } };
}
function advance(previous, scope, context, authority, ref, command, now, registry) {
    const base = { ...scope, action: command.action, idempotencyKey: command.idempotencyKey,
        expectedRevision: command.expectedRevision, actorSubjectKey: context.identity.subjectKey, now };
    if (command.action === 'create') {
        if (previous) fail('conflict');
        const scopePopulation = command.payload.scopePopulation;
        const payload = { moduleId: MODULE, profileRef: ref, scopePopulationSha256: hash(scopePopulation) };
        return { state: createAssessment(authority.tenantAggregate, { ...base, payload }, registry), scopePopulation, rationales: [] };
    }
    if (!previous) fail('not_found');
    if (previous.state.revision >= (command.action === 'submit' ? 512 : 511)) fail('conflict');
    const reasons = new Map(previous.rationales.map(r => [r.itemId, r.rationale]));
    const payload = command.action === 'submit' ? {} : { responses: command.payload.responses.map(({ itemId, optionId, rationale }) => {
        if (rationale) reasons.set(itemId, rationale);
        else reasons.delete(itemId);
        return { itemId, optionId, applicabilityRationaleSha256: rationale && hash(rationale) };
    }) };
    try {
        return { ...previous, state: applyAssessmentCommand(previous.state, authority.tenantAggregate, { ...base, payload }, registry),
            rationales: Array.from(reasons, ([itemId, rationale]) => ({ itemId, rationale })) };
    } catch (error) {
        if (error instanceof AssessmentDomainError) fail(error.statusCode === 409 ? 'conflict' : 'input_invalid');
        throw error;
    }
}
async function chargeSubmission(tx, context, authority, decision, ref, at) {
    const grantId = decision.product.grantId;
    const usage = authority.usage.find(row => row.grantId === grantId);
    if (!usage) fail('access_denied');
    let after;
    try {
        after = consumeEntitlementLimit(authority.entitlementState, authority.tenantAggregate, usage, { ...context.scope,
            grantId, expectedUsageRevision: usage.revision, expectedEntitlementRevision: authority.entitlementState.revision,
            expectedFlagRevision: authority.flags.revision, moduleId: MODULE, limit: 'assessment_runs', amount: 1,
            framework: { profileId: ref.profileId, version: ref.profileVersion } }, at, authority.flags);
    } catch (error) { fail(error.code === 'entitlement_limit_exceeded' ? 'quota_exceeded' : 'access_denied'); }
    await dataStorage.updateUsage(tx, after);
}
// The latest record of one paid assessment, checked like any other read.
async function latestRecord(tx, keys, scope, profileRef, registry) {
    const head = (await tx.query(`SELECT revision,record,record_sha256 FROM ${TABLE} WHERE ${WHERE} AND assessment_id=$5
        ORDER BY revision DESC LIMIT 1`, [...keys, scope.assessmentId])).rows[0];
    return head ? checkRecord(head, scope, profileRef, registry) : null;
}
const successionQuery = (direction) => `SELECT ${direction === 'next' ? 'assessment_id' : 'supersedes_assessment_id'} AS id
    FROM nofries.dashboard_assessment_successions WHERE tenant_id=$1 AND organisation_id=$2 AND module_id=$3
    AND ${direction === 'next' ? 'supersedes_assessment_id' : 'assessment_id'}=$4`;
async function linked(tx, scope, profileRef, assessmentId, direction) {
    const { rows } = await tx.query(successionQuery(direction), [scope.tenantId, scope.organisationId, profileRef.profileId, assessmentId]);
    if (rows.length > 1) fail();
    return rows.length ? rows[0].id : null;
}
// Newest assessment of this framework that nothing supersedes: sealed, or unsealed and newer than `after`.
async function liveHead(tx, keys, profileRef, sealed, after = null) {
    const { rows } = await tx.query(`SELECT assessment_id FROM (SELECT DISTINCT ON (assessment_id COLLATE "C") assessment_id,
            record#>>'{state,status}' AS status, record#>>'{state,updatedAt}' AS updated_at FROM ${TABLE} r WHERE ${WHERE}
            ORDER BY assessment_id COLLATE "C", revision DESC) latest
        WHERE (status = 'submitted') = $5 AND ($6::text IS NULL OR updated_at > $6)
            AND NOT EXISTS (SELECT 1 FROM nofries.dashboard_assessment_successions s WHERE s.tenant_id=$1 AND s.organisation_id=$2
                AND s.module_id=$7 AND s.supersedes_assessment_id = latest.assessment_id)
        ORDER BY updated_at DESC, assessment_id COLLATE "C" DESC LIMIT 1`, [...keys, sealed, after, profileRef.profileId]);
    return rows.length ? rows[0].assessment_id : null;
}
// #948 L8: for NIST, which NCSC questions relate to which outcomes, so the
// dashboard can suggest (never make) matching changes. Only the v2 question
// crosswalk has question-level endpoints; without it nothing is suggested.
function ncscLinks(profileRef) {
    if (profileRef.profileId !== 'nf-nist-csf-2-0-core') return {};
    let crosswalk;
    try {
        const { NCSC_V2_CONTEXT, readableNcscProfileContext } = require('../assessmentEngine/ncscProfileSet');
        if (!readableNcscProfileContext(NCSC_V2_CONTEXT.profileRef)) return { ncscLinks: null };
        crosswalk = require('../assessmentEngine/nistNcscCrosswalkSet').nistNcscCrosswalkForProfile(NCSC_V2_CONTEXT.profileRef);
    } catch { return { ncscLinks: null }; }
    if (crosswalk.toProfileRef.profileId !== profileRef.profileId || crosswalk.toProfileRef.profileVersion !== profileRef.profileVersion) {
        return { ncscLinks: null };
    }
    return { ncscLinks: { ncscProfileRef: crosswalk.fromProfileRef, links: crosswalk.records
        .filter(row => row.relationship !== 'no_match' && row.target && typeof row.target.questionId === 'string').map(row => ({
        ncscItemId: row.source.questionId, itemId: row.target.questionId, relationship: row.relationship })) } };
}
async function liveView(tx, context, keys, profileRef, registry, live) {
    const read = id => latestRecord(tx, keys, { ...context.scope, assessmentId: id }, profileRef, registry);
    const currentId = await liveHead(tx, keys, profileRef, true);
    if (live.view === 'current') {
        const current = currentId && await read(currentId);
        const draftId = await liveHead(tx, keys, profileRef, false, current ? current.state.updatedAt : null);
        const draft = draftId && await read(draftId);
        return { schemaVersion: 1, current: current ? project(current).assessment : null,
            draft: draft ? { assessmentId: draft.state.assessmentId, status: draft.state.status, revision: draft.state.revision,
                updatedAt: draft.state.updatedAt } : null, ...ncscLinks(profileRef),
            answeredAt: current ? await answeredAt(tx, context.scope, profileRef, current, read) : null };
    }
    let id = currentId;
    if (live.before !== null) {
        // Any link of this framework's chains in the organisation: the current head,
        // or an assessment that supersedes another. No distance limit, so every page
        // the previous one advertised stays reachable.
        if (live.before !== currentId && !(await linked(tx, context.scope, profileRef, live.before, 'previous'))) fail('not_found');
        id = live.before;
    }
    const changes = [];
    let later = id && await read(id), more = false;
    while (later) {
        const earlierId = await linked(tx, context.scope, profileRef, later.state.assessmentId, 'previous');
        if (!earlierId) break;
        if (changes.length === HISTORY_PAGE) { more = true; break; }
        const earlier = await read(earlierId);
        if (!earlier) fail();
        const before = new Map(earlier.state.responses.map(row => [row.itemId, row]));
        const answers = later.state.responses.filter(row => {
            const old = before.get(row.itemId);
            return !old || old.optionId !== row.optionId || old.applicabilityRationaleSha256 !== row.applicabilityRationaleSha256;
        }).map(row => ({ itemId: row.itemId, from: before.get(row.itemId)?.optionId ?? null, to: row.optionId }));
        changes.push({ assessmentId: later.state.assessmentId, supersedesAssessmentId: earlierId,
            changedAt: later.state.submission.submittedAt, byYou: later.state.updatedBy === context.identity.subjectKey, answers });
        later = earlier;
    }
    return { schemaVersion: 1, changes, more };
}
// #948 extras: one answer event (0042) per answer, stamped by the database; returns the stamp.
async function recordAnswerEvents(tx, context, profileRef, assessmentId, kind, itemIds) {
    const inserted = await tx.query(`INSERT INTO nofries.dashboard_answer_events
        (tenant_id, organisation_id, module_id, item_id, kind, assessment_id, occurred_at, recorded_by)
        SELECT $1, $2, $3, item, $4, $5, date_trunc('milliseconds', clock_timestamp()), $6 FROM unnest($7::text[]) AS item
        RETURNING occurred_at`, [context.scope.tenantId, context.scope.organisationId, profileRef.profileId, kind, assessmentId,
        context.identity.subjectKey, itemIds]);
    if (inserted.rowCount !== itemIds.length) fail();
    return new Date(inserted.rows[0].occurred_at).toISOString();
}
// When each answer of the current assessment was last changed or confirmed: the
// newest event against this chain, else the chain's first seal.
async function answeredAt(tx, scope, profileRef, current, read) {
    const { rows } = await tx.query(`WITH RECURSIVE chain(assessment_id, depth) AS (
            SELECT $4::text, 0
            UNION ALL SELECT s.supersedes_assessment_id, c.depth + 1 FROM chain c
                JOIN nofries.dashboard_assessment_successions s ON s.tenant_id = $1 AND s.organisation_id = $2
                    AND s.module_id = $3 AND s.assessment_id = c.assessment_id
                WHERE c.depth < 100000)
        SELECT (SELECT assessment_id FROM chain ORDER BY depth DESC LIMIT 1) AS root, e.item_id, max(e.occurred_at) AS at
        FROM (SELECT 1) one LEFT JOIN nofries.dashboard_answer_events e ON e.tenant_id = $1 AND e.organisation_id = $2
            AND e.module_id = $3 AND e.assessment_id IN (SELECT assessment_id FROM chain)
        GROUP BY e.item_id`, [scope.tenantId, scope.organisationId, profileRef.profileId, current.state.assessmentId]);
    if (!rows.length || typeof rows[0].root !== 'string') fail();
    const root = rows[0].root === current.state.assessmentId ? current : await read(rows[0].root);
    if (!root || !root.state.submission) fail();
    const sealedAt = root.state.submission.submittedAt;
    const latest = new Map(rows.filter(row => row.item_id !== null).map(row => [row.item_id, new Date(row.at).toISOString()]));
    return Object.fromEntries(current.state.responses.map(row => {
        const event = latest.get(row.itemId);
        return [row.itemId, event && Date.parse(event) > Date.parse(sealedAt) ? event : sealedAt];
    }));
}
// #948 extras: confirm answers of the current sealed assessment as still true.
async function confirmPaid(tx, context, keys, profileRef, registry, command) {
    if (await liveHead(tx, keys, profileRef, true) !== command.assessmentId) fail('conflict');
    const current = await latestRecord(tx, keys, { ...context.scope, assessmentId: command.assessmentId }, profileRef, registry);
    if (!current) fail('conflict');
    const known = new Set(current.state.responses.map(row => row.itemId));
    if (command.itemIds.some(itemId => !known.has(itemId))) fail('input_invalid');
    const recent = await tx.query(`SELECT count(*)::integer AS count FROM nofries.dashboard_answer_events
        WHERE tenant_id=$1 AND organisation_id=$2 AND kind='confirmed' AND occurred_at > clock_timestamp() - interval '1 day'`, [keys[0], keys[1]]);
    if (recent.rows[0].count + command.itemIds.length > CONFIRMATIONS_PER_DAY) fail('quota_exceeded');
    const confirmedAt = await recordAnswerEvents(tx, context, profileRef, command.assessmentId, 'confirmed', command.itemIds);
    return { schemaVersion: 1, action: 'confirm', assessmentId: command.assessmentId, confirmedAt, itemIds: [...command.itemIds] };
}
// #948: seal a successor of a submitted paid assessment, with its scope and
// answers plus the changes, as three ordinary revisions; editing uses no assessment run.
async function amendPaid(tx, context, authority, keys, profileRef, registry, command, now) {
    const sourceScope = { ...context.scope, assessmentId: command.supersedesAssessmentId };
    const targetScope = { ...context.scope, assessmentId: command.assessmentId };
    const source = await latestRecord(tx, keys, sourceScope, profileRef, registry);
    if (!source) fail('not_found');
    const successor = await linked(tx, context.scope, profileRef, command.supersedesAssessmentId, 'next');
    if (successor !== null) {
        if (successor !== command.assessmentId) fail('conflict');
        // A retry: the same key must have sealed this successor.
        const sealed = (await tx.query(`SELECT revision,record,record_sha256,intent_sha256 FROM ${TABLE} WHERE ${WHERE}
            AND assessment_id=$5 AND idempotency_key=$6`, [...keys, command.assessmentId, command.idempotencyKey + '.u'])).rows[0];
        if (!sealed || sealed.intent_sha256 !== hash({ ...targetScope, actor: context.identity.subjectKey, profileRef, command })) fail('conflict');
        return { replay: true, record: checkRecord(sealed, targetScope, profileRef, registry) };
    }
    if (source.state.status !== 'submitted' || source.state.revision !== command.expectedRevision) fail('conflict');
    if (await latestRecord(tx, keys, targetScope, profileRef, registry)) fail('conflict');
    const recent = await tx.query(`SELECT count(*)::integer AS count FROM nofries.dashboard_assessment_successions
        WHERE tenant_id=$1 AND organisation_id=$2 AND recorded_at > clock_timestamp() - interval '1 day'`, [keys[0], keys[1]]);
    if (recent.rows[0].count >= AMENDMENTS_PER_DAY) fail('quota_exceeded');
    const reasons = new Map(source.rationales.map(row => [row.itemId, row.rationale]));
    const answers = new Map(source.state.responses.map(row => [row.itemId, { itemId: row.itemId, optionId: row.optionId,
        rationale: reasons.get(row.itemId) || null }]));
    const changedItems = [];
    for (const change of command.payload.responses) {
        const before = answers.get(change.itemId);
        if (!before) fail('input_invalid');
        if (before.optionId !== change.optionId || (before.rationale?.text ?? null) !== (change.rationale?.text ?? null)) changedItems.push(change.itemId);
        answers.set(change.itemId, change);
    }
    if (!changedItems.length) fail('input_invalid');
    const responses = [...answers.values()].sort((a, b) => a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
    const intent = hash({ ...targetScope, actor: context.identity.subjectKey, profileRef, command });
    let record = null;
    for (const [action, suffix, expectedRevision, payload] of [
        ['create', '.c', null, { scopePopulation: source.scopePopulation }],
        ['save', '.s', 0, { responses }],
        ['submit', '.u', 1, {}]]) {
        record = advance(record, targetScope, context, authority, profileRef,
            { assessmentId: command.assessmentId, action, idempotencyKey: command.idempotencyKey + suffix, expectedRevision, payload }, now, registry);
        const encoded = JSON.stringify(record);
        const measured = await tx.query('SELECT octet_length($1::jsonb::text) AS bytes', [encoded]);
        if (measured.rows.length !== 1 || !Number.isSafeInteger(measured.rows[0].bytes) || measured.rows[0].bytes <= 0) fail();
        if (measured.rows[0].bytes > 1048576) fail('too_large');
        // The live assessment is edited in place: an amendment uses no assessment_runs.
        await tx.query(`INSERT INTO ${TABLE} (tenant_id,organisation_id,profile_id,profile_version,assessment_id,
            revision,idempotency_key,intent_sha256,record_sha256,record) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [...keys, command.assessmentId, record.state.revision, command.idempotencyKey + suffix, intent, hash(record), encoded]);
    }
    const inserted = await tx.query(`INSERT INTO nofries.dashboard_assessment_successions (tenant_id, organisation_id, module_id,
        assessment_id, supersedes_assessment_id, recorded_at, recorded_by) VALUES ($1, $2, $3, $4, $5,
        date_trunc('milliseconds', clock_timestamp()), $6)`, [keys[0], keys[1], profileRef.profileId, command.assessmentId,
        command.supersedesAssessmentId, context.identity.subjectKey]);
    if (inserted.rowCount !== 1) fail();
    // Answer age (0042): each changed answer is new as of this assessment.
    await recordAnswerEvents(tx, context, profileRef, command.assessmentId, 'changed', changedItems);
    return { replay: false, record };
}
async function paidRequest(pair, context, { registry, profile, profileRef, assessmentId, cursor, command, live = null }) {
    const scope = { ...context.scope, assessmentId };
    const keys = [scope.tenantId, scope.organisationId, profileRef.profileId, profileRef.profileVersion];
    return pair.database.withTenantTransaction(scope.tenantId, async (tx, authority) => {
        const now = pair.clock();
        const decision = paidAccess(authority, context, Boolean(command), profileRef, now);
        let result;
        if (command && command.action === 'confirm') {
            result = await confirmPaid(tx, context, keys, profileRef, registry, command);
        } else if (command && command.action === 'amend') {
            const amended = await amendPaid(tx, context, authority, keys, profileRef, registry, command, now);
            result = { ...project(amended.record), action: 'amend', supersedesAssessmentId: command.supersedesAssessmentId };
            if (amended.replay) return result;
        } else if (live) {
            result = await liveView(tx, context, keys, profileRef, registry, live);
        } else if (!assessmentId) {
            const { rows } = await tx.query(`SELECT DISTINCT ON (assessment_id COLLATE "C") assessment_id,revision,
                record#>>'{state,status}' AS status, record#>>'{state,updatedAt}' AS updated_at FROM ${TABLE}
                WHERE ${WHERE} AND ($5::text IS NULL OR assessment_id COLLATE "C" > $5 COLLATE "C")
                ORDER BY assessment_id COLLATE "C", revision DESC LIMIT 26`, [...keys, cursor]);
            result = { schemaVersion: 1, publication: profile, assessments: rows.slice(0, 25).map(row => ({
                assessmentId: row.assessment_id, status: row.status, revision: row.revision, updatedAt: row.updated_at })),
                nextAfterAssessmentId: rows.length > 25 ? rows[24].assessment_id : null };
        } else {
            keys.push(assessmentId);
            const select = `SELECT revision,record,record_sha256,intent_sha256 FROM ${TABLE} WHERE ${WHERE} AND assessment_id=$5`;
            const intent = command && hash({ ...scope, actor: context.identity.subjectKey, profileRef, command });
            const replay = command && (await tx.query(select + ' AND idempotency_key=$6', [...keys, command.idempotencyKey])).rows[0];
            if (replay && replay.intent_sha256 !== intent) fail('conflict');
            const head = replay || (await tx.query(select + ' ORDER BY revision DESC LIMIT 1', keys)).rows[0];
            let record = head && checkRecord(head, scope, profileRef, registry);
            if (command && !replay) {
                record = advance(record, scope, context, authority, profileRef, command, now, registry);
                const encoded = JSON.stringify(record);
                const measured = await tx.query('SELECT octet_length($1::jsonb::text) AS bytes', [encoded]);
                if (measured.rows.length !== 1 || !Number.isSafeInteger(measured.rows[0].bytes) || measured.rows[0].bytes <= 0) fail();
                if (measured.rows[0].bytes > 1048576) fail('too_large');
                if (command.action === 'submit') await chargeSubmission(tx, context, authority, decision, profileRef, now);
                await tx.query(`INSERT INTO ${TABLE} (tenant_id,organisation_id,profile_id,profile_version,assessment_id,
                    revision,idempotency_key,intent_sha256,record_sha256,record) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
                [...keys, record.state.revision, command.idempotencyKey, intent, hash(record), encoded]);
            }
            if (!record) fail('not_found');
            result = project(record);
            if (replay) return result;
        }
        await pair.audit.writeEvent(pair.audit.createEvent(context, { action: command ? 'assessment.write' : 'assessment.read',
            module: MODULE, result: 'succeeded' }));
        return result;
    });
}
module.exports = { PaidAssessmentError, parsePaidRoute, prepareRequest, paidAccess, paidRequest, requirePublication };
