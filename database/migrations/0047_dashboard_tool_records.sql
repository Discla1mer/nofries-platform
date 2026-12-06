-- AI use check and IT review working data (#1082, #1083). Not a scored
-- framework. See docs/tool-records-storage-rollout.md for release order.
DO $prerequisites$
BEGIN
    IF to_regclass('nofries.dashboard_organisations') IS NULL
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_runtime')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_account_wipe') THEN
        RAISE EXCEPTION 'tool_records_storage_precondition';
    END IF;
END
$prerequisites$;

CREATE TABLE nofries.dashboard_tool_records (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    module_key text NOT NULL CHECK (module_key IN ('ai_governance', 'it_optimisation')),
    record_kind text NOT NULL CHECK (record_kind IN ('answers', 'ai_tool', 'device_group', 'licence', 'subscription')),
    record_id uuid NOT NULL,
    display_order bigint NOT NULL CHECK (display_order >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 16384),
    archived boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_by text NOT NULL CHECK (updated_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    CHECK (record_kind <> 'ai_tool' OR module_key = 'ai_governance'),
    CHECK (record_kind NOT IN ('device_group', 'licence', 'subscription') OR module_key = 'it_optimisation'),
    PRIMARY KEY (tenant_id, organisation_id, record_id),
    UNIQUE (tenant_id, organisation_id, module_key, display_order),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
-- One answers record per organisation and module.
CREATE UNIQUE INDEX dashboard_tool_records_one_answers
    ON nofries.dashboard_tool_records (tenant_id, organisation_id, module_key) WHERE record_kind = 'answers';

ALTER TABLE nofries.dashboard_tool_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_tool_records FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_tool_records_read ON nofries.dashboard_tool_records
    FOR SELECT TO nofries_runtime USING (
        tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND NULLIF(current_setting('nofries.subject_key', true), '') IS NOT NULL
    );
CREATE POLICY dashboard_tool_records_insert ON nofries.dashboard_tool_records
    FOR INSERT TO nofries_runtime WITH CHECK (
        tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND updated_by = NULLIF(current_setting('nofries.subject_key', true), '')
    );
CREATE POLICY dashboard_tool_records_update ON nofries.dashboard_tool_records
    FOR UPDATE TO nofries_runtime USING (
        tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND NULLIF(current_setting('nofries.subject_key', true), '') IS NOT NULL
    ) WITH CHECK (
        tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND updated_by = NULLIF(current_setting('nofries.subject_key', true), '')
    );
CREATE POLICY dashboard_tool_records_account_wipe ON nofries.dashboard_tool_records
    FOR ALL TO nofries_account_wipe
    USING (tenant_id = NULLIF(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_tool_records FROM PUBLIC, nofries_runtime, nofries_account_wipe;
GRANT SELECT, INSERT ON nofries.dashboard_tool_records TO nofries_runtime;
GRANT UPDATE (display_order, payload, archived, updated_at, updated_by) ON nofries.dashboard_tool_records TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_tool_records TO nofries_account_wipe;
