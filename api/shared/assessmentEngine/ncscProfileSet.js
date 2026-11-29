'use strict';

// Scoring v2 (#399): the cyber-security profiles this build can read, each bound
// to the evaluator its results were scored with. A retained assessment is always
// handled with the profile and evaluator named by its own stored profile
// reference; nothing here converts or upgrades one profile to another.
const { types: utilTypes } = require('util');
const v1Engine = require('./assessmentEvaluator');
const v2Engine = require('./assessmentEvaluatorV2');
const { ASSESSMENT_EVALUATOR_SOURCE_SHA256 } = require('./assessmentEvaluatorVersion');
const { ASSESSMENT_EVALUATOR_V2_SOURCE_SHA256 } = require('./assessmentEvaluatorV2Version');
const { createFrameworkRegistry } = require('./frameworkProfileRegistry');
const { createAcceptedNcscFrameworkProfile } = require('./ncscAcceptedFrameworkProfile');
const { MODULE_ID, ACCEPTED_PROFILE_REF, evaluateAcceptedNcscAssessment } = require('./ncscAssessmentEvaluator');
const { createNcscFrameworkProfileV2 } = require('./ncscFrameworkProfileV2');

const REF_FIELDS = Object.freeze(['frameworkId', 'frameworkVersion', 'profileId', 'profileVersion',
    'catalogueSha256', 'sourceCatalogueSha256']);

function context(profile, engine, evaluatorSourceSha256, evaluate) {
    const registry = createFrameworkRegistry([profile]);
    const profileRef = Object.freeze({ frameworkId: profile.framework.id, frameworkVersion: profile.framework.version,
        profileId: profile.profile.id, profileVersion: profile.profile.version,
        catalogueSha256: profile.catalogueSha256, sourceCatalogueSha256: profile.sourceCatalogueSha256 });
    return Object.freeze({ profile, registry, profileRef,
        questionIds: Object.freeze(profile.questions.map(question => question.id)),
        scoreContractVersion: engine.SCORE_CONTRACT_VERSION,
        evaluatorVersion: engine.ASSESSMENT_EVALUATOR_VERSION,
        evaluatorSourceSha256,
        calculateEvidenceSnapshotSha256: engine.calculateEvidenceSnapshotSha256,
        calculateRiskContextSnapshotSha256: engine.calculateRiskContextSnapshotSha256,
        evaluate: evaluate || (input => {
            const result = engine.evaluateAssessment(input, { registry });
            if (result.provenance.moduleId !== MODULE_ID) {
                throw new engine.AssessmentEvaluationError('ncsc_module_unsupported', '$.moduleId');
            }
            return result;
        }) });
}

const ACCEPTED_NCSC_CONTEXT = context(createAcceptedNcscFrameworkProfile(), v1Engine,
    ASSESSMENT_EVALUATOR_SOURCE_SHA256, input => evaluateAcceptedNcscAssessment(input));
const NCSC_V2_CONTEXT = context(createNcscFrameworkProfileV2(), v2Engine, ASSESSMENT_EVALUATOR_V2_SOURCE_SHA256);
const CONTEXTS = Object.freeze([ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT]);
if (REF_FIELDS.some(field => ACCEPTED_NCSC_CONTEXT.profileRef[field] !== ACCEPTED_PROFILE_REF[field])) {
    throw new Error('Accepted NCSC profile reference does not match its pinned adapter');
}

/** The context whose full reference equals `profileRef`, or null. The reference
 * must be a plain object with exactly the six fields as own string data
 * properties, each read once; nothing is defaulted and no getter is invoked.
 */
function ncscProfileContext(profileRef) {
    if (!profileRef || typeof profileRef !== 'object' || Array.isArray(profileRef) || utilTypes.isProxy(profileRef) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(profileRef)) ||
        Reflect.ownKeys(profileRef).length !== REF_FIELDS.length) return null;
    const values = {};
    for (const field of REF_FIELDS) {
        const descriptor = Object.getOwnPropertyDescriptor(profileRef, field);
        if (!descriptor || !Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'string') return null;
        values[field] = descriptor.value;
    }
    return CONTEXTS.find(candidate => REF_FIELDS.every(field => values[field] === candidate.profileRef[field])) || null;
}

/** Off unless the environment says exactly `true`. While off, only the accepted profile can be read or written. */
function ncscProfileV2Enabled(env = process.env) {
    return Boolean(env) && env.NOFRIES_NCSC_PROFILE_V2 === 'true';
}

/** Like ncscProfileContext, but the v2 profile resolves only while its flag is on. */
function readableNcscProfileContext(profileRef, env = process.env) {
    const found = ncscProfileContext(profileRef);
    return found && (found === ACCEPTED_NCSC_CONTEXT || ncscProfileV2Enabled(env)) ? found : null;
}

/** The answers a question may take in any profile that is switched on, for shape
 * checks before the stored profile is read. While the v2 flag is off this is the
 * accepted profile alone, so a request is refused exactly as before.
 */
function knownNcscQuestionOptions(itemId, env = process.env) {
    const optionById = new Map();
    enabledContexts(env).forEach(candidate => {
        const question = candidate.profile.questions.find(item => item.id === itemId);
        if (question) question.responseOptionIds.forEach(optionId => optionById.set(optionId,
            candidate.profile.responseOptions.find(option => option.id === optionId)));
    });
    return optionById.size ? optionById : null;
}

/** The most answers one save may carry across the profiles that are switched on. */
function maximumNcscResponses(env = process.env) {
    return Math.max(...enabledContexts(env).map(candidate => candidate.questionIds.length));
}

function enabledContexts(env) {
    return ncscProfileV2Enabled(env) ? CONTEXTS : [ACCEPTED_NCSC_CONTEXT];
}

// #729 (owner approved, 29-30 Nov 2026): profile 2026-11-28.1 replaces the
// 16-question profile 2026-11-18.1 in place. Schedules and grants issued while
// 2026-11-18.1 was current keep naming it, and they entitle its replacement.
// Assessments stored under 2026-11-18.1 are not readable (they were wiped).
const SUPERSEDED_V2_VERSIONS = Object.freeze({ '2026-11-18.1': NCSC_V2_CONTEXT.profileRef.profileVersion });

/** True when `frameworks` (entitlement or flag rows of `{ moduleId, profileId, version }`)
 * name `profileRef`'s profile for this module.
 */
function listsNcscProfile(frameworks, profileRef) {
    return frameworks.some(row => row.moduleId === MODULE_ID && row.profileId === profileRef.profileId &&
        (row.version === profileRef.profileVersion || SUPERSEDED_V2_VERSIONS[row.version] === profileRef.profileVersion &&
            profileRef.profileId === NCSC_V2_CONTEXT.profileRef.profileId));
}

/** True when `frameworks` name a profile that is switched on. While the v2 flag is
 * off this is exactly the accepted-profile check used before scoring v2.
 */
function listsEnabledNcscProfile(frameworks, env = process.env) {
    return enabledContexts(env).some(candidate => listsNcscProfile(frameworks, candidate.profileRef));
}

// An answer id shared by two profiles must mean the same thing for applicability in both.
ACCEPTED_NCSC_CONTEXT.profile.responseOptions.forEach(option => {
    const other = NCSC_V2_CONTEXT.profile.responseOptions.find(candidate => candidate.id === option.id);
    if (other && other.applicable !== option.applicable) throw new Error('NCSC profiles disagree on a shared answer');
});

module.exports = { ACCEPTED_NCSC_CONTEXT, NCSC_V2_CONTEXT, knownNcscQuestionOptions, listsEnabledNcscProfile, listsNcscProfile,
    maximumNcscResponses, ncscProfileContext, ncscProfileV2Enabled, readableNcscProfileContext };
