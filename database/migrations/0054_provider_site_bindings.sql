-- 0054: #1286 staff link a managed customer organisation to its Datto RMM site.
-- Append-only revisions written through a capability role granted to no login here;
-- the release owner binds it SET-only to the staff login. The latest revision wins.
-- The customer runtime reads only the system, site, status and revision for its own
-- organisation, never the staff subject, reason or operation ID.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
DO $precheck$
BEGIN
    IF to_regclass('nofries.dashboard_provider_site_bindings') IS NOT NULL THEN
        RAISE EXCEPTION 'provider_site_bindings_already_exists';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nofries_provider_binder') THEN
        CREATE ROLE nofries_provider_binder NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS
            NOCREATEDB NOCREATEROLE NOREPLICATION;
    ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname = 'nofries_provider_binder' AND
        (rolcanlogin OR rolinherit OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication))
        OR EXISTS (SELECT FROM pg_auth_members WHERE member = 'nofries_provider_binder'::regrole) THEN
        RAISE EXCEPTION 'provider_binder_configuration_invalid';
    END IF;
END
$precheck$;

DO $capability_baseline$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles capability
        WHERE capability.rolname = 'nofries_provider_binder'
          AND (EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = capability.oid)
            OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid = capability.oid
                AND (m.set_option OR m.inherit_option OR m.member <> (SELECT oid FROM pg_roles WHERE rolname = current_user)))
            OR has_schema_privilege(capability.oid, 'nofries', 'CREATE')
            OR EXISTS (SELECT 1 FROM pg_class relation JOIN pg_namespace ns ON ns.oid = relation.relnamespace
                WHERE ns.nspname = 'nofries' AND (relation.relowner = capability.oid
                    OR relation.relkind IN ('r','p','v','m','f')
                    AND (has_table_privilege(capability.oid, relation.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
                        OR has_any_column_privilege(capability.oid, relation.oid, 'SELECT,INSERT,UPDATE,REFERENCES')))))
    ) THEN
        RAISE EXCEPTION 'provider_binder_baseline_invalid';
    END IF;
END
$capability_baseline$;

CREATE TABLE nofries.dashboard_provider_site_bindings (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    system text NOT NULL CHECK (system = 'datto_rmm'),
    revision integer NOT NULL CHECK (revision > 0),
    status text NOT NULL CHECK (status IN ('linked', 'unlinked')),
    site_uid text CHECK (site_uid ~ '^[A-Za-z0-9-]{8,64}$'),
    operation_id uuid NOT NULL UNIQUE,
    staff_subject text NOT NULL CHECK (staff_subject ~ '^[a-f0-9-]{36}:[a-f0-9-]{36}$'),
    reason_code text NOT NULL CHECK (reason_code IN ('managed_it_onboarding', 'correction', 'offboarding')),
    recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY (tenant_id, organisation_id, system, revision),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations (tenant_id, organisation_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CHECK ((status = 'linked') = (site_uid IS NOT NULL))
);

ALTER TABLE nofries.dashboard_provider_site_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_provider_site_bindings FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_binding_staff_read ON nofries.dashboard_provider_site_bindings
    FOR SELECT TO nofries_provider_binder
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), ''));
CREATE POLICY provider_binding_staff_append ON nofries.dashboard_provider_site_bindings
    FOR INSERT TO nofries_provider_binder
    WITH CHECK (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND staff_subject = nullif(current_setting('nofries.subject_key', true), ''));
CREATE POLICY provider_binding_runtime_read ON nofries.dashboard_provider_site_bindings
    FOR SELECT TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL);
CREATE POLICY provider_binding_account_wipe ON nofries.dashboard_provider_site_bindings
    FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_provider_site_bindings
    FROM PUBLIC, nofries_runtime, nofries_account_wipe, nofries_provider_binder;
GRANT USAGE ON SCHEMA nofries TO nofries_provider_binder;
GRANT SELECT ON nofries.dashboard_provider_site_bindings TO nofries_provider_binder;
GRANT INSERT (tenant_id, organisation_id, system, revision, status, site_uid, operation_id, staff_subject, reason_code)
    ON nofries.dashboard_provider_site_bindings TO nofries_provider_binder;
GRANT SELECT (tenant_id, organisation_id, system, revision, status, site_uid, recorded_at)
    ON nofries.dashboard_provider_site_bindings TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_provider_site_bindings TO nofries_account_wipe;
