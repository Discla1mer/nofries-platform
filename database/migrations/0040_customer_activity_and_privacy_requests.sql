-- 0040: #734 B and C, customer account controls.
-- (B) A signed-in person may read their own audit events for the organisation
-- they are signed in to, across sessions and runtime instances, so Settings can
-- list their recent sign-ins, sign-outs and changes. Rows stay exactly as 0005
-- wrote them; this adds one permissive SELECT policy and no column, grant or
-- write path. Another person's events, another organisation's events and
-- runtime (unscoped) events stay unreadable.
-- (C) Two contact-request topics for self-service privacy requests:
-- privacy_export and privacy_deletion. A request records the case only; staff
-- fulfil it by hand, and nothing is exported or deleted by the request itself.
-- Forward-only. Rollback: DROP POLICY dashboard_audit_runtime_own_activity ON
-- nofries.dashboard_runtime_audit; restore the 0026 topic check after deleting
-- any privacy_* rows; remove the ledger entry.
DO $precheck$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_runtime')
        OR to_regclass('nofries.dashboard_runtime_audit') IS NULL
        OR to_regclass('nofries.dashboard_contact_requests') IS NULL
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname = 'nofries'
            AND tablename = 'dashboard_runtime_audit' AND policyname = 'dashboard_audit_runtime_own_activity')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'nofries.dashboard_contact_requests'::regclass
            AND conname = 'dashboard_contact_requests_topic_check') THEN
        RAISE EXCEPTION 'customer_activity_privacy_requests_precondition';
    END IF;
END
$precheck$;

CREATE POLICY dashboard_audit_runtime_own_activity ON nofries.dashboard_runtime_audit
    FOR SELECT TO nofries_runtime
    USING (event_type = 'dashboard.operation'
        AND tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND payload->>'actorSubjectKey' = NULLIF(current_setting('nofries.subject_key', true), ''));

ALTER TABLE nofries.dashboard_contact_requests DROP CONSTRAINT dashboard_contact_requests_topic_check;
ALTER TABLE nofries.dashboard_contact_requests ADD CONSTRAINT dashboard_contact_requests_topic_check
    CHECK (topic IN ('results',
        'fractional_advisory', 'managed_endpoint', 'endpoint_security', 'tier1_support', 'managed_it_core',
        'work_file_backup', 'microsoft_365_admin', 'google_workspace_admin', 'supplier_coordination',
        'monthly_proof', 'customer_onboarding', 'ai_service_desk', 'privacy_export', 'privacy_deletion'));
