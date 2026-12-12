-- #632: one history per organisation and answer-pack row. A review is a
-- draft, never evidence or a change to the submitted assessment.
-- Install before enabling the reader. No existing row is rewritten.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE nofries.dashboard_reviewed_answers (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    item_id text NOT NULL CHECK (item_id ~ '^[a-z][a-z0-9-]{0,63}$'),
    version integer NOT NULL CHECK (version > 0),
    wording_version integer CHECK (wording_version BETWEEN 1 AND version - 1),
    assessment_id text NOT NULL,
    revision integer NOT NULL,
    revision_sha256 text NOT NULL,
    submitted_at timestamptz(3) NOT NULL CHECK (isfinite(submitted_at)),
    source_question_id text NOT NULL CHECK (source_question_id ~ '^[A-Za-z0-9._:-]{1,120}$'),
    question text NOT NULL CHECK (length(question) BETWEEN 1 AND 500),
    original_answer text NOT NULL CHECK (length(original_answer) BETWEEN 1 AND 500),
    source_status text NOT NULL CHECK (source_status ~ '^[a-z_]{1,32}$'),
    follow_up text CHECK (length(follow_up) BETWEEN 1 AND 500),
    answer text NOT NULL CHECK (length(answer) BETWEEN 1 AND 1000 AND btrim(answer) <> ''
        AND answer !~ '[\x01-\x08\x0b-\x1f\x7f-\x9f]'),
    reviewed_at timestamptz(3) NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(reviewed_at)),
    reviewed_by text NOT NULL CHECK (reviewed_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    PRIMARY KEY (tenant_id, organisation_id, item_id, version),
    FOREIGN KEY (tenant_id, organisation_id, item_id, wording_version)
        REFERENCES nofries.dashboard_reviewed_answers (tenant_id, organisation_id, item_id, version),
    -- Account reset and deletion remove the source revisions. Remove these
    -- children at the same time, including with an older application build.
    FOREIGN KEY (tenant_id, organisation_id, assessment_id, revision, revision_sha256)
        REFERENCES nofries.dashboard_ncsc_assessment_revisions
            (tenant_id, organisation_id, assessment_id, revision, payload_sha256)
        ON UPDATE RESTRICT ON DELETE CASCADE
);
CREATE INDEX dashboard_reviewed_answers_source ON nofries.dashboard_reviewed_answers
    (tenant_id, organisation_id, assessment_id, revision, revision_sha256);
CREATE INDEX dashboard_reviewed_answers_recent ON nofries.dashboard_reviewed_answers
    (tenant_id, organisation_id, reviewed_at);

ALTER TABLE nofries.dashboard_reviewed_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_reviewed_answers FORCE ROW LEVEL SECURITY;
CREATE POLICY reviewed_answers_scope ON nofries.dashboard_reviewed_answers TO nofries_runtime
    USING (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), ''))
    WITH CHECK (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND reviewed_by = NULLIF(current_setting('nofries.subject_key', true), ''));
REVOKE ALL ON nofries.dashboard_reviewed_answers FROM PUBLIC, nofries_runtime;
GRANT SELECT, INSERT (tenant_id, organisation_id, item_id, version, wording_version, assessment_id,
    revision, revision_sha256, submitted_at, source_question_id, question, original_answer,
    source_status, follow_up, answer, reviewed_by) ON nofries.dashboard_reviewed_answers TO nofries_runtime;

-- Roll back the application first. Retain this table to keep review history.
-- Dropping it and removing the migration ledger entry would lose all drafts.
