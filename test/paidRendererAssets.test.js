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
        [nistAsset, shared, 18216, 'sha256-1e+kBgIHqZ2ax8vSuP/ZMttXuWLh3ftNaHMvTmGu3S4='],
        [isoAsset, Buffer.concat([shared, terms]), 22110, 'sha256-S/h9JEL/Ud85YBGvyBy7iLDYH+Z+kLdNt9oS1XC5yQU=']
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
    const read = name => fs.readFileSync(require.resolve('../api/shared/protectedAssets/' + name), 'utf8');
    expect(response.body).toBe([read('paidCategoryGrid.js'), read('paidRelatedOutcomes.js'), read('paidResults.js')].join('\n'));
    expect('sha256-' + createHash('sha256').update(response.body).digest('base64'))
        .toBe('sha256-hqTWV4lAeMkz7Hu5cRGSLP6udxBT/cHwgL7nkrcxyxc=');
    const browser = {};
    require('node:vm').runInNewContext(response.body, browser);
    expect(typeof browser.NoFriesPaidResults.groups).toBe('function');
    expect(typeof browser.NoFriesPaidResults.projectIsoOutput).toBe('function');
    expect(browser.NoFriesPaidCategoryGrid).toBeUndefined();
    expect(browser.NoFriesRelatedOutcomes).toBeUndefined();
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
