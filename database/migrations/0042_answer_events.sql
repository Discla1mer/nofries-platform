-- 0042: #948 live assessment, answer age. Records when an answer was last
-- changed (by an amendment, 0041) or confirmed as still true without a change,
-- per organisation, module and question. The dashboard uses the newest event
-- per question to show "Check this still holds" for answers older than a year.
-- A row is written once and never changed: 'changed' in the same transaction
-- that seals the amended assessment, 'confirmed' when the customer confirms a
-- category. Each row names the current assessment it was written against, so
-- events from an abandoned chain are not applied to another.
-- Runtime reads and inserts inside the selected tenant and organisation, as the
-- signed-in subject, like 0041. Staff reset and delete remove the rows (account
-- wipe role, 0025).
-- The app's account wipe lists this table, so the migration is applied before
-- that code is released. Forward-only. Rollback, while no released code writes
-- the table: first release code without it in the wipe table list, then DROP
-- TABLE nofries.dashboard_answer_events (policies, trigger and grants go with
-- it), DROP FUNCTION nofries.guard_answer_event(), and remove the ledger entry.
-- Assessments are unaffected; answer age falls back to the chain's first seal.
DO $precheck$
BEGIN
    IF to_regclass('nofries.dashboard_answer_events') IS NOT NULL THEN
        RAISE EXCEPTION 'answer_events_already_exists';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_runtime')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_account_wipe')
        OR to_regclass('nofries.dashboard_organisations') IS NULL
        OR to_regclass('nofries.dashboard_assessment_successions') IS NULL THEN
        RAISE EXCEPTION 'answer_events_precondition';
    END IF;
END
$precheck$;

CREATE TABLE nofries.dashboard_answer_events (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    module_id text NOT NULL CHECK (module_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
    item_id text NOT NULL CHECK (item_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'),
    kind text NOT NULL CHECK (kind IN ('changed', 'confirmed')),
    assessment_id text NOT NULL CHECK (assessment_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'),
    occurred_at timestamptz(3) NOT NULL CHECK (isfinite(occurred_at)),
    recorded_by text NOT NULL CHECK (recorded_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    PRIMARY KEY (tenant_id, organisation_id, module_id, item_id, assessment_id, kind, occurred_at),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
-- Bounds the daily confirmation count per organisation (application rate limit).
CREATE INDEX dashboard_answer_events_recent
    ON nofries.dashboard_answer_events (tenant_id, organisation_id, kind, occurred_at);

-- Insert-only, stamped with the current time.
CREATE FUNCTION nofries.guard_answer_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $guard$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'answer_event_invalid';
    END IF;
    IF NOT (NEW.occurred_at >= date_trunc('milliseconds', transaction_timestamp())
        AND NEW.occurred_at <= clock_timestamp()) IS TRUE THEN
        RAISE EXCEPTION 'answer_event_invalid';
    END IF;
    RETURN NEW;
END
$guard$;
CREATE TRIGGER guard_answer_event BEFORE INSERT OR UPDATE ON nofries.dashboard_answer_events
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_answer_event();

ALTER TABLE nofries.dashboard_answer_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_answer_events FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_answer_events_organisation_read ON nofries.dashboard_answer_events
    FOR SELECT TO nofries_runtime
    USING (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), ''));
CREATE POLICY dashboard_answer_events_organisation_insert ON nofries.dashboard_answer_events
    FOR INSERT TO nofries_runtime
    WITH CHECK (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND recorded_by = NULLIF(current_setting('nofries.subject_key', true), ''));
CREATE POLICY dashboard_answer_events_account_wipe ON nofries.dashboard_answer_events
    FOR ALL TO nofries_account_wipe
    USING (tenant_id = NULLIF(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_answer_events FROM PUBLIC, nofries_runtime, nofries_account_wipe;
REVOKE ALL ON FUNCTION nofries.guard_answer_event() FROM PUBLIC, nofries_runtime;
GRANT SELECT, INSERT ON nofries.dashboard_answer_events TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_answer_events TO nofries_account_wipe;
