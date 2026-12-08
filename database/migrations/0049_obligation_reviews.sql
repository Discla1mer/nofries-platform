-- Track 1. Catalogue editions are reviewed application content. Tenant working
-- data links an edition to an existing 0046 requirement inside the same scope.
CREATE TABLE nofries.dashboard_obligation_profiles (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    sector text CHECK (sector IN ('health','retail','professional-services','other')),
    activities text[] CHECK (activities <@ ARRAY['supplier-management','health-services','online-sales']
        AND cardinality(activities) <= 3 AND coalesce(array_ndims(activities),1) = 1),
    data_kinds text[] CHECK (data_kinds <@ ARRAY['operational','personal','health']
        AND cardinality(data_kinds) <= 3 AND coalesce(array_ndims(data_kinds),1) = 1),
    hosting text CHECK (hosting IN ('nz','au','other','multiple')),
    support text CHECK (support IN ('nz','au','other','multiple')),
    au_presence text CHECK (au_presence IN ('yes','no')),
    turnover text CHECK (turnover IN ('aud-up-to-3m','aud-over-3m')),
    updated_by text NOT NULL DEFAULT nullif(current_setting('nofries.subject_key', true),''),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    PRIMARY KEY (tenant_id, organisation_id),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
);

CREATE TABLE nofries.dashboard_obligation_links (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    requirement_id uuid NOT NULL,
    obligation_id text NOT NULL CHECK (obligation_id ~ '^[a-z0-9][a-z0-9.-]{0,95}$'),
    edition text NOT NULL CHECK (edition ~ '^[a-z0-9][a-z0-9.-]{0,39}$'),
    created_by text NOT NULL DEFAULT nullif(current_setting('nofries.subject_key', true),''),
    PRIMARY KEY (tenant_id, organisation_id, requirement_id, obligation_id, edition),
    FOREIGN KEY (tenant_id, organisation_id, requirement_id) REFERENCES nofries.dashboard_own_requirements
);

CREATE TABLE nofries.dashboard_obligation_reviews (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    requirement_id uuid NOT NULL,
    obligation_id text NOT NULL,
    edition text NOT NULL,
    review_id uuid NOT NULL,
    proof_kind text NOT NULL CHECK (proof_kind IN ('self_reported','document_reviewed','system_observed')),
    observed_at timestamptz NOT NULL CHECK (isfinite(observed_at)),
    reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    reviewed_by text NOT NULL DEFAULT nullif(current_setting('nofries.subject_key', true),''),
    CHECK (observed_at <= reviewed_at),
    PRIMARY KEY (tenant_id, organisation_id, review_id),
    FOREIGN KEY (tenant_id, organisation_id, requirement_id, obligation_id, edition)
        REFERENCES nofries.dashboard_obligation_links
);
CREATE INDEX dashboard_obligation_reviews_latest ON nofries.dashboard_obligation_reviews
    (tenant_id, organisation_id, requirement_id, obligation_id, edition, reviewed_at DESC, review_id DESC);

-- Names below are fixed migration literals. Use identical tenant and organisation
-- policies on all three tables; the wipe role can only select the tenant key.
DO $policies$
DECLARE
    tbl text;
    scope_check constant text := $check$tenant_id = nullif(current_setting('nofries.tenant_id', true),'')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true),'')
        AND nullif(current_setting('nofries.subject_key', true),'') IS NOT NULL$check$;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['dashboard_obligation_profiles','dashboard_obligation_links','dashboard_obligation_reviews'] LOOP
        EXECUTE format('ALTER TABLE nofries.%I ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE nofries.%I FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format('REVOKE ALL ON nofries.%I FROM PUBLIC, nofries_runtime, nofries_account_wipe', tbl);
        EXECUTE format('CREATE POLICY scoped_read ON nofries.%I FOR SELECT TO nofries_runtime USING (%s)', tbl, scope_check);
        EXECUTE format('CREATE POLICY scoped_insert ON nofries.%I FOR INSERT TO nofries_runtime WITH CHECK (%s)', tbl, scope_check);
        EXECUTE format($wipe$CREATE POLICY scoped_wipe ON nofries.%I FOR ALL TO nofries_account_wipe
            USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id',true),'')) WITH CHECK (false)$wipe$, tbl);
        EXECUTE format('GRANT SELECT ON nofries.%I TO nofries_runtime', tbl);
        EXECUTE format('GRANT SELECT (tenant_id), DELETE ON nofries.%I TO nofries_account_wipe', tbl);
    END LOOP;
    EXECUTE format($update$CREATE POLICY scoped_update ON nofries.dashboard_obligation_profiles
        FOR UPDATE TO nofries_runtime USING (%s) WITH CHECK (%s AND updated_by = current_setting('nofries.subject_key',true))$update$,
        scope_check, scope_check);
END
$policies$;

GRANT INSERT (tenant_id, organisation_id, sector, activities, data_kinds, hosting, support, au_presence, turnover)
    ON nofries.dashboard_obligation_profiles TO nofries_runtime;
GRANT UPDATE (sector, activities, data_kinds, hosting, support, au_presence, turnover, updated_by, revision)
    ON nofries.dashboard_obligation_profiles TO nofries_runtime;
GRANT INSERT (tenant_id, organisation_id, requirement_id, obligation_id, edition)
    ON nofries.dashboard_obligation_links TO nofries_runtime;
GRANT INSERT (tenant_id, organisation_id, requirement_id, obligation_id, edition, review_id, proof_kind, observed_at)
    ON nofries.dashboard_obligation_reviews TO nofries_runtime;
