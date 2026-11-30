-- 0038: #765 staff assign a No Fries consultant to a customer organisation.
-- Staff record one assignment row through a capability role granted to no login
-- here. The consultant's own session later activates it: the runtime writes the
-- canonical membership, service grant, advisor row and binding with its existing
-- tenant-scoped rights, and may insert a revision-0 admission only for a live,
-- activated assignment of the signed-in subject (the 0011 starter pattern).
-- Customers can read only the consultant's display name for their organisation.
DO $precheck$
BEGIN
    IF to_regclass('nofries.dashboard_consultant_assignments') IS NOT NULL THEN
        RAISE EXCEPTION 'consultant_assignments_already_exists';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nofries_consultant_assigner') THEN
        CREATE ROLE nofries_consultant_assigner NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS
            NOCREATEDB NOCREATEROLE NOREPLICATION;
    ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname = 'nofries_consultant_assigner' AND
        (rolcanlogin OR rolinherit OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication))
        OR EXISTS (SELECT FROM pg_auth_members WHERE member = 'nofries_consultant_assigner'::regrole) THEN
        RAISE EXCEPTION 'consultant_assigner_configuration_invalid';
    END IF;
END
$precheck$;

DO $capability_baseline$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles capability
        WHERE capability.rolname = 'nofries_consultant_assigner'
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
        RAISE EXCEPTION 'consultant_assigner_baseline_invalid';
    END IF;
END
$capability_baseline$;

CREATE TABLE nofries.dashboard_consultant_assignments (
    assignment_id uuid PRIMARY KEY,
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    consultant_account_id uuid NOT NULL,
    account_type text NOT NULL CHECK (account_type = 'consultant'),
    subject_key text NOT NULL CHECK (subject_key ~ '^[a-f0-9-]{36}:[a-f0-9-]{36}$'),
    consultant_display_name text NOT NULL CHECK (length(consultant_display_name) BETWEEN 1 AND 80
        AND consultant_display_name = btrim(consultant_display_name) AND consultant_display_name !~ '[[:cntrl:]]'),
    staff_subject text NOT NULL CHECK (staff_subject ~ '^[a-f0-9-]{36}:[a-f0-9-]{36}$' AND staff_subject <> subject_key),
    reason_code text NOT NULL CHECK (reason_code IN ('customer_request', 'onboarding', 'support')),
    operation_id uuid NOT NULL UNIQUE,
    authority_id uuid NOT NULL UNIQUE,
    binding_id uuid NOT NULL UNIQUE,
    membership_id uuid NOT NULL UNIQUE,
    invitation_id uuid NOT NULL UNIQUE,
    grant_id uuid NOT NULL UNIQUE,
    created_at timestamptz(3) NOT NULL,
    activation jsonb CHECK (activation IS NULL OR jsonb_typeof(activation) = 'object' AND octet_length(activation::text) <= 262144),
    revoked_at timestamptz(3),
    revoked_by text CHECK (revoked_by ~ '^[a-f0-9-]{36}:[a-f0-9-]{36}$'),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations (tenant_id, organisation_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    FOREIGN KEY (consultant_account_id, account_type, subject_key)
        REFERENCES nofries.dashboard_starter_accounts (account_id, account_type, subject_key)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
    CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
-- One active consultant per organisation.
CREATE UNIQUE INDEX dashboard_consultant_assignment_live ON nofries.dashboard_consultant_assignments (tenant_id, organisation_id)
    WHERE revoked_at IS NULL;
CREATE INDEX dashboard_consultant_assignment_subject ON nofries.dashboard_consultant_assignments (subject_key, assignment_id);

-- A row is created unactivated and live. Afterwards exactly one change is allowed per
-- update: the assigned consultant activates it once while it is live, or someone
-- revokes it once. Every other column is immutable.
CREATE FUNCTION nofries.guard_consultant_assignment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $guard$
DECLARE a jsonb; actual_at timestamptz; actor text := NULLIF(current_setting('nofries.subject_key', true), '');
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.activation IS NOT NULL OR NEW.revoked_at IS NOT NULL
            OR NEW.created_at <> date_trunc('milliseconds', transaction_timestamp()) THEN
            RAISE EXCEPTION 'consultant_assignment_insert_invalid';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
        IF (to_jsonb(NEW) - 'revoked_at' - 'revoked_by') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at' - 'revoked_by')
            OR NEW.revoked_by IS DISTINCT FROM actor
            OR NEW.revoked_at <> date_trunc('milliseconds', transaction_timestamp()) THEN
            RAISE EXCEPTION 'consultant_assignment_revoke_invalid';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'activation') IS DISTINCT FROM (to_jsonb(OLD) - 'activation')
        OR OLD.activation IS NOT NULL OR NEW.activation IS NULL OR OLD.revoked_at IS NOT NULL
        OR actor IS DISTINCT FROM NEW.subject_key THEN
        RAISE EXCEPTION 'consultant_assignment_transition_invalid';
    END IF;
    a := NEW.activation;
    actual_at := (a->>'occurredAt')::timestamptz;
    IF NOT (actual_at >= date_trunc('milliseconds', transaction_timestamp()) AND actual_at <= clock_timestamp()
        AND (a - ARRAY['schemaVersion', 'assignmentId', 'subjectKey', 'bindingId', 'membershipId', 'grantId', 'scope',
            'occurredAt', 'admission']) = '{}'::jsonb
        AND ((a->'admission') - ARRAY['authorityId', 'revision', 'scope', 'decisionSha256', 'payload']) = '{}'::jsonb
        AND a->'schemaVersion' = '1'::jsonb
        AND a->>'assignmentId' = NEW.assignment_id::text
        AND a->>'subjectKey' = NEW.subject_key
        AND a->>'bindingId' = NEW.binding_id::text
        AND a->>'membershipId' = NEW.membership_id::text
        AND a->>'grantId' = NEW.grant_id::text
        AND a->'scope' = jsonb_build_object('tenantId', NEW.tenant_id, 'organisationId', NEW.organisation_id)
        AND a#>>'{admission,authorityId}' = NEW.authority_id::text
        AND a#>'{admission,revision}' = '0'::jsonb
        AND a#>'{admission,scope}' = a->'scope'
        AND a#>>'{admission,decisionSha256}' ~ '^[0-9a-f]{64}$'
        AND a#>>'{admission,payload,decision}' = 'eligible'
        AND a#>>'{admission,payload,actorSubjectKey}' = NEW.subject_key
        AND (a#>>'{admission,payload,validFrom}')::timestamptz = actual_at) IS TRUE THEN
        RAISE EXCEPTION 'consultant_assignment_activation_invalid';
    END IF;
    -- The canonical state must already admit exactly this consultant as an advisor.
    IF NOT (EXISTS (SELECT 1 FROM nofries.dashboard_membership_states m,
                jsonb_array_elements(m.payload->'memberships') member
            WHERE m.tenant_id = NEW.tenant_id AND m.organisation_id = NEW.organisation_id
              AND member->>'membershipId' = NEW.membership_id::text
              AND member->>'subjectKey' = NEW.subject_key
              AND member->>'status' = 'active'
              AND member->'roles' = '["fractional_advisor"]'::jsonb)
        AND EXISTS (SELECT 1 FROM nofries.dashboard_advisor_assignments v
            WHERE v.tenant_id = NEW.tenant_id AND v.organisation_id = NEW.organisation_id
              AND v.assignment_id = NEW.assignment_id::text AND v.subject_key = NEW.subject_key
              AND v.membership_id = NEW.membership_id::text AND v.status = 'active')
        AND EXISTS (SELECT 1 FROM nofries.dashboard_entitlement_states e,
                jsonb_array_elements(e.payload->'grants') g
            WHERE e.tenant_id = NEW.tenant_id AND e.organisation_id = NEW.organisation_id
              AND g->>'grantId' = NEW.grant_id::text
              AND g->>'code' = 'fractional_advisory' AND g->>'status' = 'active')) THEN
        RAISE EXCEPTION 'consultant_assignment_state_invalid';
    END IF;
    RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION nofries.guard_consultant_assignment() FROM PUBLIC, nofries_runtime, nofries_consultant_assigner;
CREATE TRIGGER consultant_assignment_guard BEFORE INSERT OR UPDATE ON nofries.dashboard_consultant_assignments
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_consultant_assignment();

ALTER TABLE nofries.dashboard_consultant_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_consultant_assignments FORCE ROW LEVEL SECURITY;
-- Staff: create, read and revoke within the bound organisation, as themselves.
CREATE POLICY consultant_assignment_staff_read ON nofries.dashboard_consultant_assignments
    FOR SELECT TO nofries_consultant_assigner
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), ''));
CREATE POLICY consultant_assignment_staff_create ON nofries.dashboard_consultant_assignments
    FOR INSERT TO nofries_consultant_assigner
    WITH CHECK (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND staff_subject = nullif(current_setting('nofries.subject_key', true), '')
        AND activation IS NULL AND revoked_at IS NULL);
CREATE POLICY consultant_assignment_staff_revoke ON nofries.dashboard_consultant_assignments
    FOR UPDATE TO nofries_consultant_assigner
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND revoked_at IS NULL)
    WITH CHECK (revoked_by = nullif(current_setting('nofries.subject_key', true), ''));
-- Runtime: the consultant reads and activates their own assignments; an organisation
-- session reads its consultant's name and can remove the consultant. Any session bound
-- to the organisation (including the consultant) may revoke at this level; the app
-- allows only organisation admins and staff, and the guard records who revoked.
CREATE POLICY consultant_assignment_subject_read ON nofries.dashboard_consultant_assignments
    FOR SELECT TO nofries_runtime
    USING (subject_key = nullif(current_setting('nofries.subject_key', true), ''));
CREATE POLICY consultant_assignment_organisation_read ON nofries.dashboard_consultant_assignments
    FOR SELECT TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), ''));
CREATE POLICY consultant_assignment_activate ON nofries.dashboard_consultant_assignments
    FOR UPDATE TO nofries_runtime
    USING (subject_key = nullif(current_setting('nofries.subject_key', true), '')
        AND tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND activation IS NULL AND revoked_at IS NULL)
    WITH CHECK (subject_key = nullif(current_setting('nofries.subject_key', true), '') AND activation IS NOT NULL);
CREATE POLICY consultant_assignment_remove ON nofries.dashboard_consultant_assignments
    FOR UPDATE TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND revoked_at IS NULL)
    WITH CHECK (revoked_by = nullif(current_setting('nofries.subject_key', true), ''));
CREATE POLICY consultant_assignment_account_wipe ON nofries.dashboard_consultant_assignments
    FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_consultant_assignments
    FROM PUBLIC, nofries_runtime, nofries_account_wipe, nofries_consultant_assigner;
GRANT USAGE ON SCHEMA nofries TO nofries_consultant_assigner;
GRANT SELECT, INSERT ON nofries.dashboard_consultant_assignments TO nofries_consultant_assigner;
GRANT UPDATE (revoked_at, revoked_by) ON nofries.dashboard_consultant_assignments TO nofries_consultant_assigner;
-- The runtime never reads the staff subject, the reason or the staff operation ID.
GRANT SELECT (assignment_id, tenant_id, organisation_id, consultant_account_id, account_type, subject_key,
    consultant_display_name, authority_id, binding_id, membership_id, invitation_id, grant_id,
    created_at, activation, revoked_at, revoked_by)
    ON nofries.dashboard_consultant_assignments TO nofries_runtime;
GRANT UPDATE (activation, revoked_at, revoked_by) ON nofries.dashboard_consultant_assignments TO nofries_runtime;
GRANT SELECT, DELETE ON nofries.dashboard_consultant_assignments TO nofries_account_wipe;

-- Admission for an activated, live assignment of the signed-in consultant only.
CREATE POLICY assignment_authority_insert ON nofries.dashboard_admission_authorities FOR INSERT TO nofries_runtime
    WITH CHECK (head_revision = 0 AND EXISTS (SELECT 1 FROM nofries.dashboard_consultant_assignments s
        WHERE s.authority_id = dashboard_admission_authorities.authority_id
        AND s.tenant_id = dashboard_admission_authorities.tenant_id AND s.organisation_id = dashboard_admission_authorities.organisation_id
        AND s.subject_key = nullif(current_setting('nofries.subject_key', true), '')
        AND s.revoked_at IS NULL
        AND s.activation#>>'{admission,decisionSha256}' = dashboard_admission_authorities.head_sha256));
CREATE POLICY assignment_admission_insert ON nofries.dashboard_admission_decisions FOR INSERT TO nofries_runtime
    WITH CHECK (revision = 0 AND EXISTS (SELECT 1 FROM nofries.dashboard_consultant_assignments s
        WHERE s.authority_id = dashboard_admission_decisions.authority_id
        AND s.tenant_id = dashboard_admission_decisions.tenant_id AND s.organisation_id = dashboard_admission_decisions.organisation_id
        AND s.subject_key = nullif(current_setting('nofries.subject_key', true), '')
        AND s.revoked_at IS NULL
        AND s.activation#>>'{admission,decisionSha256}' = dashboard_admission_decisions.decision_sha256
        AND s.activation#>'{admission,payload}' = dashboard_admission_decisions.payload));

-- Reset keeps assignments (they belong to the organisation's access, not its answers).
-- Deleting the organisation removes them. A consultant account with any assignment row,
-- live or revoked, cannot be deleted (foreign key): the wipe reports a blocked
-- reference. Consultants are No Fries staff today; erasing one needs the customers'
-- organisations' rows removed first.
-- Revoke ends access through the runtime's same-transaction removal of the membership,
-- grant, advisor row and binding, which every request re-checks; the revision-0
-- admission itself stays eligible because the runtime cannot write later revisions.
-- Rollback: disable the staff and customer controls first, revoke every live
-- assignment through the normal revoke (which removes membership, grant, advisor row
-- and binding), then drop the two admission policies, the table and its guard, remove
-- this migration's ledger entry and the capability's schema usage. Drop the role only
-- after checking all databases and removing any separately authorised login membership.
