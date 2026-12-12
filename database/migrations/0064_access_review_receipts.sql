-- #1624 G5. Only post-sign-off dates and receipt references belong here.
-- Original evidence stays with the reviewer. Roll back before use by dropping the empty
-- table and reverting the matching account-wipe registration. Preserve issued receipts.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE nofries.dashboard_access_review_receipts (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    operation_id uuid NOT NULL,
    event_id uuid NOT NULL UNIQUE,
    reviewer_code text NOT NULL CHECK (reviewer_code ~ '^[a-f0-9]{16}$'),
    signed_at timestamptz(3) NOT NULL CHECK (isfinite(signed_at)),
    observed_on date NOT NULL CHECK (isfinite(observed_on) AND observed_on >= DATE '0001-01-01'),
    next_review_on date NOT NULL CHECK (isfinite(next_review_on) AND next_review_on <= DATE '9999-12-31'),
    cadence_months smallint CHECK (cadence_months IN (1, 3, 12)),
    PRIMARY KEY (tenant_id, organisation_id, operation_id),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CHECK (observed_on <= (signed_at AT TIME ZONE 'Pacific/Auckland')::date
        AND next_review_on > (signed_at AT TIME ZONE 'Pacific/Auckland')::date)
);
CREATE INDEX dashboard_access_reviews_latest ON nofries.dashboard_access_review_receipts
    (tenant_id, organisation_id, signed_at DESC, operation_id DESC);

ALTER TABLE nofries.dashboard_access_review_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_access_review_receipts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON nofries.dashboard_access_review_receipts FROM PUBLIC, nofries_runtime, nofries_account_wipe;
CREATE POLICY receipt_read ON nofries.dashboard_access_review_receipts FOR SELECT TO nofries_runtime USING (
    tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
    AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
    AND nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL
);
-- The service derives the deterministic event ID from the record digest and
-- writes the existing scoped audit event in this same transaction before inserting.
CREATE POLICY receipt_insert ON nofries.dashboard_access_review_receipts FOR INSERT TO nofries_runtime WITH CHECK (
    tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
    AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
    AND EXISTS (
        SELECT 1 FROM nofries.dashboard_runtime_audit a
        WHERE a.tenant_id = dashboard_access_review_receipts.tenant_id
          AND a.organisation_id = dashboard_access_review_receipts.organisation_id
          -- A reset keeps audit history. Only the transaction that created a new
          -- event may attach its receipt, so older events cannot restore cleared rows.
          AND a.xmin = pg_current_xact_id()::xid
          AND a.event_id = dashboard_access_review_receipts.event_id
          AND a.occurred_at = dashboard_access_review_receipts.signed_at
          AND a.event_type = 'dashboard.operation' AND a.payload->>'action' = 'evidence.link'
          AND a.payload->>'module' = 'evidence' AND a.payload->>'result' = 'succeeded'
          AND a.payload->>'actorSubjectKey' = nullif(current_setting('nofries.subject_key', true), '')
          AND dashboard_access_review_receipts.reviewer_code = left(encode(sha256(convert_to(
              '["access-review-actor-v1",' || to_json(a.tenant_id)::text || ',' || to_json(a.organisation_id)::text
              || ',' || to_json(a.payload->>'actorSubjectKey')::text || ']', 'UTF8')), 'hex'), 16)
    )
);
CREATE POLICY receipt_wipe ON nofries.dashboard_access_review_receipts FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);
GRANT SELECT, INSERT ON nofries.dashboard_access_review_receipts TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_access_review_receipts TO nofries_account_wipe;
