'use strict';

// Organisation profile (#608 step 2): read and save an organisation's own
// website, industry, region and size. Runs only inside the dashboard's locked,
// generation-bound tenant transaction (dashboardRequestDatabase), which has
// already checked the signed-in member: any member may read; saving needs the
// organisation.manage permission (admins). The 0035 row-level policy admits
// only the selected organisation and stamps updated_by with the signed-in
// subject. Saves use an optimistic revision: a stale form gets a conflict with
// the current profile, never a silent overwrite. No website is fetched here.
// #922 (0062): the profile also holds the organisation name and the board
// summary's name and role as the customer last corrected them. They overlay the
// sign-up name and the "Add your details" evidence, which are never rewritten.
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { INDUSTRIES, REGIONS, SIZE_BANDS, normaliseWebsite, choice } = require('./profileChoices');

const FIELDS = Object.freeze(['website', 'industry', 'region', 'sizeBand', 'displayName', 'boardName', 'boardRole']);
// A form from before #922 sends only these; the names then keep their saved values.
const BASE_FIELDS = Object.freeze(['website', 'industry', 'region', 'sizeBand']);
const NAME_FIELDS = Object.freeze(['displayName', 'boardName', 'boardRole']);
const NAME_LIMITS = Object.freeze({ displayName: 200, boardName: 160, boardRole: 120 });
// A read also carries the closed lists, so the Settings form shows the same
// choices the server and the 0035 CHECKs accept.
const CHOICES = Object.freeze({ industries: INDUSTRIES, regions: REGIONS, sizeBands: SIZE_BANDS });
const MAX_REVISION = 2147483647;

class OrganisationProfileError extends Error {
    constructor(code = 'organisation_profile_unavailable', statusCode = 503) {
        super(code); this.code = code; this.statusCode = statusCode;
    }
}
const fail = (code, status) => { throw new OrganisationProfileError(code, status); };

const READ_SQL = `SELECT revision, website, industry, region, size_band, display_name, board_name, board_role, updated_at
    FROM nofries.dashboard_organisation_profiles WHERE tenant_id=$1 AND organisation_id=$2`;
const INSERT_SQL = `INSERT INTO nofries.dashboard_organisation_profiles
    (tenant_id, organisation_id, revision, website, industry, region, size_band, display_name, board_name, board_role, updated_at, updated_by)
    VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (tenant_id, organisation_id) DO NOTHING`;
const UPDATE_SQL = `UPDATE nofries.dashboard_organisation_profiles
    SET revision=revision+1, website=$4, industry=$5, region=$6, size_band=$7, display_name=$8, board_name=$9, board_role=$10,
        updated_at=$11, updated_by=$12
    WHERE tenant_id=$1 AND organisation_id=$2 AND revision=$3`;
// A read also carries the sign-up name, so Settings can show it again after a
// correction is cleared (#922). The tenant record is read only, never written.
const SIGN_UP_NAME_SQL = `SELECT payload->>'displayName' AS name FROM nofries.dashboard_organisations
    WHERE tenant_id=$1 AND organisation_id=$2`;
// Each changed name is kept with its previous value (0062), in the same transaction.
const CHANGE_SQL = `INSERT INTO nofries.dashboard_organisation_name_changes
    (tenant_id, organisation_id, revision, field, previous_value, new_value, changed_at, changed_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`;
const NAME_COLUMNS = Object.freeze({ displayName: 'display_name', boardName: 'board_name', boardRole: 'board_role' });
// Display reads for the dashboard context and the board summary (#922).
const NAMES_SQL = `SELECT display_name, board_name, board_role
    FROM nofries.dashboard_organisation_profiles WHERE tenant_id=$1 AND organisation_id=$2`;

// Same rule as the sign-up details: trimmed, NFC, no control characters or <>.
// Empty clears the field. Mirrors the 0062 CHECKs.
function nameText(value, maximum) {
    if (value === null || value === '') return null;
    if (typeof value !== 'string') throw new Error();
    const result = value.trim().normalize('NFC');
    if (!result) return null;
    if (result.length > maximum || /[\u0000-\u001f\u007f-\u009f<>]/u.test(result)) throw new Error();
    return result;
}
function namePair(name, role) {
    if ((name === null) !== (role === null)) throw new Error();
    return { boardName: name, boardRole: role };
}

// The browser sends exactly these keys. Empty strings clear a field.
function normaliseOrganisationProfile(input) {
    try {
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) throw new Error();
        const keys = Object.keys(input);
        const withNames = NAME_FIELDS.every(key => Object.hasOwn(input, key));
        const expected = ['expectedRevision', ...(withNames ? FIELDS : BASE_FIELDS)];
        if (keys.length !== expected.length || !expected.every(key => Object.hasOwn(input, key))) throw new Error();
        const expectedRevision = input.expectedRevision;
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= MAX_REVISION) throw new Error();
        const names = withNames ? { displayName: nameText(input.displayName, NAME_LIMITS.displayName),
            ...namePair(nameText(input.boardName, NAME_LIMITS.boardName), nameText(input.boardRole, NAME_LIMITS.boardRole)) } : {};
        return Object.freeze({ expectedRevision, website: normaliseWebsite(input.website),
            industry: choice(INDUSTRIES, input.industry), region: choice(REGIONS, input.region),
            sizeBand: choice(SIZE_BANDS, input.sizeBand), ...names });
    } catch (_) { return fail('organisation_profile_invalid', 400); }
}

function profileFromRow(row) {
    if (!row) return Object.freeze({ schemaVersion: 1, revision: 0, website: null, industry: null, region: null, sizeBand: null,
        displayName: null, boardName: null, boardRole: null, updatedAt: null });
    const updatedAt = row.updated_at instanceof Date ? row.updated_at.toISOString() : new Date(row.updated_at).toISOString();
    // Re-check what the database returned against the same closed lists.
    try {
        if (!Number.isSafeInteger(row.revision) || row.revision < 1) throw new Error();
        if (row.website !== null && normaliseWebsite(row.website) !== row.website) throw new Error();
        choice(INDUSTRIES, row.industry); choice(REGIONS, row.region); choice(SIZE_BANDS, row.size_band);
        storedNames(row);
    } catch (_) { return fail(); }
    return Object.freeze({ schemaVersion: 1, revision: row.revision, website: row.website, industry: row.industry,
        region: row.region, sizeBand: row.size_band, displayName: row.display_name, boardName: row.board_name,
        boardRole: row.board_role, updatedAt });
}

// Re-check stored names against the same rule before showing them anywhere.
function storedNames(row) {
    const same = (value, maximum) => { if (value !== null && nameText(value, maximum) !== value) throw new Error(); return value; };
    return Object.freeze({ displayName: same(row.display_name, NAME_LIMITS.displayName),
        ...namePair(same(row.board_name, NAME_LIMITS.boardName), same(row.board_role, NAME_LIMITS.boardRole)) });
}

// #922: the names the customer corrected, read inside the caller's tenant
// transaction (the 0035 policy admits only the selected organisation). Null
// fields mean "use the sign-up value". A malformed row is refused, not shown.
async function readProfileNames(tx, scope) {
    const { rows } = await tx.query(NAMES_SQL, [scope.tenantId, scope.organisationId]);
    if (!Array.isArray(rows) || rows.length > 1) fail();
    if (!rows.length) return Object.freeze({ displayName: null, boardName: null, boardRole: null });
    try { return storedNames(rows[0]); } catch (_) { return fail(); }
}

async function readProfile(tx, scope) {
    const { rows } = await tx.query(READ_SQL, [scope.tenantId, scope.organisationId]);
    if (rows.length > 1) fail();
    return profileFromRow(rows[0] || null);
}

const sameValues = (a, b) => FIELDS.every(key => a[key] === b[key]);

// input undefined: read. Otherwise a normalised save (normaliseOrganisationProfile).
// A stale save resolves (never throws) to { conflict: currentProfile }, so the
// transaction's final membership and permission checks still run before the
// current profile is disclosed.
async function organisationProfile({ database, context: contextInput, clock, audit }, input) {
    const context = requireTenantRequestContext(contextInput);
    const command = input === undefined ? null : normaliseOrganisationProfile(input);
    const scope = context.scope;
    return database.withTenantTransaction(scope.tenantId, async tx => {
        const current = await readProfile(tx, scope);
        if (!command) {
            const { rows } = await tx.query(SIGN_UP_NAME_SQL, [scope.tenantId, scope.organisationId]);
            if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0].name !== 'string' || !rows[0].name) fail();
            return Object.freeze({ ...current, signUpName: rows[0].name, choices: CHOICES });
        }
        if (command.expectedRevision !== current.revision) return Object.freeze({ conflict: current });
        // A form without the name fields keeps the saved names.
        const next = Object.hasOwn(command, 'displayName') ? command : { ...command,
            displayName: current.displayName, boardName: current.boardName, boardRole: current.boardRole };
        // Saving the same values again changes nothing and writes no audit event.
        if (current.revision > 0 && sameValues(current, next)) return current;
        const at = new Date(clock()).toISOString();
        const values = [next.website, next.industry, next.region, next.sizeBand, next.displayName, next.boardName, next.boardRole,
            at, context.identity.subjectKey];
        const result = current.revision === 0
            ? await tx.query(INSERT_SQL, [scope.tenantId, scope.organisationId, ...values])
            : await tx.query(UPDATE_SQL, [scope.tenantId, scope.organisationId, current.revision, ...values]);
        if (result.rowCount !== 1) return Object.freeze({ conflict: await readProfile(tx, scope) });
        const saved = await readProfile(tx, scope);
        if (saved.revision !== current.revision + 1 || !sameValues(saved, next)) fail();
        for (const key of NAME_FIELDS) {
            if (current[key] === saved[key]) continue;
            await tx.query(CHANGE_SQL, [scope.tenantId, scope.organisationId, saved.revision, NAME_COLUMNS[key],
                current[key], saved[key], at, context.identity.subjectKey]);
        }
        await audit.writeEvent(audit.createEvent(context, { action: 'organisation.manage', module: 'overview', result: 'succeeded' }));
        return saved;
    });
}

module.exports = { OrganisationProfileError, normaliseOrganisationProfile, organisationProfile, profileFromRow, readProfileNames,
    READ_SQL, INSERT_SQL, UPDATE_SQL, NAMES_SQL, SIGN_UP_NAME_SQL, CHANGE_SQL };
