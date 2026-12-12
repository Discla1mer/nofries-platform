'use strict';

const { createObligationCatalogue } = require('./catalogue');
const { fields } = require('./applicability');
const { freeze } = require('../appLifecycle/dashboardRuntimeRecords');
const nz = require('../tools/nzPrivacyContent');
const au = require('../tools/auPrivacyContent');

// An edge identifies a related question, never an answer or an equivalence.
// The privacy tools save answers by question ID without a publication date.
// These versions pin the review guides used for the comparison.
const requests = { id: 'nz.privacy.review.requests', version: '1' };
const oaic = 'https://www.oaic.gov.au/privacy/australian-privacy-principles/australian-privacy-principles-guidelines/';
const references = freeze([
    { control: { frameworkId: 'nz_privacy', frameworkVersion: '1', controlId: 'ipp6' },
        label: 'NZ Privacy Act 2020 · IPP 6', url: 'https://www.privacy.org.nz/privacy-principles/6/',
        check: 'Check identity, the search and any grounds for withholding information.' },
    { control: { frameworkId: 'nz_privacy', frameworkVersion: '1', controlId: 'ipp7' },
        label: 'NZ Privacy Act 2020 · IPP 7', url: 'https://www.privacy.org.nz/privacy-principles/7/',
        check: 'Check how a person can attach a statement if you decline a correction.' },
    { control: { frameworkId: 'au_privacy', frameworkVersion: '2026-12-09.1', controlId: 'app12' },
        label: 'AU Privacy Act 1988 · APP 12 · OAIC v1.1', url: oaic + 'chapter-12-app-12-access-to-personal-information',
        check: 'For an access request, check the format, timing and any refusal notice.' },
    { control: { frameworkId: 'au_privacy', frameworkVersion: '2026-12-09.1', controlId: 'app13' },
        label: 'AU Privacy Act 1988 · APP 13 · OAIC v1.1', url: oaic + 'chapter-13-app-13-correction-of-personal-information',
        check: 'For a correction, check whether earlier recipients need to be told.' }
]);

function commonControls(editions) {
    const controls = references.map(row => row.control);
    const catalogue = createObligationCatalogue({ editions, controls,
        mappings: controls.map(control => ({ obligation: requests, control })) }, fields);
    const guides = freeze([requests].map(pin => {
        const related = catalogue.controlsFor(pin).map(control => {
            const { frameworkId, frameworkVersion, controlId } = control;
            const source = frameworkId === 'nz_privacy' ? nz : au;
            const question = source.questions.find(row => row.id === controlId);
            const edition = source === nz ? catalogue.edition(pin) : question?.review?.edition;
            const ref = references.find(row => row.control.frameworkId === frameworkId &&
                row.control.frameworkVersion === frameworkVersion && row.control.controlId === controlId);
            if (!question || !ref || edition?.version !== frameworkVersion || edition.publication !== 'published' ||
                (source === nz ? question.source !== ref.url : edition.id !== 'au.privacy.' + controlId)) {
                throw new TypeError('Invalid common control reference');
            }
            return ref;
        });
        return { ...pin, related };
    }));
    return { catalogue, guides };
}
module.exports = { commonControls };
