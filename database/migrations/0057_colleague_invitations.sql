-- 0057: #1397 staff add a colleague to a paid customer organisation.
-- Staff record one invitation row (work email + role) through a capability role
-- granted to no login here; the release owner binds it SET-only to the staff login.
-- The colleague signs up with that verified email. Their own session then claims the
-- row once and, with its existing tenant-scoped rights, writes the canonical
-- membership and binding, and may insert a revision-0 admission only for a live row it
-- has claimed and activated (the 0038 consultant-assignment pattern). No organisation,
-- plan or product grant is ever created. Customers read their organisation's rows
-- (People), never the staff subject, reason or staff operation ID.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
DO $precheck$
BEGIN
    IF to_regclass('nofries.dashboard_colleague_invitations') IS NOT NULL THEN
        RAISE EXCEPTION 'colleague_invitations_already_exists';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nofries_colleague_inviter') THEN
        CREATE ROLE nofries_colleague_inviter NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS
            NOCREATEDB NOCREATEROLE NOREPLICATION;
    ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname = 'nofries_colleague_inviter' AND
        (rolcanlogin OR rolinherit OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication))
        OR EXISTS (SELECT FROM pg_auth_members WHERE member = 'nofries_colleague_inviter'::regrole) THEN
        RAISE EXCEPTION 'colleague_inviter_configuration_invalid';
    END IF;
END
$precheck$;

DO $capability_baseline$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles capability
        WHERE capability.rolname = 'nofries_colleague_inviter'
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
        RAISE EXCEPTION 'colleague_inviter_baseline_invalid';
    END IF;
END
$capability_baseline$;

CREATE TABLE nofries.dashboard_colleague_invitations (
    colleague_id uuid PRIMARY KEY,
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    -- The normalised work email the colleague must sign up with. Matching is exact.
    email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(btrim(email))
        AND email ~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+$'),
    role text NOT NULL CHECK (role IN ('editor', 'viewer')),
    staff_subject text NOT NULL CHECK (staff_subject ~ '^[a-f0-9-]{36}:[a-f0-9-]{36}$'),
    reason_code text NOT NULL CHECK (reason_code IN ('customer_request', 'onboarding', 'support')),
    operation_id uuid NOT NULL UNIQUE,
    authority_id uuid NOT NULL UNIQUE,
    binding_id uuid NOT NULL UNIQUE,
    membership_id uuid NOT NULL UNIQUE,
    invitation_id uuid NOT NULL UNIQUE,
    created_at timestamptz(3) NOT NULL,
    expires_at timestamptz(3) NOT NULL,
    subject_key text CHECK (subject_key ~ '^[a-f0-9-]{36}:[a-f0-9-]{36}$' AND subject_key <> staff_subject),
    activation jsonb CHECK (activation IS NULL OR jsonb_typeof(activation) = 'object' AND octet_length(activation::text) <= 262144),
    revoked_at timestamptz(3),
    revoked_by text CHECK (revoked_by ~ '^[a-f0-9-]{36}:[a-f0-9-]{36}$'),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations (tenant_id, organisation_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CHECK (expires_at = created_at + interval '14 days'),
    CHECK ((subject_key IS NULL) = (activation IS NULL)),
    CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
    CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
-- One live row per email in an organisation; a cancelled row frees the email again.
CREATE UNIQUE INDEX dashboard_colleague_invitation_live ON nofries.dashboard_colleague_invitations
    (tenant_id, organisation_id, email) WHERE revoked_at IS NULL;
CREATE INDEX dashboard_colleague_invitation_email ON nofries.dashboard_colleague_invitations (email, colleague_id)
    WHERE revoked_at IS NULL AND activation IS NULL;
CREATE INDEX dashboard_colleague_invitation_subject ON nofries.dashboard_colleague_invitations (subject_key, colleague_id)
    WHERE subject_key IS NOT NULL;

-- A row is created unclaimed and live, with a fixed 14-day window, and an organisation
-- holds at most 9 live colleagues (joined, or invited and unexpired). Afterwards
-- exactly one change is allowed per update: the signed-in colleague claims and
-- activates it once before it expires, or someone revokes it once. Every other column
-- is immutable.
CREATE FUNCTION nofries.guard_colleague_invitation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $guard$
DECLARE a jsonb; actual_at timestamptz; actor text := NULLIF(current_setting('nofries.subject_key', true), '');
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.activation IS NOT NULL OR NEW.subject_key IS NOT NULL OR NEW.revoked_at IS NOT NULL
            OR NEW.created_at <> date_trunc('milliseconds', transaction_timestamp())
            OR NEW.staff_subject IS DISTINCT FROM actor THEN
            RAISE EXCEPTION 'colleague_invitation_insert_invalid';
        END IF;
        -- Serialise adds for one organisation, then count its live colleagues.
        PERFORM pg_advisory_xact_lock(hashtextextended('nofries:colleague:' || NEW.tenant_id || ':' || NEW.organisation_id, 0));
        IF (SELECT count(*) FROM nofries.dashboard_colleague_invitations c
            WHERE c.tenant_id = NEW.tenant_id AND c.organisation_id = NEW.organisation_id AND c.revoked_at IS NULL
              AND (c.activation IS NOT NULL OR c.expires_at > transaction_timestamp())) >= 9 THEN
            RAISE EXCEPTION 'colleague_invitation_limit';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
        IF (to_jsonb(NEW) - 'revoked_at' - 'revoked_by') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at' - 'revoked_by')
            OR NEW.revoked_by IS DISTINCT FROM actor
            OR NEW.revoked_at <> date_trunc('milliseconds', transaction_timestamp()) THEN
            RAISE EXCEPTION 'colleague_invitation_revoke_invalid';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'activation' - 'subject_key') IS DISTINCT FROM (to_jsonb(OLD) - 'activation' - 'subject_key')
        OR OLD.activation IS NOT NULL OR OLD.subject_key IS NOT NULL OR NEW.activation IS NULL
        OR OLD.revoked_at IS NOT NULL OR NEW.subject_key IS DISTINCT FROM actor
        OR transaction_timestamp() >= OLD.expires_at THEN
        RAISE EXCEPTION 'colleague_invitation_transition_invalid';
    END IF;
    a := NEW.activation;
    actual_at := (a->>'occurredAt')::timestamptz;
    IF NOT (actual_at >= date_trunc('milliseconds', transaction_timestamp()) AND actual_at <= clock_timestamp()
        AND actual_at < OLD.expires_at
        AND (a - ARRAY['schemaVersion', 'colleagueId', 'subjectKey', 'role', 'bindingId', 'membershipId', 'scope',
            'occurredAt', 'admission']) = '{}'::jsonb
        AND ((a->'admission') - ARRAY['authorityId', 'revision', 'scope', 'decisionSha256', 'payload']) = '{}'::jsonb
        AND a->'schemaVersion' = '1'::jsonb
        AND a->>'colleagueId' = NEW.colleague_id::text
        AND a->>'subjectKey' = NEW.subject_key
        AND a->>'role' = NEW.role
        AND a->>'bindingId' = NEW.binding_id::text
        AND a->>'membershipId' = NEW.membership_id::text
        AND a->'scope' = jsonb_build_object('tenantId', NEW.tenant_id, 'organisationId', NEW.organisation_id)
        AND a#>>'{admission,authorityId}' = NEW.authority_id::text
        AND a#>'{admission,revision}' = '0'::jsonb
        AND a#>'{admission,scope}' = a->'scope'
        AND a#>>'{admission,decisionSha256}' ~ '^[0-9a-f]{64}$'
        AND a#>>'{admission,payload,decision}' = 'eligible'
        AND a#>>'{admission,payload,actorSubjectKey}' = NEW.subject_key
        AND (a#>>'{admission,payload,validFrom}')::timestamptz = actual_at) IS TRUE THEN
        RAISE EXCEPTION 'colleague_invitation_activation_invalid';
    END IF;
    -- The canonical state must already admit exactly this colleague in this role.
    IF NOT EXISTS (SELECT 1 FROM nofries.dashboard_membership_states m,
                jsonb_array_elements(m.payload->'memberships') member
            WHERE m.tenant_id = NEW.tenant_id AND m.organisation_id = NEW.organisation_id
              AND member->>'membershipId' = NEW.membership_id::text
              AND member->>'subjectKey' = NEW.subject_key
              AND member->>'status' = 'active'
              AND member->'roles' = jsonb_build_array(NEW.role)) THEN
        RAISE EXCEPTION 'colleague_invitation_state_invalid';
    END IF;
    RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION nofries.guard_colleague_invitation() FROM PUBLIC, nofries_runtime, nofries_colleague_inviter;
CREATE TRIGGER colleague_invitation_guard BEFORE INSERT OR UPDATE ON nofries.dashboard_colleague_invitations
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_colleague_invitation();

ALTER TABLE nofries.dashboard_colleague_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_colleague_invitations FORCE ROW LEVEL SECURITY;
-- Staff: create, read and cancel within the bound organisation, as themselves.
CREATE POLICY colleague_invitation_staff_read ON nofries.dashboard_colleague_invitations
    FOR SELECT TO nofries_colleague_inviter
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), ''));
CREATE POLICY colleague_invitation_staff_create ON nofries.dashboard_colleague_invitations
    FOR INSERT TO nofries_colleague_inviter
    WITH CHECK (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND staff_subject = nullif(current_setting('nofries.subject_key', true), '')
        AND subject_key IS NULL AND activation IS NULL AND revoked_at IS NULL);
CREATE POLICY colleague_invitation_staff_revoke ON nofries.dashboard_colleague_invitations
    FOR UPDATE TO nofries_colleague_inviter
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND revoked_at IS NULL)
    WITH CHECK (revoked_by = nullif(current_setting('nofries.subject_key', true), ''));
-- Runtime. A signing-up session finds live, unclaimed rows for its verified email
-- (the server sets nofries.colleague_email only from the verified sign-in) and claims
-- one for its own subject. A colleague reads their claimed rows; an organisation
-- session reads its rows (People) and may revoke one. The app allows only
-- organisation admins and staff to remove, and the guard records who revoked.
CREATE POLICY colleague_invitation_email_read ON nofries.dashboard_colleague_invitations
    FOR SELECT TO nofries_runtime
    USING (email = nullif(current_setting('nofries.colleague_email', true), '')
        AND subject_key IS NULL AND revoked_at IS NULL);
CREATE POLICY colleague_invitation_subject_read ON nofries.dashboard_colleague_invitations
    FOR SELECT TO nofries_runtime
    USING (subject_key = nullif(current_setting('nofries.subject_key', true), ''));
CREATE POLICY colleague_invitation_organisation_read ON nofries.dashboard_colleague_invitations
    FOR SELECT TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), ''));
CREATE POLICY colleague_invitation_claim ON nofries.dashboard_colleague_invitations
    FOR UPDATE TO nofries_runtime
    USING (email = nullif(current_setting('nofries.colleague_email', true), '')
        AND tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND subject_key IS NULL AND activation IS NULL AND revoked_at IS NULL)
    WITH CHECK (email = nullif(current_setting('nofries.colleague_email', true), '')
        AND tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND subject_key = nullif(current_setting('nofries.subject_key', true), '')
        AND activation IS NOT NULL AND revoked_at IS NULL);
CREATE POLICY colleague_invitation_remove ON nofries.dashboard_colleague_invitations
    FOR UPDATE TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND revoked_at IS NULL)
    WITH CHECK (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND revoked_at IS NOT NULL AND revoked_by = nullif(current_setting('nofries.subject_key', true), ''));
CREATE POLICY colleague_invitation_account_wipe ON nofries.dashboard_colleague_invitations
    FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_colleague_invitations
    FROM PUBLIC, nofries_runtime, nofries_account_wipe, nofries_colleague_inviter;
GRANT USAGE ON SCHEMA nofries TO nofries_colleague_inviter;
GRANT SELECT, INSERT ON nofries.dashboard_colleague_invitations TO nofries_colleague_inviter;
GRANT UPDATE (revoked_at, revoked_by) ON nofries.dashboard_colleague_invitations TO nofries_colleague_inviter;
-- The runtime never reads the staff subject, the reason or the staff operation ID.
GRANT SELECT (colleague_id, tenant_id, organisation_id, email, role, authority_id, binding_id, membership_id,
    invitation_id, created_at, expires_at, subject_key, activation, revoked_at, revoked_by)
    ON nofries.dashboard_colleague_invitations TO nofries_runtime;
GRANT UPDATE (subject_key, activation, revoked_at, revoked_by) ON nofries.dashboard_colleague_invitations TO nofries_runtime;
GRANT SELECT, DELETE ON nofries.dashboard_colleague_invitations TO nofries_account_wipe;

-- Admission for a claimed, activated, live row of the signed-in colleague only.
CREATE POLICY colleague_authority_insert ON nofries.dashboard_admission_authorities FOR INSERT TO nofries_runtime
    WITH CHECK (head_revision = 0 AND EXISTS (SELECT 1 FROM nofries.dashboard_colleague_invitations s
        WHERE s.authority_id = dashboard_admission_authorities.authority_id
        AND s.tenant_id = dashboard_admission_authorities.tenant_id AND s.organisation_id = dashboard_admission_authorities.organisation_id
        AND s.subject_key = nullif(current_setting('nofries.subject_key', true), '')
        AND s.revoked_at IS NULL
        AND s.activation#>>'{admission,decisionSha256}' = dashboard_admission_authorities.head_sha256));
CREATE POLICY colleague_admission_insert ON nofries.dashboard_admission_decisions FOR INSERT TO nofries_runtime
    WITH CHECK (revision = 0 AND EXISTS (SELECT 1 FROM nofries.dashboard_colleague_invitations s
        WHERE s.authority_id = dashboard_admission_decisions.authority_id
        AND s.tenant_id = dashboard_admission_decisions.tenant_id AND s.organisation_id = dashboard_admission_decisions.organisation_id
        AND s.subject_key = nullif(current_setting('nofries.subject_key', true), '')
        AND s.revoked_at IS NULL
        AND s.activation#>>'{admission,decisionSha256}' = dashboard_admission_decisions.decision_sha256
        AND s.activation#>'{admission,payload}' = dashboard_admission_decisions.payload));

-- Reset keeps colleague rows (they are the organisation's access, not its answers),
-- like consultant assignments. Deleting the organisation removes them.
-- Revoke ends access through the runtime's same-transaction removal of the membership,
-- which every request re-checks; the binding is then retired by the colleague's session.
-- Rollback: database/proposals/0057-colleague-invitations-rollback.sql, after disabling
-- the staff and sign-up controls and revoking every live row through the normal revoke.
