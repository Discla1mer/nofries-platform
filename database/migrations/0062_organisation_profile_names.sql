-- #922: customers correct their own organisation name and the name and role on
-- their board summary in Settings. These nullable columns on the 0035 profile
-- are a display overlay: when set, they are shown in place of the organisation
-- name from the tenant record and the name and role saved under "Add your
-- details". The 0028 representative details stay unchanged as agreement
-- evidence, and the tenant record keeps the name given at sign-up.
-- The board name and role are set or cleared together. Text is trimmed, has no
-- control characters or angle brackets, and keeps the existing length limits
-- (organisation 200, name 160, role 120).
-- Forward-only, adds nullable columns, rewrites no rows.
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

-- Rollback, while no runtime reads or writes these columns: ALTER TABLE
-- nofries.dashboard_organisation_profiles DROP CONSTRAINT
-- dashboard_organisation_profiles_board_pair, DROP COLUMN display_name,
-- DROP COLUMN board_name, DROP COLUMN board_role, and remove this migration's
-- ledger entry. Names customers entered here are lost; sign-up names remain.
