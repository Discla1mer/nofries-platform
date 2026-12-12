'use strict';

// Signed-in host for the monthly obligation review (#1290, #1315, #1322).
// The catalogue below is server-owned: published No Fries review editions that
// use the applicability profile vocabulary. A browser never supplies a rule.
// Each command runs one of the existing services inside the caller's
// generation-bound tenant transaction; this module adds no authority of its own.
const { commonControls } = require('./commonControls');
const { evaluateObligation } = require('./applicability');
const { readMonthlyQueue, readLinkedReview } = require('./monthlyReviewQueue');
const { recordSelfReportedReview } = require('./recordReview');
const { readReviewScope, saveReviewScope, linkReviewRequirement } = require('./reviewSetup');
const { ReviewQueueError } = require('./reviewAccess');
const { briefCatalogue } = require('../tools/nzPrivacyContent');
const { supplierRule } = require('../healthPack/supplierRequest');

const EDITIONS = Object.freeze([...briefCatalogue, supplierRule]);
const { catalogue, guides } = commonControls(EDITIONS);

function decide(ref, profile, asOf) {
    const edition = catalogue.edition(ref);
    return edition ? evaluateObligation(edition, profile, asOf) : null;
}

// What the page may show about each edition. Rules stay on the server.
const PUBLISHED = Object.freeze(EDITIONS.filter(rule => rule.publication === 'published').map(rule => Object.freeze({
    id: rule.id, version: rule.version, title: rule.title, sourceType: rule.sourceType,
    citation: Object.freeze({ label: rule.citation.label, url: rule.citation.url }),
    effectiveOn: rule.effectiveOn, requiredProof: Object.freeze([...rule.requiredProof])
})));

const invalid = () => new ReviewQueueError('obligation_review_input_invalid', 400);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

// undefined (GET): scope, first queue page and the published editions.
// Otherwise exactly one of:
// { action: 'queue', cursor }                               next queue page (a read)
// { action: 'compare', id, version, requirementId }           one mapped review (a read)
// { action: 'scope', profile, expectedRevision }            replace the organisation's scope
// { action: 'link', id, version, requirementId }            link one own requirement to an edition
// { action: 'review', requirementId, id, version, reviewId, expectedReviewId, observedOn }
// Field-level validation stays with the services, which reject anything else.
function normaliseObligationCommand(input) {
    if (input === undefined) return null;
    if (!plain(input) || typeof input.action !== 'string') throw invalid();
    const { action, ...rest } = input;
    const shapes = { compare: ['id', 'version', 'requirementId'], queue: ['cursor'], scope: ['profile', 'expectedRevision'], link: ['id', 'version', 'requirementId'],
        review: ['requirementId', 'id', 'version', 'reviewId', 'expectedReviewId', 'observedOn'] };
    if (!Object.hasOwn(shapes, action) || !exact(rest, shapes[action])) throw invalid();
    if (action === 'queue' && !plain(rest.cursor)) throw invalid();
    return Object.freeze({ action, input: rest });
}
const isWrite = command => command !== null && !['queue', 'compare'].includes(command.action);

async function obligationReview(dependencies, context, command) {
    const deps = { ...dependencies, decide, catalogue };
    if (command === null) {
        const scope = await readReviewScope(deps, context);
        const queue = await readMonthlyQueue(deps, context, null);
        return Object.freeze({ schemaVersion: 1, scope, queue, editions: PUBLISHED, commonGuides: guides });
    }
    const { action, input } = command;
    if (action === 'compare') return Object.freeze({ schemaVersion: 1, comparison: await readLinkedReview(deps, context, input) });
    if (action === 'queue') return Object.freeze({ schemaVersion: 1, queue: await readMonthlyQueue(deps, context, input.cursor) });
    if (action === 'scope') return Object.freeze({ schemaVersion: 1, scope: await saveReviewScope(deps, context, input) });
    if (action === 'link') return Object.freeze({ schemaVersion: 1, link: await linkReviewRequirement(deps, context, input) });
    return Object.freeze({ schemaVersion: 1, review: await recordSelfReportedReview(deps, context, input) });
}

module.exports = { EDITIONS, PUBLISHED, guides, decide, catalogue, normaliseObligationCommand, isWrite, obligationReview };
