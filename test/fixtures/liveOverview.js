'use strict';

const { createNcscQuestionnaireMetadataV2 } = require('../../api/shared/ncscQuestionnaireMetadata');
const { NCSC_V2_CONTEXT } = require('../../api/shared/assessmentEngine/ncscProfileSet');
const { projectNcscDetail } = require('../../api/shared/ncscAssessmentService');
const { makeVersion } = require('../../api/shared/assessmentLifecycle/postgresNcscAssessmentStore');
const { ncscFixture, createCommand, saveCommand, submitCommand, SUBJECT } = require('./ncscAssessmentFixture');

function liveOverviewFixture() {
    const metadata = createNcscQuestionnaireMetadataV2();
    const at = '2026-12-01T10:00:00.000Z';
    const tenant = ncscFixture({ now: at, organisationId: 'fictional-office' });
    const responses = metadata.questions.map((question, index) => ({
        itemId: question.id, optionId: question.responseOptionIds.includes('mfa_key') ? 'mfa_key' :
            ['no', 'partly', 'yes', 'unknown'][index % 4], rationale: null
    }));
    function record(id, rows, submitted) {
        let version = null;
        const commands = [createCommand(id), saveCommand(id, 0, 'save-' + id, rows)];
        if (submitted) commands.push(submitCommand(id));
        for (const command of commands) {
            const intent = { ...tenant.scope, actorSubjectKey: SUBJECT, assessmentId: id, action: command.action,
                expectedRevision: command.expectedRevision, payload: command.payload };
            version = makeVersion(intent, command.idempotencyKey, version, tenant.state.tenantAggregate, at, NCSC_V2_CONTEXT);
        }
        return projectNcscDetail(version);
    }
    function withProfile(build) {
        const previousProfile = process.env.NOFRIES_NCSC_PROFILE_V2;
        try {
            process.env.NOFRIES_NCSC_PROFILE_V2 = 'true';
            return build();
        } finally {
            if (previousProfile === undefined) delete process.env.NOFRIES_NCSC_PROFILE_V2;
            else process.env.NOFRIES_NCSC_PROFILE_V2 = previousProfile;
        }
    }
    return withProfile(() => ({ metadata, organisationId: tenant.scope.organisationId, responses,
        draft: record('draft', responses.slice(0, 1), false), submitted: record('submitted', responses, true),
        // A further sealed record with the given answers, for live-update tests.
        sealed: (id, rows) => withProfile(() => record(id, rows, true)) }));
}
module.exports = { liveOverviewFixture };
