'use strict';
const { questions } = require('../../tools/auPrivacyContent');
const { freeze } = require('../../appLifecycle/dashboardRuntimeRecords');

// These facts are confirmed for the specific activity. A turnover band, overseas
// hosting or a sector label alone may not establish any of them. Missing is unknown.
const yesNo = ['yes', 'no'];
const vocabulary = freeze({
    appEntity: yesNo, collectsPersonal: yesNo, overseasDisclosure: yesNo, app8Exception: yesNo,
    holdsPersonal: yesNo, accessRequestForHeldInformation: yesNo, correctionRequiredOrRequested: yesNo
});
const publication = freeze({
    editions: questions.filter(q => q.review).map(q => q.review.edition),
    controls: [], mappings: []
});
module.exports = { publication, vocabulary };
