-- Synthetic relational model used only by health-workflow-storage.cjs inside BEGIN/ROLLBACK.
CREATE TEMP TABLE service_fixture (
    tenant_id text, organisation_id text, service_id text,
    PRIMARY KEY (tenant_id, organisation_id, service_id)
);
CREATE TEMP TABLE obligation_fixture (
    tenant_id text, organisation_id text, requirement_id text, obligation_id text, edition text,
    PRIMARY KEY (tenant_id, organisation_id, requirement_id, obligation_id, edition)
);
CREATE TEMP TABLE health_document (
    tenant_id text, organisation_id text, service_id text, document_id uuid,
    requirement_id text NOT NULL, obligation_id text NOT NULL, edition text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('request','pack')),
    approved_by text NOT NULL,
    approved_at timestamptz NOT NULL CHECK (isfinite(approved_at)),
    expires_at timestamptz, revoked_at timestamptz,
    mfa text, access text, logging text, backup text, restore text, offshore text, breach text,
    PRIMARY KEY (tenant_id, organisation_id, service_id, document_id),
    FOREIGN KEY (tenant_id, organisation_id, service_id) REFERENCES service_fixture,
    FOREIGN KEY (tenant_id, organisation_id, requirement_id, obligation_id, edition) REFERENCES obligation_fixture,
    CHECK (num_nonnulls(mfa, access, logging, backup, restore, offshore, breach) > 0),
    CHECK (array_remove(ARRAY[mfa, access, logging, backup, restore, offshore, breach], NULL)
        <@ CASE kind WHEN 'request' THEN ARRAY['requested'] ELSE ARRAY['reviewed','gap','unknown'] END),
    CHECK ((kind = 'request' AND expires_at IS NULL AND revoked_at IS NULL) OR
        (kind = 'pack' AND expires_at IS NOT NULL AND isfinite(expires_at) AND
        extract(epoch FROM expires_at - approved_at) IN (86400,604800,2592000))),
    CHECK (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at >= approved_at))
);
ALTER TABLE health_document ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_document FORCE ROW LEVEL SECURITY;

-- The harness sets service only after selecting its trusted scope. Wipe uses the existing tenant convention.
CREATE POLICY scoped ON health_document AS RESTRICTIVE TO nofries_runtime
    USING (tenant_id = current_setting('nofries.tenant_id',true)
       AND organisation_id = current_setting('nofries.organisation_id',true)
       AND service_id = current_setting('health_rehearsal.service_id',true)
       AND nullif(current_setting('nofries.subject_key',true),'') IS NOT NULL);
CREATE POLICY scoped_read ON health_document FOR SELECT TO nofries_runtime USING (true);
CREATE POLICY scoped_insert ON health_document FOR INSERT TO nofries_runtime
    WITH CHECK (approved_by = current_setting('nofries.subject_key',true) AND revoked_at IS NULL);
CREATE POLICY scoped_revoke ON health_document FOR UPDATE TO nofries_runtime
    USING (kind = 'pack' AND revoked_at IS NULL) WITH CHECK (revoked_at IS NOT NULL);
CREATE POLICY scoped_wipe ON health_document TO nofries_account_wipe
    USING (tenant_id = current_setting('nofries.wipe_tenant_id',true)) WITH CHECK (false);
GRANT SELECT, INSERT, UPDATE (revoked_at) ON pg_temp.health_document TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON pg_temp.health_document TO nofries_account_wipe;
