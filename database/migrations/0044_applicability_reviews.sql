-- 0044: #1008 review of not applicable answers. An authorised editor approves
-- or rejects a Not applicable answer on a submitted NCSC assessment. Each row
-- names the answer's stored reason by its record digest, so a changed reason
-- needs a new decision. A row is written once and never changed; the latest
-- row for an answer is its current review and earlier rows are its history.
-- Runtime reads and inserts inside the selected tenant and organisation, as the
-- signed-in subject, like 0041 and 0042. Staff reset and delete remove the rows
-- (account wipe role, 0025).
-- The app's account wipe lists this table, so the migration is applied before
-- that code is released. Forward-only. Rollback, while no released code writes
-- the table: first release code without it in the wipe table list, then DROP
-- TABLE nofries.dashboard_applicability_reviews (policies, trigger and grants go
-- with it), DROP FUNCTION nofries.guard_applicability_review(), and remove the
-- ledger entry. Assessments and scores are unaffected.
DO $precheck$
BEGIN
    IF to_regclass('nofries.dashboard_applicability_reviews') IS NOT NULL THEN
        RAISE EXCEPTION 'applicability_reviews_already_exists';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_runtime')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_account_wipe')
        OR to_regclass('nofries.dashboard_organisations') IS NULL THEN
        RAISE EXCEPTION 'applicability_reviews_precondition';
    END IF;
END
$precheck$;

CREATE TABLE nofries.dashboard_applicability_reviews (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    module_id text NOT NULL CHECK (module_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
    assessment_id text NOT NULL CHECK (assessment_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'),
    item_id text NOT NULL CHECK (item_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'),
    rationale_sha256 text NOT NULL CHECK (rationale_sha256 ~ '^[a-f0-9]{64}$'),
    decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
    decided_at timestamptz(3) NOT NULL CHECK (isfinite(decided_at)),
    decided_by text NOT NULL CHECK (decided_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    PRIMARY KEY (tenant_id, organisation_id, module_id, assessment_id, item_id, decided_at),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
-- Bounds the daily decision count per organisation (application rate limit).
CREATE INDEX dashboard_applicability_reviews_recent
    ON nofries.dashboard_applicability_reviews (tenant_id, organisation_id, decided_at);

-- Insert-only, stamped with the current time.
CREATE FUNCTION nofries.guard_applicability_review() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $guard$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'applicability_review_invalid';
    END IF;
    IF NOT (NEW.decided_at >= date_trunc('milliseconds', transaction_timestamp())
        AND NEW.decided_at <= clock_timestamp()) IS TRUE THEN
        RAISE EXCEPTION 'applicability_review_invalid';
    END IF;
    RETURN NEW;
END
$guard$;
CREATE TRIGGER guard_applicability_review BEFORE INSERT OR UPDATE ON nofries.dashboard_applicability_reviews
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_applicability_review();

ALTER TABLE nofries.dashboard_applicability_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_applicability_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_applicability_reviews_organisation_read ON nofries.dashboard_applicability_reviews
    FOR SELECT TO nofries_runtime
    USING (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), ''));
CREATE POLICY dashboard_applicability_reviews_organisation_insert ON nofries.dashboard_applicability_reviews
    FOR INSERT TO nofries_runtime
    WITH CHECK (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND decided_by = NULLIF(current_setting('nofries.subject_key', true), ''));
CREATE POLICY dashboard_applicability_reviews_account_wipe ON nofries.dashboard_applicability_reviews
    FOR ALL TO nofries_account_wipe
    USING (tenant_id = NULLIF(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_applicability_reviews FROM PUBLIC, nofries_runtime, nofries_account_wipe;
REVOKE ALL ON FUNCTION nofries.guard_applicability_review() FROM PUBLIC, nofries_runtime;
GRANT SELECT, INSERT ON nofries.dashboard_applicability_reviews TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_applicability_reviews TO nofries_account_wipe;
