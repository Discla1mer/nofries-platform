-- #922: customers correct their own organisation name and the name and role on
-- their board summary in Settings. These nullable columns on the 0035 profile
-- are a display overlay: when set, they are shown in place of the organisation
-- name from the tenant record and the name and role saved under "Add your
-- details". The 0028 representative details stay unchanged as agreement
-- evidence, and the tenant record keeps the name given at sign-up.
-- The board name and role are set or cleared together. Text is trimmed, has no
-- control characters or angle brackets, and keeps the existing length limits
-- (organisation 200, name 160, role 120).
-- Forward-only, adds nullable columns and one new table, rewrites no rows.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE nofries.dashboard_organisation_profiles
    ADD COLUMN display_name text CHECK (display_name IS NULL OR (length(display_name) BETWEEN 1 AND 200
        AND btrim(display_name) = display_name AND display_name !~ '[\x01-\x1f\x7f-\x9f<>]')),
    ADD COLUMN board_name text CHECK (board_name IS NULL OR (length(board_name) BETWEEN 1 AND 160
        AND btrim(board_name) = board_name AND board_name !~ '[\x01-\x1f\x7f-\x9f<>]')),
    ADD COLUMN board_role text CHECK (board_role IS NULL OR (length(board_role) BETWEEN 1 AND 120
        AND btrim(board_role) = board_role AND board_role !~ '[\x01-\x1f\x7f-\x9f<>]')),
    ADD CONSTRAINT dashboard_organisation_profiles_board_pair CHECK ((board_name IS NULL) = (board_role IS NULL));
GRANT UPDATE (display_name, board_name, board_role) ON nofries.dashboard_organisation_profiles TO nofries_runtime;

-- Every change to one of these names is kept, insert-only, with who made it and
-- the value before and after, so what a board summary or share link showed can
-- be traced. A null value means "the sign-up value". Staff reset keeps the
-- history with the profile; staff delete removes it with the organisation.
CREATE TABLE nofries.dashboard_organisation_name_changes (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    field text NOT NULL CHECK (field IN ('display_name', 'board_name', 'board_role')),
    previous_value text CHECK (previous_value IS NULL OR length(previous_value) BETWEEN 1 AND 200),
    new_value text CHECK (new_value IS NULL OR length(new_value) BETWEEN 1 AND 200),
    changed_at timestamptz(3) NOT NULL CHECK (isfinite(changed_at)),
    changed_by text NOT NULL CHECK (changed_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    PRIMARY KEY (tenant_id, organisation_id, revision, field),
    CHECK (previous_value IS DISTINCT FROM new_value),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
ALTER TABLE nofries.dashboard_organisation_name_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_organisation_name_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY organisation_name_changes_scope ON nofries.dashboard_organisation_name_changes TO nofries_runtime
    USING (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), ''))
    WITH CHECK (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND changed_by = NULLIF(current_setting('nofries.subject_key', true), ''));
CREATE POLICY organisation_name_changes_account_wipe ON nofries.dashboard_organisation_name_changes
    FOR ALL TO nofries_account_wipe
    USING (tenant_id = NULLIF(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);
REVOKE ALL ON nofries.dashboard_organisation_name_changes FROM PUBLIC, nofries_runtime, nofries_account_wipe;
GRANT SELECT, INSERT ON nofries.dashboard_organisation_name_changes TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_organisation_name_changes TO nofries_account_wipe;

-- Rollback, while no runtime reads or writes these columns: DROP TABLE
-- nofries.dashboard_organisation_name_changes (the change history is lost), ALTER TABLE
-- nofries.dashboard_organisation_profiles DROP CONSTRAINT
-- dashboard_organisation_profiles_board_pair, DROP COLUMN display_name,
-- DROP COLUMN board_name, DROP COLUMN board_role, and remove this migration's
-- ledger entry. Names customers entered here are lost; sign-up names remain.
