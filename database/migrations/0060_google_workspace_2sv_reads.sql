-- Google Workspace 2-Step Verification counts (#1438) share the MFA readings table from 0055.
-- A reading keeps whole-domain counts from the Admin SDK Reports API only: no names, addresses or ids.
-- No Google token or customer id is stored; each refresh is a new sign-in by a company admin.
-- Google readings also carry how many accounts have 2-Step Verification enforced by policy.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE nofries.dashboard_mfa_registration_reads
    ADD COLUMN mfa_enforced integer CHECK (mfa_enforced >= 0),
    DROP CONSTRAINT dashboard_mfa_registration_reads_source_check,
    ADD CONSTRAINT dashboard_mfa_registration_reads_source_check CHECK (source IN ('microsoft_graph', 'google_workspace')),
    ADD CONSTRAINT dashboard_mfa_registration_reads_enforced_check CHECK (
        (source = 'google_workspace') = (mfa_enforced IS NOT NULL) AND (mfa_enforced IS NULL OR mfa_enforced <= users_total));
GRANT INSERT (mfa_enforced) ON nofries.dashboard_mfa_registration_reads TO nofries_runtime;
