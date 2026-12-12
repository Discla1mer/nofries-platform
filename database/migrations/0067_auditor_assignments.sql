-- #1624 G12. No backfill, login, dashboard membership or invitation.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE nofries.dashboard_auditor_assignments (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    assignment_id uuid NOT NULL,
    subject_key text NOT NULL CHECK (subject_key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
    issued_by text NOT NULL CHECK (issued_by <> subject_key),
    issuer_membership_id text NOT NULL CHECK (length(issuer_membership_id) BETWEEN 1 AND 180),
    profile_ref jsonb NOT NULL,
    valid_from timestamptz(3) NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(valid_from)),
    valid_until timestamptz(3) NOT NULL CHECK (isfinite(valid_until) AND valid_until > valid_from),
    revoked_at timestamptz(3) CHECK (isfinite(revoked_at)),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    requests jsonb NOT NULL CHECK (jsonb_typeof(requests) = 'object'),
    PRIMARY KEY (tenant_id, organisation_id, assignment_id),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON DELETE RESTRICT,
    CHECK (profile_ref IN (
        '{"frameworkId":"nz-ncsc-cyber-security-framework","frameworkVersion":"beta-verified-2026-09-02","profileId":"nz-ncsc-mcss-2025-v3-sme","profileVersion":"2026-09-02.1","catalogueSha256":"32c3f8d154ffe2be9b1270f8fa1234427a05cdea96b231588cce0b147e7d5375","sourceCatalogueSha256":"26ccecee78ade16607e5e8c194d585dc47c7921f2eea54b2c76776e0d961b6ee"}'::jsonb,
        '{"frameworkId":"nz-ncsc-cyber-security-framework","frameworkVersion":"beta-verified-2026-09-02","profileId":"nz-ncsc-mcss-2025-v3-sme","profileVersion":"2026-11-28.1","catalogueSha256":"59e781016c6b474aeb7fb28e11ae58bc3993cc984deb0aa0beee58b56334da15","sourceCatalogueSha256":"9feb39b9fb3f2b1346c66d0d51c258d56a4774142564535bfa595f66f29966fa"}'::jsonb,
        '{"frameworkId":"nz-ncsc-cyber-security-framework","frameworkVersion":"beta-verified-2026-09-02","profileId":"nz-ncsc-mcss-2025-v3-sme","profileVersion":"2026-12-11.1","catalogueSha256":"2bd5b337b2be19eb8c9890751a6d4dd476ca23030b1aceb0b951dd85f21d2454","sourceCatalogueSha256":"5804b13272f99e590f66658034d472aff9e6f6877aceb06559163d1b6f2cd746"}'::jsonb
    ))
);

-- An assignment pins a single catalogue for its lifetime. Only the status
-- map can change, or the issuer can permanently withdraw the assignment.
CREATE FUNCTION nofries.guard_auditor_assignment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    version text := NEW.profile_ref->>'profileVersion';
    allowed text[] := ARRAY['NF-NCSC-MCSS-RM-01','NF-NCSC-MCSS-SA-01','NF-NCSC-MCSS-AI-01',
        'NF-NCSC-MCSS-PA-01','NF-NCSC-MCSS-MF-01','NF-NCSC-MCSS-DU-01','NF-NCSC-MCSS-LP-01',
        'NF-NCSC-MCSS-DR-01','NF-NCSC-MCSS-RP-01','NF-NCSC-CC-PM-01','NF-NCSC-CC-SV-01','NF-NCSC-CC-NS-01'];
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD.revoked_at IS NOT NULL OR NEW.revision <> OLD.revision + 1 OR
            (NEW.revoked_at IS NOT NULL) = (OLD.requests IS DISTINCT FROM NEW.requests) THEN
            RAISE check_violation USING MESSAGE = 'invalid_auditor_transition';
        END IF;
        IF NEW.revoked_at IS NOT NULL THEN NEW.revoked_at := clock_timestamp(); END IF;
    END IF;
    IF version <> '2026-11-28.1' THEN allowed := array_append(allowed, 'NF-NCSC-MCSS-SC-01'); END IF;
    IF version = '2026-09-02.1' THEN
        allowed := array_append(allowed, 'NF-NCSC-CC-AC-01');
    ELSE
        allowed := allowed || ARRAY['NF-NCSC-CC-SU-01','NF-NCSC-CC-EM-01'];
    END IF;
    IF version = '2026-12-11.1' THEN allowed := allowed || ARRAY['NF-NCSC-CC-EP-01','NF-NCSC-CC-EX-01']; END IF;
    IF jsonb_typeof(NEW.requests) <> 'object' OR NEW.requests - allowed <> '{}'::jsonb OR
        EXISTS (SELECT FROM jsonb_each(NEW.requests) WHERE value NOT IN
            ('"requested"'::jsonb, '"supplied"', '"followUp"', '"closed"')) THEN
        RAISE check_violation USING MESSAGE = 'invalid_auditor_request';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION nofries.guard_auditor_assignment() FROM PUBLIC;
CREATE TRIGGER auditor_assignment_guard BEFORE INSERT OR UPDATE ON nofries.dashboard_auditor_assignments
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_auditor_assignment();

CREATE TABLE nofries.dashboard_auditor_reads (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    assignment_id uuid NOT NULL,
    request_id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    read_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, organisation_id, assignment_id, request_id),
    FOREIGN KEY (tenant_id, organisation_id, assignment_id)
        REFERENCES nofries.dashboard_auditor_assignments ON DELETE RESTRICT
);

ALTER TABLE nofries.dashboard_auditor_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_auditor_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_auditor_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_auditor_reads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON nofries.dashboard_auditor_assignments, nofries.dashboard_auditor_reads
    FROM PUBLIC, nofries_runtime, nofries_account_wipe;

-- Applies to issuer and reviewer alike. The trusted host must separately
-- check current entitlement, session generation and exact scope on every read.
CREATE POLICY auditor_scope ON nofries.dashboard_auditor_assignments AS RESTRICTIVE TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND EXISTS (
            SELECT FROM nofries.dashboard_membership_states m
            JOIN nofries.dashboard_organisations o USING (tenant_id, organisation_id)
            JOIN nofries.dashboard_tenants t USING (tenant_id)
            WHERE m.tenant_id = dashboard_auditor_assignments.tenant_id
              AND m.organisation_id = dashboard_auditor_assignments.organisation_id
              AND t.payload->>'recordStatus' = 'active' AND o.payload->>'recordStatus' = 'active'
              AND EXISTS (SELECT FROM jsonb_array_elements(m.payload->'memberships') AS member
                  WHERE member->>'membershipId' = issuer_membership_id AND member->>'subjectKey' = issued_by
                    AND member->>'status' = 'active' AND member->'roles' @> '["admin"]'::jsonb
                    AND (member->>'validFrom')::timestamptz <= clock_timestamp())
              AND NOT EXISTS (SELECT FROM jsonb_array_elements(m.payload->'memberships') AS recipient
                  WHERE recipient->>'subjectKey' = subject_key AND recipient->>'status' IS DISTINCT FROM 'removed')
        ));
CREATE POLICY auditor_issuer ON nofries.dashboard_auditor_assignments TO nofries_runtime
    USING (issued_by = nullif(current_setting('nofries.subject_key', true), ''));
CREATE POLICY auditor_recipient ON nofries.dashboard_auditor_assignments FOR SELECT TO nofries_runtime
    USING (subject_key = nullif(current_setting('nofries.subject_key', true), '')
        AND assignment_id::text = nullif(current_setting('nofries.auditor_assignment_id', true), '')
        AND profile_ref->>'catalogueSha256' = nullif(current_setting('nofries.auditor_catalogue', true), '')
        AND revoked_at IS NULL AND valid_from <= clock_timestamp() AND clock_timestamp() < valid_until);
CREATE POLICY auditor_read_record ON nofries.dashboard_auditor_reads FOR INSERT TO nofries_runtime
    WITH CHECK (EXISTS (SELECT FROM nofries.dashboard_auditor_assignments a
        WHERE a.tenant_id = dashboard_auditor_reads.tenant_id AND a.organisation_id = dashboard_auditor_reads.organisation_id
            AND a.assignment_id = dashboard_auditor_reads.assignment_id AND a.revision = dashboard_auditor_reads.revision
            AND a.subject_key = nullif(current_setting('nofries.subject_key', true), '')));
GRANT SELECT, INSERT (tenant_id, organisation_id, assignment_id, subject_key, issued_by,
    issuer_membership_id, profile_ref, valid_until, requests), UPDATE (requests, revision, revoked_at)
    ON nofries.dashboard_auditor_assignments TO nofries_runtime;
GRANT INSERT (tenant_id, organisation_id, assignment_id, request_id, revision)
    ON nofries.dashboard_auditor_reads TO nofries_runtime;
CREATE POLICY auditor_assignment_wipe ON nofries.dashboard_auditor_assignments FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);
CREATE POLICY auditor_reads_wipe ON nofries.dashboard_auditor_reads FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_auditor_assignments, nofries.dashboard_auditor_reads TO nofries_account_wipe;
