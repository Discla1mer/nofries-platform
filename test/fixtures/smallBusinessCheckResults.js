'use strict';
const { createAiUseFrameworkProfile } = require('../../api/shared/assessmentEngine/aiUseFrameworkProfile');
const { createItOptimisationFrameworkProfile } = require('../../api/shared/assessmentEngine/itOptimisationFrameworkProfile');
const profiles = { ai: createAiUseFrameworkProfile, it: createItOptimisationFrameworkProfile };
function fixture(kind) {
    const profile = profiles[kind]();
    const profileRef = { profileId: profile.profile.id, profileVersion: profile.profile.version,
        frameworkId: profile.framework.id, frameworkVersion: profile.framework.version,
        catalogueSha256: profile.catalogueSha256, sourceCatalogueSha256: profile.sourceCatalogueSha256 };
    const options = ['yes', 'partial', 'no', 'unknown', null];
    const responses = profile.questions.flatMap((q, i) => options[i % 5] ? [{ itemId: q.id, optionId: options[i % 5] }] : []);
    return { profile, result: { profileRef, responses } };
}
module.exports = { fixture };
