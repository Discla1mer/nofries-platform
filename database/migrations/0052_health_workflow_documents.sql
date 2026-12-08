-- Private manually approved metadata. The service supplies the selected scope only
-- after checking current entitlement, permission, edition and confirmation.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $prerequisite$
BEGIN
    IF NOT EXISTS (SELECT FROM nofries.schema_migrations WHERE migration_id = '0050_supplier_review_records.sql') THEN
        RAISE EXCEPTION 'health_supplier_storage_missing';
    END IF;
END
$prerequisite$;

CREATE TABLE nofries.dashboard_health_documents (
    tenant_id text NOT NULL, organisation_id text NOT NULL, service_id uuid NOT NULL, document_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('request','pack')),
    requirement_id uuid NOT NULL, obligation_id text NOT NULL, edition text NOT NULL,
    approved_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',statement_timestamp()) CHECK (isfinite(approved_at)),
    approved_by text NOT NULL DEFAULT nullif(current_setting('nofries.subject_key',true),'')
        CHECK (approved_by ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
    lifetime_days smallint, revoked_at timestamptz,
    mfa text, access text, logging text, backup text, restore text, offshore text, breach text,
    PRIMARY KEY (tenant_id, organisation_id, service_id, document_id),
    FOREIGN KEY (tenant_id, organisation_id, service_id)
        REFERENCES nofries.dashboard_tool_records (tenant_id, organisation_id, record_id),
    FOREIGN KEY (tenant_id, organisation_id, requirement_id, obligation_id, edition)
        REFERENCES nofries.dashboard_obligation_links,
    CHECK (num_nonnulls(mfa, access, logging, backup, restore, offshore, breach) > 0),
    CHECK (array_remove(ARRAY[mfa,access,logging,backup,restore,offshore,breach],NULL)
        <@ CASE kind WHEN 'request' THEN ARRAY['requested'] ELSE ARRAY['reviewed','gap','unknown'] END),
    CHECK ((kind = 'request' AND obligation_id = 'nz.health.supplier-proof-review'
            AND lifetime_days IS NULL AND revoked_at IS NULL)
        OR (kind = 'pack' AND lifetime_days IS NOT NULL AND lifetime_days IN (1,7,30))),
    CHECK (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at >= approved_at))
);
ALTER TABLE nofries.dashboard_health_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_health_documents FORCE ROW LEVEL SECURITY;

-- The composite FK proves identity. The live parent check additionally rejects
-- other tool-record kinds and archived services on both existing and new rows.
CREATE POLICY health_scope ON nofries.dashboard_health_documents AS RESTRICTIVE TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id',true),'')
        AND organisation_id = nullif(current_setting('nofries.organisation_id',true),'')
        AND nullif(current_setting('nofries.subject_key',true),'') IS NOT NULL
        AND service_id = nullif(current_setting('nofries.health_service_id',true),'')::uuid
        AND kind = nullif(current_setting('nofries.health_document_kind',true),'')
        AND EXISTS (SELECT FROM nofries.dashboard_tool_records s
            WHERE (s.tenant_id,s.organisation_id,s.record_id) =
                (dashboard_health_documents.tenant_id,dashboard_health_documents.organisation_id,dashboard_health_documents.service_id)
            AND s.module_key = 'supplier_review' AND s.record_kind = 'supplier_review' AND NOT s.archived));
CREATE POLICY health_live ON nofries.dashboard_health_documents FOR SELECT TO nofries_runtime
    USING (approved_at <= clock_timestamp() AND revoked_at IS NULL AND
        (kind = 'request' OR clock_timestamp() - approved_at < lifetime_days * interval '24 hours'));
CREATE POLICY health_approve ON nofries.dashboard_health_documents FOR INSERT TO nofries_runtime
    WITH CHECK (approved_by = current_setting('nofries.subject_key',true) AND revoked_at IS NULL);
-- Bind a single target before the update. A newly revoked pack immediately
-- disappears from SELECT, so the writer checks rowCount without RETURNING.
CREATE POLICY health_revoke ON nofries.dashboard_health_documents FOR UPDATE TO nofries_runtime
    USING (kind = 'pack' AND document_id = nullif(current_setting('nofries.health_revoke_document_id',true),'')::uuid
        AND revoked_at IS NULL AND clock_timestamp() - approved_at < lifetime_days * interval '24 hours')
    WITH CHECK (revoked_at = statement_timestamp());
CREATE POLICY health_wipe ON nofries.dashboard_health_documents TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id',true),'')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_health_documents FROM PUBLIC, nofries_runtime, nofries_account_wipe;
GRANT SELECT, UPDATE (revoked_at) ON nofries.dashboard_health_documents TO nofries_runtime;
GRANT INSERT (tenant_id, organisation_id, service_id, document_id, kind, requirement_id, obligation_id,
    edition, lifetime_days, mfa, access, logging, backup, restore, offshore, breach)
    ON nofries.dashboard_health_documents TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_health_documents TO nofries_account_wipe;
