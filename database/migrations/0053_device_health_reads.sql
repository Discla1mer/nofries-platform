-- Confirmed device-health aggregates from Datto RMM for managed organisations (#1286).
-- One row per accepted read. Only counts are stored: no device names, identifiers, site ids or provider text.
-- The runtime cannot supply the acceptance timestamp or actor. Only the scoped wipe can delete.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE nofries.dashboard_device_health_reads (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    operation_id uuid NOT NULL,
    read_sha256 text NOT NULL CHECK (read_sha256 ~ '^[0-9a-f]{64}$'),
    source text NOT NULL CHECK (source = 'datto_rmm'),
    accepted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    accepted_by text NOT NULL DEFAULT nullif(current_setting('nofries.subject_key', true), '')
        CHECK (accepted_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    observed_at timestamptz NOT NULL,
    devices_total integer NOT NULL CHECK (devices_total BETWEEN 0 AND 2500),
    patch_current integer NOT NULL CHECK (patch_current >= 0),
    patch_attention integer NOT NULL CHECK (patch_attention >= 0),
    patch_unknown integer NOT NULL CHECK (patch_unknown >= 0),
    antivirus_current integer NOT NULL CHECK (antivirus_current >= 0),
    antivirus_attention integer NOT NULL CHECK (antivirus_attention >= 0),
    antivirus_unknown integer NOT NULL CHECK (antivirus_unknown >= 0),
    PRIMARY KEY (tenant_id, organisation_id, operation_id),
    UNIQUE (tenant_id, organisation_id, read_sha256),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CHECK (patch_current + patch_attention + patch_unknown = devices_total),
    CHECK (antivirus_current + antivirus_attention + antivirus_unknown = devices_total),
    CHECK (isfinite(observed_at) AND observed_at <= accepted_at)
);
ALTER TABLE nofries.dashboard_device_health_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_device_health_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY device_health_read ON nofries.dashboard_device_health_reads FOR SELECT TO nofries_runtime USING (
    tenant_id = nullif(current_setting('nofries.tenant_id', true), '') AND
    organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND
    nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL
);
CREATE POLICY device_health_insert ON nofries.dashboard_device_health_reads FOR INSERT TO nofries_runtime WITH CHECK (
    tenant_id = nullif(current_setting('nofries.tenant_id', true), '') AND
    organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND
    accepted_by = nullif(current_setting('nofries.subject_key', true), '')
);
CREATE POLICY device_health_wipe ON nofries.dashboard_device_health_reads FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);
REVOKE ALL ON nofries.dashboard_device_health_reads FROM PUBLIC, nofries_runtime, nofries_account_wipe;
GRANT SELECT ON nofries.dashboard_device_health_reads TO nofries_runtime;
GRANT INSERT (tenant_id, organisation_id, operation_id, read_sha256, source, observed_at, devices_total,
    patch_current, patch_attention, patch_unknown, antivirus_current, antivirus_attention, antivirus_unknown)
    ON nofries.dashboard_device_health_reads TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_device_health_reads TO nofries_account_wipe;
