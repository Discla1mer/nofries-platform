'use strict';
const { createEssentialEightFrameworkProfile } = require('../../api/shared/assessmentEngine/essentialEightFrameworkProfile');
function fixture() {
    const profile = createEssentialEightFrameworkProfile();
    const profileRef = { profileId: profile.profile.id, profileVersion: profile.profile.version,
        frameworkId: profile.framework.id, frameworkVersion: profile.framework.version,
        catalogueSha256: profile.catalogueSha256, sourceCatalogueSha256: profile.sourceCatalogueSha256 };
    // Deliberately leave every fifth item unanswered so it cannot be mistaken for Unknown.
    const responses = profile.questions.flatMap((q, i) => i % 5 === 4 ? [] :
        [{ itemId: q.id, optionId: ['yes', 'partial', 'no', 'unknown'][i % 5] }]);
    return { profile, result: { profileRef, responses } };
}
module.exports = { fixture };
