'use strict';

const { createImprovementPlan } = require('../../api/shared/improvementPlan/improvementPlanDomain');
const { projectImprovementActionList } = require('../../api/shared/improvementPlan/improvementActionListProjection');
const { projectImprovementActionPlanPresentation } = require('../../api/shared/improvementPlan/improvementActionPlanPresentation');
const { validate } = require('../../api/shared/protectedAssets/improvementActionPlanView');
const { acceptedRegistry } = require('../../api/shared/assessmentLifecycle/ncscAssessmentSubmission');
const { input } = require('./ncscAcceptedEvaluation.json');

const owner = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const file = 'ev-11111111-1111-4111-8111-111111111111';
const at = '2027-03-01T11:30:00.000Z';
const sample = [
    { title: 'Test the recovery of a backup', ownerLabel: 'Recovery lead', reference: file,
        lastReviewedAt: '2027-04-03T12:05:00.000Z', nextReviewDate: '2027-04-04' },
    { title: 'Check access for former staff', reference: 'Offboarding register, entry 12', nextReviewDate: '2027-04-03' }
];

function plan(rows = sample) {
    const scope = { tenantId: 'synthetic-tenant', organisationId: input.organisationId, planId: 'synthetic-plan' };
    const retained = createImprovementPlan({ ...scope, actorSubjectKey: owner, createdAt: at }, input, { registry: acceptedRegistry });
    const model = JSON.parse(JSON.stringify(projectImprovementActionPlanPresentation(projectImprovementActionList(retained, {
        scope, asOf: '2027-04-03T12:00:00.000Z', filters: { status: 'all', owner: 'all', overdueOnly: false }
    }))));
    model.actions = model.actions.slice(0, rows.length);
    for (const [index, row] of rows.entries()) {
        const action = model.actions[index];
        action.rationale.suggestedAction = row.title;
        if (row.open) continue;
        action.status = 'completed';
        action.labels.status = 'Completed';
        action.completion = { at, note: 'Recorded in this fixture.' };
        if (row.nextReviewDate) action.completion.nextReviewDate = row.nextReviewDate;
        if (row.lastReviewedAt) Object.assign(action.completion, { lastReviewedAt: row.lastReviewedAt, lastReviewNote: 'Reviewed.' });
        if (row.subject) action.ownerSubjectKey = owner;
        if (row.ownerLabel) Object.assign(action, { dueDate: '2027-03-02', ownerLabel: row.ownerLabel });
        if (row.subject || row.ownerLabel) action.labels.owner = 'Assigned (eligibility not checked)';
        Object.assign(action.evidence, { completionReference: row.reference ?? null, completionVerification: 'not_verified' });
    }
    const counts = { total: rows.length, unassigned: rows.filter(row => !row.subject && !row.ownerLabel).length, overdue: 0,
        byStatus: { open: rows.filter(row => row.open).length, in_progress: 0, blocked: 0, completed: rows.filter(row => !row.open).length } };
    model.counts = { all: counts, visible: counts };
    return validate(model);
}

module.exports = { plan, file, sample };
