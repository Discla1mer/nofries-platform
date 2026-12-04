-- 0041: #948 live assessment. When a customer changes answers on a submitted
-- assessment, the server seals a new assessment with the changed answers and
-- records here that it supersedes the previous one. The chain of successions
-- is the organisation's answer history for that module; its head (the
-- assessment nothing supersedes) is the current view.
-- A row is written once, in the same transaction that seals the new
-- assessment, and never changed. Each assessment supersedes at most one other
-- and is superseded by at most one, so a chain cannot fork.
-- Runtime reads and inserts inside the selected tenant and organisation, as
-- the signed-in subject, like the 0037 share links. Staff reset and delete
-- remove the rows (account wipe role, 0025).
-- The app's account wipe lists this table, so the migration is applied before
-- that code is released. Forward-only. Rollback, while no released code writes
-- the table: first release code without it in the wipe table list, then DROP
-- TABLE nofries.dashboard_assessment_successions (policies, trigger and grants go
-- with it), DROP FUNCTION nofries.guard_assessment_succession(), and remove the
-- ledger entry. Sealed assessments are unaffected; they become separate entries
-- in the assessment list again.
DO $precheck$
BEGIN
    IF to_regclass('nofries.dashboard_assessment_successions') IS NOT NULL THEN
        RAISE EXCEPTION 'assessment_successions_already_exists';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_runtime')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_account_wipe')
        OR to_regclass('nofries.dashboard_organisations') IS NULL THEN
        RAISE EXCEPTION 'assessment_successions_precondition';
    END IF;
END
$precheck$;

CREATE TABLE nofries.dashboard_assessment_successions (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    module_id text NOT NULL CHECK (module_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
    assessment_id text NOT NULL CHECK (assessment_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'),
    supersedes_assessment_id text NOT NULL CHECK (supersedes_assessment_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'),
    recorded_at timestamptz(3) NOT NULL CHECK (isfinite(recorded_at)),
    recorded_by text NOT NULL CHECK (recorded_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    PRIMARY KEY (tenant_id, organisation_id, module_id, assessment_id),
    UNIQUE (tenant_id, organisation_id, module_id, supersedes_assessment_id),
    CHECK (assessment_id <> supersedes_assessment_id),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
-- Bounds the daily amendment count per organisation (application rate limit).
CREATE INDEX dashboard_assessment_successions_recent
    ON nofries.dashboard_assessment_successions (tenant_id, organisation_id, recorded_at);

-- Insert-only, stamped with the current time. The new assessment must not
-- already be superseded by anything, so a row can never close a cycle; a
-- per-chain advisory lock makes that check hold under concurrent inserts.
CREATE FUNCTION nofries.guard_assessment_succession() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $guard$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'assessment_succession_invalid';
    END IF;
    -- The cycle check below needs each statement's fresh snapshot (READ
    -- COMMITTED). SERIALIZABLE is also safe; REPEATABLE READ is refused.
    IF pg_catalog.current_setting('transaction_isolation') = 'repeatable read' THEN
        RAISE EXCEPTION 'assessment_succession_isolation';
    END IF;
    IF NOT (NEW.recorded_at >= date_trunc('milliseconds', transaction_timestamp())
        AND NEW.recorded_at <= clock_timestamp()) IS TRUE THEN
        RAISE EXCEPTION 'assessment_succession_invalid';
    END IF;
    -- Serialise links within one chain scope, so two concurrent inserts cannot
    -- each miss the other's opposing row and close a cycle together. Under READ
    -- COMMITTED the check below then sees the committed winner.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
        'nofries:assessment-succession:' || NEW.tenant_id || '/' || NEW.organisation_id || '/' || NEW.module_id, 0));
    IF EXISTS (SELECT 1 FROM nofries.dashboard_assessment_successions s
        WHERE s.tenant_id = NEW.tenant_id AND s.organisation_id = NEW.organisation_id
            AND s.module_id = NEW.module_id AND s.supersedes_assessment_id = NEW.assessment_id) THEN
        RAISE EXCEPTION 'assessment_succession_invalid';
    END IF;
    RETURN NEW;
END
$guard$;
CREATE TRIGGER guard_assessment_succession BEFORE INSERT OR UPDATE ON nofries.dashboard_assessment_successions
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_assessment_succession();

ALTER TABLE nofries.dashboard_assessment_successions ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_assessment_successions FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_assessment_successions_organisation_read ON nofries.dashboard_assessment_successions
    FOR SELECT TO nofries_runtime
    USING (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), ''));
CREATE POLICY dashboard_assessment_successions_organisation_insert ON nofries.dashboard_assessment_successions
    FOR INSERT TO nofries_runtime
    WITH CHECK (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND recorded_by = NULLIF(current_setting('nofries.subject_key', true), ''));
CREATE POLICY dashboard_assessment_successions_account_wipe ON nofries.dashboard_assessment_successions
    FOR ALL TO nofries_account_wipe
    USING (tenant_id = NULLIF(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_assessment_successions FROM PUBLIC, nofries_runtime, nofries_account_wipe;
REVOKE ALL ON FUNCTION nofries.guard_assessment_succession() FROM PUBLIC, nofries_runtime;
GRANT SELECT, INSERT ON nofries.dashboard_assessment_successions TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_assessment_successions TO nofries_account_wipe;
