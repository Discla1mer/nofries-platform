-- Confirmed admin CSV aggregates (#1284). Each row is one accepted report.
-- The digest covers the canonical aggregate fields. Raw input and filenames have no storage column.
-- The runtime cannot supply the acceptance timestamp or actor. Only the scoped wipe can delete.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE nofries.dashboard_admin_report_imports (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    operation_id uuid NOT NULL,
    report_sha256 text NOT NULL CHECK (report_sha256 ~ '^[0-9a-f]{64}$'),
    accepted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    accepted_by text NOT NULL DEFAULT nullif(current_setting('nofries.subject_key', true), '')
        CHECK (accepted_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    mfa_registered integer,
    mfa_total integer,
    mfa_observed_at timestamptz,
    devices_managed integer,
    devices_total integer,
    devices_observed_at timestamptz,
    PRIMARY KEY (tenant_id, organisation_id, operation_id),
    UNIQUE (tenant_id, organisation_id, report_sha256),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CHECK (num_nonnulls(mfa_registered, mfa_total, mfa_observed_at) IN (0, 3)),
    CHECK (num_nonnulls(devices_managed, devices_total, devices_observed_at) IN (0, 3)),
    CHECK (mfa_total IS NOT NULL OR devices_total IS NOT NULL),
    CHECK (mfa_registered BETWEEN 0 AND mfa_total AND mfa_total <= 99999999),
    CHECK (devices_managed BETWEEN 0 AND devices_total AND devices_total <= 99999999),
    CHECK (isfinite(mfa_observed_at) AND mfa_observed_at <= accepted_at),
    CHECK (isfinite(devices_observed_at) AND devices_observed_at <= accepted_at)
);
ALTER TABLE nofries.dashboard_admin_report_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_admin_report_imports FORCE ROW LEVEL SECURITY;
CREATE POLICY admin_report_read ON nofries.dashboard_admin_report_imports FOR SELECT TO nofries_runtime USING (
    tenant_id = nullif(current_setting('nofries.tenant_id', true), '') AND
    organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND
    nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL
);
CREATE POLICY admin_report_insert ON nofries.dashboard_admin_report_imports FOR INSERT TO nofries_runtime WITH CHECK (
    tenant_id = nullif(current_setting('nofries.tenant_id', true), '') AND
    organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND
    accepted_by = nullif(current_setting('nofries.subject_key', true), '')
);
CREATE POLICY admin_report_wipe ON nofries.dashboard_admin_report_imports FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);
REVOKE ALL ON nofries.dashboard_admin_report_imports FROM PUBLIC, nofries_runtime, nofries_account_wipe;
GRANT SELECT ON nofries.dashboard_admin_report_imports TO nofries_runtime;
GRANT INSERT (tenant_id, organisation_id, operation_id, report_sha256, mfa_registered, mfa_total, mfa_observed_at,
    devices_managed, devices_total, devices_observed_at) ON nofries.dashboard_admin_report_imports TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_admin_report_imports TO nofries_account_wipe;
