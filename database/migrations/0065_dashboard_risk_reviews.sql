-- G6 working records (#1624). The first review fixes the risk, parent
-- and source. Every following review supplies a new manual decision.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
CREATE TABLE nofries.dashboard_risk_reviews (
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    risk_id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    previous_revision integer GENERATED ALWAYS AS (NULLIF(revision - 1, 0)) STORED,
    operation_id uuid NOT NULL,
    parent_id uuid,
    parent_revision integer GENERATED ALWAYS AS (CASE WHEN parent_id IS NOT NULL THEN 1 END) STORED,
    description text,
    plan_id text,
    plan_revision integer,
    plan_sha256 text,
    action_id text CHECK (action_id ~ '^action:[a-f0-9]{64}$'),
    requirement_id uuid,
    obligation_id text,
    edition text,
    owner_label text NOT NULL,
    reviewer_label text NOT NULL,
    likelihood text,
    impact text,
    treatment text NOT NULL,
    reason text NOT NULL,
    reviewed_on date NOT NULL,
    next_review date NOT NULL,
    recorded_by text NOT NULL DEFAULT NULLIF(current_setting('nofries.subject_key',true),''),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, organisation_id, risk_id, revision),
    UNIQUE (tenant_id, organisation_id, operation_id),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations,
    FOREIGN KEY (tenant_id, organisation_id, risk_id, previous_revision)
        REFERENCES nofries.dashboard_risk_reviews,
    FOREIGN KEY (tenant_id, organisation_id, parent_id, parent_revision)
        REFERENCES nofries.dashboard_risk_reviews,
    FOREIGN KEY (tenant_id, organisation_id, plan_id, plan_revision, plan_sha256)
        REFERENCES nofries.dashboard_improvement_revisions
            (tenant_id, organisation_id, plan_id, revision, payload_sha256),
    FOREIGN KEY (tenant_id, organisation_id, requirement_id, obligation_id, edition)
        REFERENCES nofries.dashboard_obligation_links,
    CHECK (parent_id <> risk_id),
    CHECK ((revision = 1 AND description IS NOT NULL AND
            num_nonnulls(plan_id,plan_revision,plan_sha256,action_id) = 4 AND
            num_nonnulls(requirement_id,obligation_id,edition) IN (0,3))
        OR (revision > 1 AND num_nonnulls(description,parent_id,plan_id,plan_revision,plan_sha256,
            action_id,requirement_id,obligation_id,edition) = 0)),
    CHECK (reviewed_on BETWEEN DATE '0001-01-01' AND (recorded_at AT TIME ZONE 'Pacific/Auckland')::date
        AND next_review BETWEEN reviewed_on AND DATE '9999-12-31'),
    CHECK (description ~ '[^[:space:]]' AND length(description) <= 240),
    CHECK (reviewer_label ~ '[^[:space:]]' AND length(reviewer_label) <= 80),
    CHECK (owner_label ~ '[^[:space:]]' AND length(owner_label) <= 80),
    CHECK (likelihood ~ '[^[:space:]]' AND length(likelihood) <= 80),
    CHECK (impact ~ '[^[:space:]]' AND length(impact) <= 80),
    CHECK (treatment ~ '[^[:space:]]' AND length(treatment) <= 240),
    CHECK (reason ~ '[^[:space:]]' AND length(reason) <= 240),
    CHECK (concat_ws('',description,owner_label,reviewer_label,likelihood,impact,treatment,reason) !~ '[[:cntrl:]]')
);
-- A parent must already exist. This also prevents cycles in multi-row inserts.
CREATE FUNCTION nofries.guard_risk_review() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NEW.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM nofries.dashboard_risk_reviews
        WHERE tenant_id=NEW.tenant_id AND organisation_id=NEW.organisation_id AND risk_id=NEW.parent_id AND revision=1)
        OR NEW.revision > 1 AND NOT EXISTS (SELECT 1 FROM nofries.dashboard_risk_reviews
        WHERE tenant_id=NEW.tenant_id AND organisation_id=NEW.organisation_id AND risk_id=NEW.risk_id
            AND revision=NEW.revision-1 AND reviewed_on <= NEW.reviewed_on) THEN
        RAISE check_violation USING MESSAGE='risk_review_history_invalid';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION nofries.guard_risk_review() FROM PUBLIC;
CREATE TRIGGER guard_risk_review BEFORE INSERT ON nofries.dashboard_risk_reviews
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_risk_review();
ALTER TABLE nofries.dashboard_risk_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_risk_reviews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON nofries.dashboard_risk_reviews FROM PUBLIC, nofries_runtime, nofries_account_wipe;
CREATE POLICY scoped_read ON nofries.dashboard_risk_reviews FOR SELECT TO nofries_runtime USING (
    tenant_id = NULLIF(current_setting('nofries.tenant_id',true),'')
    AND organisation_id = NULLIF(current_setting('nofries.organisation_id',true),'')
    AND NULLIF(current_setting('nofries.subject_key',true),'') IS NOT NULL);
CREATE POLICY scoped_insert ON nofries.dashboard_risk_reviews FOR INSERT TO nofries_runtime WITH CHECK (
    tenant_id = NULLIF(current_setting('nofries.tenant_id',true),'')
    AND organisation_id = NULLIF(current_setting('nofries.organisation_id',true),'')
    AND recorded_by = NULLIF(current_setting('nofries.subject_key',true),''));
CREATE POLICY scoped_wipe ON nofries.dashboard_risk_reviews FOR ALL TO nofries_account_wipe
    USING (tenant_id = NULLIF(current_setting('nofries.wipe_tenant_id',true),'')) WITH CHECK (false);
GRANT SELECT, INSERT (tenant_id,organisation_id,risk_id,revision,operation_id,parent_id,description,
    plan_id,plan_revision,plan_sha256,action_id,requirement_id,obligation_id,edition,owner_label,reviewer_label,
    likelihood,impact,treatment,reason,reviewed_on,next_review) ON nofries.dashboard_risk_reviews TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_risk_reviews TO nofries_account_wipe;
