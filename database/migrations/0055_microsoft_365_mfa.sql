-- Microsoft 365 connection and confirmed MFA registration counts (#1287).
-- A company admin connects its Microsoft Entra directory after admin consent; the
-- directory id is stored only once sign-in has proved it. Each change is a new revision.
-- Readings keep whole-directory counts only: no names, addresses or user ids.
-- The runtime cannot supply acceptance timestamps or actors. Only the scoped wipe can delete.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE nofries.dashboard_m365_connections (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    status text NOT NULL CHECK (status IN ('connected', 'disconnected')),
    directory_id uuid,
    operation_id uuid NOT NULL UNIQUE,
    recorded_by text NOT NULL DEFAULT nullif(current_setting('nofries.subject_key', true), '')
        CHECK (recorded_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY (tenant_id, organisation_id, revision),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CHECK ((status = 'connected') = (directory_id IS NOT NULL))
);
ALTER TABLE nofries.dashboard_m365_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_m365_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY m365_connection_read ON nofries.dashboard_m365_connections FOR SELECT TO nofries_runtime USING (
    tenant_id = nullif(current_setting('nofries.tenant_id', true), '') AND
    organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND
    nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL
);
CREATE POLICY m365_connection_insert ON nofries.dashboard_m365_connections FOR INSERT TO nofries_runtime WITH CHECK (
    tenant_id = nullif(current_setting('nofries.tenant_id', true), '') AND
    organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND
    recorded_by = nullif(current_setting('nofries.subject_key', true), '')
);
CREATE POLICY m365_connection_wipe ON nofries.dashboard_m365_connections FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);
REVOKE ALL ON nofries.dashboard_m365_connections FROM PUBLIC, nofries_runtime, nofries_account_wipe;
GRANT SELECT ON nofries.dashboard_m365_connections TO nofries_runtime;
GRANT INSERT (tenant_id, organisation_id, revision, status, directory_id, operation_id)
    ON nofries.dashboard_m365_connections TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_m365_connections TO nofries_account_wipe;

CREATE TABLE nofries.dashboard_mfa_registration_reads (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    operation_id uuid NOT NULL,
    read_sha256 text NOT NULL CHECK (read_sha256 ~ '^[0-9a-f]{64}$'),
    source text NOT NULL CHECK (source = 'microsoft_graph'),
    accepted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    accepted_by text NOT NULL DEFAULT nullif(current_setting('nofries.subject_key', true), '')
        CHECK (accepted_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    observed_at timestamptz NOT NULL,
    users_total integer NOT NULL CHECK (users_total BETWEEN 0 AND 10000),
    mfa_registered integer NOT NULL CHECK (mfa_registered >= 0),
    mfa_capable integer NOT NULL CHECK (mfa_capable >= 0),
    PRIMARY KEY (tenant_id, organisation_id, operation_id),
    UNIQUE (tenant_id, organisation_id, read_sha256),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CHECK (mfa_registered <= users_total AND mfa_capable <= users_total),
    CHECK (isfinite(observed_at) AND observed_at <= accepted_at)
);
ALTER TABLE nofries.dashboard_mfa_registration_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_mfa_registration_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY mfa_registration_read ON nofries.dashboard_mfa_registration_reads FOR SELECT TO nofries_runtime USING (
    tenant_id = nullif(current_setting('nofries.tenant_id', true), '') AND
    organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND
    nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL
);
CREATE POLICY mfa_registration_insert ON nofries.dashboard_mfa_registration_reads FOR INSERT TO nofries_runtime WITH CHECK (
    tenant_id = nullif(current_setting('nofries.tenant_id', true), '') AND
    organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND
    accepted_by = nullif(current_setting('nofries.subject_key', true), '')
);
CREATE POLICY mfa_registration_wipe ON nofries.dashboard_mfa_registration_reads FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);
REVOKE ALL ON nofries.dashboard_mfa_registration_reads FROM PUBLIC, nofries_runtime, nofries_account_wipe;
GRANT SELECT ON nofries.dashboard_mfa_registration_reads TO nofries_runtime;
GRANT INSERT (tenant_id, organisation_id, operation_id, read_sha256, source, observed_at, users_total, mfa_registered, mfa_capable)
    ON nofries.dashboard_mfa_registration_reads TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_mfa_registration_reads TO nofries_account_wipe;
