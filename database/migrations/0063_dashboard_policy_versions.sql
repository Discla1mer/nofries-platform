-- G1. Separate private drafts from approved internal publications.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE nofries.dashboard_policy_versions (
    tenant_id text NOT NULL, organisation_id text NOT NULL, policy_id uuid NOT NULL,
    version integer NOT NULL CHECK (version BETWEEN 1 AND 1000000),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    title text NOT NULL CHECK (length(btrim(title)) > 0 AND length(title) <= 120 AND title !~ '[[:cntrl:]]'),
    body text NOT NULL CHECK (length(body) <= 20000 AND body ~ '[^[:space:]]'
        AND translate(body, E'\n\r\t', '') !~ '[[:cntrl:]]'),
    owner_role text NOT NULL CHECK (length(btrim(owner_role)) > 0 AND length(owner_role) <= 100 AND owner_role !~ '[[:cntrl:]]'),
    approver_role text NOT NULL CHECK (length(btrim(approver_role)) > 0 AND length(approver_role) <= 100 AND approver_role !~ '[[:cntrl:]]'),
    review_due date NOT NULL CHECK (review_due BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
    profile_version text NOT NULL CHECK (profile_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[.][0-9]{1,4}$'),
    control_ids text[] NOT NULL DEFAULT '{}' CHECK (cardinality(control_ids) <= 32 AND (
        cardinality(control_ids) = 0 OR (array_ndims(control_ids) = 1 AND array_lower(control_ids,1) = 1
        AND array_position(control_ids,NULL) IS NULL AND array_to_string(control_ids,',') ~ '^NF-NCSC-[A-Z0-9-]{1,50}(,NF-NCSC-[A-Z0-9-]{1,50})*$'
        AND position(',' in array_to_string(control_ids,'')) = 0))),
    edited_by text NOT NULL DEFAULT current_setting('nofries.subject_key', true)
        CHECK (edited_by ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
    published boolean NOT NULL DEFAULT false,
    approved_by text CHECK (approved_by ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
    approved_at timestamptz,
    CHECK (published = (approved_at IS NOT NULL) AND published = (approved_by IS NOT NULL)),
    PRIMARY KEY (tenant_id,organisation_id,policy_id,version),
    FOREIGN KEY (tenant_id,organisation_id) REFERENCES nofries.dashboard_organisations,
    -- Version one starts a policy. Every later draft follows an approved version.
    predecessor integer GENERATED ALWAYS AS (nullif(version - 1, 0)) STORED,
    required_published boolean GENERATED ALWAYS AS (true) STORED,
    UNIQUE (tenant_id,organisation_id,policy_id,version,published),
    FOREIGN KEY (tenant_id,organisation_id,policy_id,predecessor,required_published)
        REFERENCES nofries.dashboard_policy_versions (tenant_id,organisation_id,policy_id,version,published)
);

CREATE FUNCTION nofries.policy_version_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF OLD.published THEN RAISE check_violation USING MESSAGE = 'policy_immutable'; END IF;
    IF NEW.published THEN
        IF (NEW.title,NEW.body,NEW.owner_role,NEW.approver_role,NEW.review_due,NEW.profile_version,NEW.control_ids)
            IS DISTINCT FROM (OLD.title,OLD.body,OLD.owner_role,OLD.approver_role,OLD.review_due,OLD.profile_version,OLD.control_ids)
        THEN RAISE check_violation USING MESSAGE = 'policy_review_again'; END IF;
        NEW.approved_by := current_setting('nofries.subject_key',true);
        NEW.approved_at := statement_timestamp();
    ELSE
        NEW.edited_by := current_setting('nofries.subject_key',true);
    END IF;
    NEW.revision := OLD.revision + 1;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION nofries.policy_version_update() FROM PUBLIC;
CREATE TRIGGER policy_version_update BEFORE UPDATE ON nofries.dashboard_policy_versions
    FOR EACH ROW EXECUTE FUNCTION nofries.policy_version_update();

ALTER TABLE nofries.dashboard_policy_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_policy_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY policy_scope ON nofries.dashboard_policy_versions AS RESTRICTIVE TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id',true),'')
        AND organisation_id = nullif(current_setting('nofries.organisation_id',true),'')
        AND current_setting('nofries.subject_key',true) ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$');
CREATE POLICY policy_read ON nofries.dashboard_policy_versions FOR SELECT TO nofries_runtime
    USING (current_setting('nofries.policy_mode',true) IN ('edit','approve')
        OR (published AND current_setting('nofries.policy_mode',true) = 'read'));
CREATE POLICY policy_create ON nofries.dashboard_policy_versions FOR INSERT TO nofries_runtime
    WITH CHECK (NOT published AND current_setting('nofries.policy_mode',true) = 'edit');
CREATE POLICY policy_modify ON nofries.dashboard_policy_versions FOR UPDATE TO nofries_runtime
    USING (NOT published AND current_setting('nofries.policy_mode',true) IN ('edit','approve')
        AND policy_id::text = current_setting('nofries.policy_id',true)
        AND version::text = current_setting('nofries.policy_version',true)
        AND revision::text = current_setting('nofries.policy_revision',true))
    WITH CHECK (current_setting('nofries.policy_mode',true) = CASE WHEN published THEN 'approve' ELSE 'edit' END);
CREATE POLICY policy_wipe ON nofries.dashboard_policy_versions TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id',true),'')) WITH CHECK (false);
REVOKE ALL ON nofries.dashboard_policy_versions FROM PUBLIC, nofries_runtime, nofries_account_wipe;
GRANT SELECT, INSERT (tenant_id,organisation_id,policy_id,version,title,body,owner_role,approver_role,review_due,profile_version,control_ids),
    UPDATE (title,body,owner_role,approver_role,review_due,profile_version,control_ids,published)
    ON nofries.dashboard_policy_versions TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_policy_versions TO nofries_account_wipe;
