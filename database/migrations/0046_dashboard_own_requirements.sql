-- Own requirements are working data, not a scored framework. See
-- docs/own-requirements-storage-rollout.md for independent review and release order.
DO $prerequisites$
BEGIN
    IF to_regclass('nofries.dashboard_organisations') IS NULL
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_runtime')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_account_wipe') THEN
        RAISE EXCEPTION 'own_requirements_storage_precondition';
    END IF;
END
$prerequisites$;

CREATE TABLE nofries.dashboard_own_requirements (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    requirement_id uuid NOT NULL,
    display_order bigint NOT NULL CHECK (display_order >= 0),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40000 AND name ~ '[^[:space:]]'),
    source text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 512 AND source ~ '[^[:space:]]'),
    owner_label text NOT NULL DEFAULT '' CHECK (char_length(owner_label) <= 200),
    status text NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'in_progress', 'met')),
    created_by text NOT NULL CHECK (created_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    PRIMARY KEY (tenant_id, organisation_id, requirement_id),
    UNIQUE (tenant_id, organisation_id, display_order),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

ALTER TABLE nofries.dashboard_own_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_own_requirements FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_own_requirements_read ON nofries.dashboard_own_requirements
    FOR SELECT TO nofries_runtime USING (
        tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND NULLIF(current_setting('nofries.subject_key', true), '') IS NOT NULL
    );
CREATE POLICY dashboard_own_requirements_insert ON nofries.dashboard_own_requirements
    FOR INSERT TO nofries_runtime WITH CHECK (
        tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND created_by = NULLIF(current_setting('nofries.subject_key', true), '')
    );
CREATE POLICY dashboard_own_requirements_update ON nofries.dashboard_own_requirements
    FOR UPDATE TO nofries_runtime USING (
        tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND NULLIF(current_setting('nofries.subject_key', true), '') IS NOT NULL
    );
CREATE POLICY dashboard_own_requirements_account_wipe ON nofries.dashboard_own_requirements
    FOR ALL TO nofries_account_wipe
    USING (tenant_id = NULLIF(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_own_requirements FROM PUBLIC, nofries_runtime, nofries_account_wipe;
GRANT SELECT, INSERT ON nofries.dashboard_own_requirements TO nofries_runtime;
GRANT UPDATE (name, source, owner_label, status) ON nofries.dashboard_own_requirements TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_own_requirements TO nofries_account_wipe;
