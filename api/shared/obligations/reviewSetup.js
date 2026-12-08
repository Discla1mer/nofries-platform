'use strict';
const { copy, fields, uuid, equal } = require('../appLifecycle/dashboardRuntimeRecords');
const { fields: vocabulary } = require('./applicability');
const { withinReview, loadScopeRecord, requireReviewBinding, ReviewQueueError } = require('./reviewAccess');
const columns = ['sector','activities','dataKinds','hosting','support','auPresence','turnover'];
const failed = () => new ReviewQueueError('obligation_setup_input_invalid', 400);
const stale = () => new ReviewQueueError('obligation_profile_conflict', 409);
function profileInput(input) {
    try {
        const { profile, expectedRevision } = fields(copy(input, 4096), ['profile','expectedRevision']);
        if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) throw failed();
        fields(profile, Object.keys(profile));
        for (const [field, value] of Object.entries(profile)) {
            if (!Object.hasOwn(vocabulary, field)) throw failed();
            const allowed = vocabulary[field];
            if (field === 'activities' || field === 'dataKinds') {
                if (!Array.isArray(value) || value.length > allowed.length || new Set(value).size !== value.length ||
                    value.some(entry => !allowed.includes(entry))) throw failed();
                value.sort();
            } else if (!allowed.includes(value)) throw failed();
        }
        return { profile, expectedRevision };
    } catch { throw failed(); }
}
function readReviewScope(deps, context) {
    return withinReview(deps, context, 'assessment.read', async tx => {
        await requireReviewBinding(tx, context);
        return { result: await loadScopeRecord(tx, context.scope), auditRequired: true };
    });
}
async function saveReviewScope(deps, context, input) {
    const { profile, expectedRevision } = profileInput(input);
    return withinReview(deps, context, 'assessment.write', async tx => {
        const current = await loadScopeRecord(tx, context.scope);
        // Existing 0049 rows can have either array order. Compare the selected sets.
        for (const field of ['activities', 'dataKinds']) current.profile[field]?.sort();
        const same = equal(current.profile, profile);
        if (current.revision !== expectedRevision &&
            !(same && current.revision === (expectedRevision ?? 0) + 1)) throw stale();
        if (same) return { result: current, auditRequired: false };
        const values = [context.scope.tenantId, context.scope.organisationId, ...columns.map(name => profile[name] ?? null)];
        const changed = current.revision === null
            ? await tx.query(`INSERT INTO nofries.dashboard_obligation_profiles
                (tenant_id,organisation_id,sector,activities,data_kinds,hosting,support,au_presence,turnover)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING revision`, values)
            : await tx.query(`UPDATE nofries.dashboard_obligation_profiles SET sector=$3,activities=$4,data_kinds=$5,
                hosting=$6,support=$7,au_presence=$8,turnover=$9,updated_by=DEFAULT,revision=revision+1
                WHERE tenant_id=$1 AND organisation_id=$2 AND revision=$10 RETURNING revision`, [...values,current.revision]);
        if (changed.rowCount !== 1) throw stale();
        return { result: { profile, revision: changed.rows[0].revision }, auditRequired: true };
    });
}
async function linkReviewRequirement(deps, context, input) {
    let ref;
    try {
        ref = fields(copy(input, 1024), ['id','version','requirementId']);
        uuid(ref.requirementId);
        if (typeof ref.id !== 'string' || typeof ref.version !== 'string' || ref.version === 'latest' ||
            !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(ref.id) || !/^[a-z0-9][a-z0-9.-]{0,39}$/.test(ref.version)) throw failed();
    } catch { throw failed(); }
    return withinReview(deps, context, 'assessment.write', async tx => {
        const edition = deps.catalogue.edition({ id: ref.id, version: ref.version });
        if (!edition || edition.id !== ref.id || edition.version !== ref.version || edition.publication !== 'published') {
            throw new ReviewQueueError('obligation_edition_missing', 404);
        }
        const ids = [context.scope.tenantId,context.scope.organisationId,ref.requirementId];
        const own = await tx.query(`SELECT 1 FROM nofries.dashboard_own_requirements
            WHERE tenant_id=$1 AND organisation_id=$2 AND requirement_id=$3`, ids);
        if (!own.rowCount) throw new ReviewQueueError('obligation_requirement_missing', 404);
        const changed = await tx.query(`INSERT INTO nofries.dashboard_obligation_links
            (tenant_id,organisation_id,requirement_id,obligation_id,edition)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [...ids,ref.id,ref.version]);
        return { result: ref, auditRequired: changed.rowCount === 1 };
    });
}
module.exports = { readReviewScope, saveReviewScope, linkReviewRequirement };
