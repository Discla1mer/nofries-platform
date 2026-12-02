'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The protected response and both documents' integrity pins cover these same bytes.
function protectedDashboardApplication() {
    const sources = ['protectedAssets/dashboardRegistry.js', 'protectedAssets/dashboardShell.js',
        'protectedAssets/ncscAssessmentClient.js', 'reporting/questionnaireAnswerPack.js',
        'protectedAssets/ncscQuestionnaire.js', 'protectedAssets/assessmentExplanation.js',
        'protectedAssets/organisationPicture.js', 'protectedAssets/improvementActionPlanView.js',
        'protectedAssets/improvementActionPlanClient.js'];
    return sources.map(file => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n');
}
module.exports = { protectedDashboardApplication };
