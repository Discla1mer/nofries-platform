'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { paidFrameworks } = require('../api/shared/protectedAssets/dashboardRegistry');
const { parseAsset, matchesSelection, packagedAsset } = require('../api/shared/paidRendererAssets');
const { assetPath } = require('../scripts/tests/paid-renderer-browser.cjs');

const generation = 'a'.repeat(64);
function parse(url) {
    const [route, query] = url.slice('/api/dashboard/'.length).split('?');
    return parseAsset(route, query);
}

test.each(paidFrameworks)('fixed renderer URLs bind $label, its generation and its bytes', ref => {
    const url = assetPath(ref, 'questionnaire', generation);
    const asset = parse(url);
    const next = parse(assetPath(ref, 'questionnaire', generation));
    expect(next.nonce).not.toBe(asset.nonce);
    expect(next.fingerprint).not.toBe(asset.fingerprint);
    expect(matchesSelection(next, generation)).toBe(true);
    expect(matchesSelection({ ...asset, nonce: next.nonce }, generation)).toBe(false);
    expect(parse(url.replace(asset.nonce + '.', ''))).toBeNull();
    expect(matchesSelection(asset, generation)).toBe(true);
    expect(matchesSelection(asset, 'b'.repeat(64))).toBe(false);
    expect(matchesSelection({ ...asset, ref: paidFrameworks.find(row => row !== ref) }, generation)).toBe(false);
    expect(matchesSelection({ ...asset, name: 'results' }, generation)).toBe(false);
    expect(url).not.toContain(generation);
    for (const wrong of [url + '&s=0', url.replace('questionnaire.js', 'other.js'),
        url.replace('/assets/', '/assets/../assets/'), url.replace(ref.version, 'other'), url.replace('?v=', '?v=x')]) {
        expect(parse(wrong)).toBeNull();
    }
    const read = jest.spyOn(fs, 'readFileSync').mockReturnValueOnce(Buffer.from('different file'));
    try { expect(packagedAsset(asset)).toBeNull(); }
    finally { read.mockRestore(); }
});

test('each questionnaire serves only the reviewed bytes for its exact tuple', async () => {
    const [nist, iso] = paidFrameworks;
    const nistAsset = parse(assetPath(nist, 'questionnaire', generation));
    const isoAsset = parse(assetPath(iso, 'questionnaire', generation));
    const shared = fs.readFileSync(require.resolve('../api/shared/protectedAssets/paidQuestionnaire.js'));
    const terms = fs.readFileSync(require.resolve('../api/shared/protectedAssets/isoQuestionnaireGlossary.js'));
    for (const [asset, expected, size, sri] of [
        [nistAsset, shared, 34060, 'sha256-X/ZPK8ejHvAxcP5twfsLxVY8V+ehGFDrXaXRj/P8TMY='],
        [isoAsset, Buffer.concat([shared, terms]), 39984, 'sha256-TYso1I3Jx75NMi1r6w0dEx5NkylFT/HeiexXImO9AG8=']
    ]) {
        const response = packagedAsset(asset);
        expect(response.status).toBe(200);
        expect(response.headers['Cache-Control']).toMatch(/private, no-store/);
        const body = Buffer.from(response.body);
        expect(body).toEqual(expected);
        expect(body.length).toBe(size);
        expect('sha256-' + createHash('sha256').update(body).digest('base64')).toBe(sri);
        expect(asset.integrity).toBe(sri);
    }
    expect(parse(assetPath(nist, 'questionnaire', generation).replace(nist.profileId + '/' + nist.version,
        iso.profileId + '/' + iso.version))).toBeNull();
    expect(parse(assetPath(iso, 'questionnaire', generation).replace(iso.profileId + '/' + iso.version,
        nist.profileId + '/' + nist.version))).toBeNull();
    expect(packagedAsset({ ...isoAsset, ref: { ...iso, version: 'other' } })).toBeNull();
    expect(packagedAsset({ ...isoAsset, ref: nist })).toBeNull();
    const { createDashboardService } = require('../api/shared/dashboardService');
    const { admissionFixture } = require('./fixtures/dashboardAdmissionFixture');
    const free = await createDashboardService(admissionFixture().adapters).handleRequest({ method: 'GET' }, 'app.js');
    expect(free.status).toBe(200);
    expect(free.body).not.toContain(terms.toString());
    expect(free.body).not.toContain(shared.toString());
});

test('the host serves the reviewed board reader with the same groups available to Overview', () => {
    const nist = paidFrameworks.find(ref => ref.profileId === 'nf-nist-csf-2-0-core');
    const asset = parse(assetPath(nist, 'results', generation));
    const response = packagedAsset(asset);
    expect(response?.status).toBe(200);
    expect(response.headers['Cache-Control']).toMatch(/no-store/);
    // The only #528 reader change exposes the existing projection to the separately admitted collection.
    // Without it, this is the reader combining #521 and #512's issued ISO outputs (the #521 reader alone was
    // 3e5611cb3f4a23494713b3f118cedc95f951912f4b879cdb072156325b379967), independent of the host registry.
    // #948 L13: the asset now starts with the live category grid and the related NIST outcomes, and the reader
    // hands both over. Removing exactly those additions gives back the reviewed reader, so nothing else changed.
    // The ISO review then added on-screen evidenced figures for clauses 4 to 10 and two notes
    // (before: 5b9e94df9265448df5fd138ce8d1bb36f870edb7e69467ad5bea5601132c2c89). Issued output bytes are unchanged.
    const read = name => require('node:fs').readFileSync(require.resolve('../api/shared/protectedAssets/' + name), 'utf8');
    const prefix = read('paidCategoryGrid.js') + '\n' + read('paidRelatedOutcomes.js') + '\n';
    expect(response.body.startsWith(prefix)).toBe(true);
    const reader = response.body.slice(prefix.length)
        .replace(`    // #948 L13: the packaged results asset carries the live category grid and the
    // related NIST outcomes ahead of this renderer; they are handed over here and
    // kept off the page's globals.
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./paidCategoryGrid'), require('./paidRelatedOutcomes'));
    else {
        root.NoFriesPaidResults = factory(root.NoFriesPaidCategoryGrid, root.NoFriesRelatedOutcomes);
        delete root.NoFriesPaidCategoryGrid;
        delete root.NoFriesRelatedOutcomes;
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (categoryGrid, relatedOutcomes) {`, `    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesPaidResults = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {`)
        .replace(`,
        categoryGrid: categoryGrid && typeof categoryGrid.mount === 'function' ? Object.freeze({ ...categoryGrid, mount(slot, input) {
            // The grid sits in the same container as these results; once it is up, tell them.
            const grid = categoryGrid.mount(slot, input);
            if (grid) mounts.get(slot.parentElement)?.groupsShownAbove?.();
            return grid;
        } }) : null,
        relatedOutcomes: relatedOutcomes && typeof relatedOutcomes.mount === 'function' ? relatedOutcomes : null });`, ' });');
    expect(reader).not.toContain('categoryGrid');
    // #1582 then changed only the page: "Answers as at" with the NZ date in place of the assessment ID,
    // revision and UTC date (issued ISO exports keep that identity line), and ISO's groups are not
    // repeated under the live category grid. #1200 then changed only the on-screen Statement of
    // Applicability: a reason shows only for controls marked not applicable (issued output unchanged).
    // The pin below is the reader after those changes.
    expect(createHash('sha256').update(reader.replace(
        'mount, projectIsoOutput, groups: (record, publication) => project(record, publication).groups', 'mount, projectIsoOutput')).digest('hex'))
        .toBe('395ddad0cbd853c773c0e4da71ad34c6a4b60c472dd4e7fc767a403dc5bec39d');
});

test('the collection screen is a separate pinned script, absent from the free bundle', async () => {
    const { createDashboardService } = require('../api/shared/dashboardService');
    const { admissionFixture } = require('./fixtures/dashboardAdmissionFixture');
    const app = await createDashboardService(admissionFixture().adapters).handleRequest({ method: 'GET' }, 'app.js');
    const collection = packagedAsset(parse(assetPath(paidFrameworks[0], 'collection', generation)));
    expect(app.status).toBe(200); expect(collection.status).toBe(200);
    expect(collection.headers['Cache-Control']).toMatch(/no-store/);
    expect(collection.body).toContain('The start could not be confirmed.');
    expect(app.body).not.toContain('The start could not be confirmed.');
    expect(collection.body).toContain('Check more saved assessments');
    expect(app.body).not.toContain('Check more saved assessments');
    expect(app.body).not.toContain('Last saved draft');
    expect(app.body).not.toContain(collection.body);
});
