'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The protected response and both documents' integrity pins cover these same bytes.
function protectedDashboardApplication() {
    const sources = ['protectedAssets/dashboardRegistry.js', 'protectedAssets/dashboardShell.js',
        'protectedAssets/ncscAssessmentClient.js', 'reporting/questionnaireAnswerPack.js',
        'protectedAssets/checkHeadlines.js', 'protectedAssets/ncscQuestionnaire.js', 'protectedAssets/assessmentExplanation.js',
        // #948 L13: the live category panel and Changes timeline, used by the
        // organisation picture only while liveAssessmentAvailable is true.
        'protectedAssets/liveCategoryEdits.js', 'protectedAssets/liveCategoryPanel.js', 'protectedAssets/ncscChanges.js',
        // #1008: the Not applicable review, used only while naReviewAvailable is true.
        'protectedAssets/naReviewPanel.js',
        'protectedAssets/organisationPicture.js', 'protectedAssets/improvementActionPlanView.js',
        'protectedAssets/improvementActionPlanClient.js',
        // #1084: the Evidence and Board Reports pages, used only while those modules are ready.
        'protectedAssets/evidenceRegister.js', 'protectedAssets/adminReportPreview.js', 'protectedAssets/accessReview.js', 'protectedAssets/deviceHealthCard.js', 'protectedAssets/microsoft365Card.js', 'protectedAssets/googleWorkspaceCard.js', 'protectedAssets/boardReports.js',
        // #1082, #1083: the free AI use check and IT review, used only while those modules are ready.
        'tools/aiUseCheckContent.js', 'protectedAssets/aiUseCheck.js', 'protectedAssets/aiToolRegister.js',
        'supplierReview/record.js', 'protectedAssets/supplierReviewRegister.js',
        // #1056: Your requirements, used only while that paid module is ready.
        'ownRequirements/parseRequirements.js', 'ownRequirements/requirementsReviewReport.js', 'ownRequirements/questionnaireWorkbook.js', 'ownRequirements/questionnaireSources.js', 'ownRequirements/questionnaire.js', 'protectedAssets/ownRequirementsRegister.js', 'protectedAssets/obligationReview.js', 'healthPack/proofPack.js', 'protectedAssets/healthProofPackPanel.js', 'protectedAssets/healthSupplierRequestPanel.js', 'protectedAssets/apiKeysPanel.js', 'protectedAssets/webhooksPanel.js',
        'tools/itReviewContent.js', 'protectedAssets/itReview.js', 'protectedAssets/assetInventory.js',
        'tools/essentialEightMl1Content.js', 'protectedAssets/essentialEightCheck.js',
        'tools/nzPrivacyContent.js', 'protectedAssets/nzPrivacy.js', 'protectedAssets/nzPrivacyRegisters.js',
        'tools/auPrivacyContent.js', 'protectedAssets/auPrivacyCheck.js', 'protectedAssets/readinessAnswerForms.js'];
    return sources.map(file => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n');
}
module.exports = { protectedDashboardApplication };
