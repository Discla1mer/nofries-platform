-- Lifecycle email: monthly status email (#151 reminders). Adds 'monthly_status'
-- to the email type CHECKs on nofries.email_outbox and nofries.email_preferences,
-- and a NOLOGIN capability, nofries_email_reminders, for the daily sweep that
-- queues one monthly_status row per activated starter account per calendar month
-- (api/shared/lifecycleEmail/monthlyStatusSweep.js, off unless
-- NOFRIES_LIFECYCLE_REMINDERS_ENABLED and NOFRIES_LIFECYCLE_EMAIL_ENQUEUE_ENABLED
-- are both exactly 'true').
--
-- nofries_runtime is scoped to one signed-in subject, so it cannot list accounts
-- across tenants. nofries_email_reminders may, in every tenant:
-- - read account_id and activated_at of activated starter accounts;
-- - read tenant_id, organisation_id, account_id and ordinal of own (ordinal 0)
--   starter scopes; not the subject, preparation or activation documents;
-- - read account_id, email_type and unsubscribed_at of monthly_status preferences;
-- - read account_id, organisation_id, email_type and dedupe_key of monthly_status
--   outbox rows, and insert fresh pending monthly_status rows keyed
--   monthly-YYYY-MM, only in the account's own activated scope.
-- It cannot update, delete or truncate anything, cannot touch other email types,
-- owns nothing and is granted to no login here. A login gets it only by a separate
-- production grant, WITH SET TRUE, INHERIT FALSE. No other role's privileges or
-- policies change; the runtime and dispatcher keep 0021/0023/0024 as they are.
--
-- Forward-only. The ledger skips it once recorded, so a second migrate is a no-op.
-- It refuses with monthly_status_email_precondition if a table or an expected
-- CHECK is missing, and with email_reminders_role_* if a role of this name
-- already exists with any attribute, member or privilege a new one would not have.
--
-- Rollback, before any login is granted the role and while no monthly_status row
-- or preference exists: DROP POLICY email_outbox_reminders_select,
-- email_outbox_reminders_insert ON nofries.email_outbox,
-- email_preferences_reminders ON nofries.email_preferences,
-- starter_accounts_email_reminders ON nofries.dashboard_starter_accounts and
-- starter_scopes_email_reminders ON nofries.dashboard_starter_scopes; REVOKE ALL
-- on those four tables and USAGE ON SCHEMA nofries FROM nofries_email_reminders;
-- DROP ROLE nofries_email_reminders; restore both email_type CHECKs without
-- 'monthly_status'; then delete its schema_migrations row. If a login was granted
-- the role, REVOKE that membership first.
DO $precheck$
BEGIN
    IF to_regclass('nofries.email_outbox') IS NULL OR to_regclass('nofries.email_preferences') IS NULL
        OR to_regclass('nofries.dashboard_starter_accounts') IS NULL OR to_regclass('nofries.dashboard_starter_scopes') IS NULL
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'email_outbox_email_type_check'
            AND conrelid = to_regclass('nofries.email_outbox'))
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'email_preferences_email_type_check'
            AND conrelid = to_regclass('nofries.email_preferences')) THEN
        RAISE EXCEPTION 'monthly_status_email_precondition';
    END IF;
END
$precheck$;

ALTER TABLE nofries.email_outbox DROP CONSTRAINT email_outbox_email_type_check,
    ADD CONSTRAINT email_outbox_email_type_check
    CHECK (email_type IN ('welcome','result_summary','nudge_unfinished','reassess_reminder','monthly_status'));
ALTER TABLE nofries.email_preferences DROP CONSTRAINT email_preferences_email_type_check,
    ADD CONSTRAINT email_preferences_email_type_check
    CHECK (email_type IN ('welcome','result_summary','nudge_unfinished','reassess_reminder','monthly_status'));

DO $role$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='nofries_email_reminders') THEN
        CREATE ROLE nofries_email_reminders NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
    ELSIF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='nofries_email_reminders' AND
        (rolcanlogin OR rolsuper OR rolbypassrls OR rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication)) THEN
        RAISE EXCEPTION 'email_reminders_role_configuration_invalid';
    END IF;
END
$role$;

-- A pre-existing role must be as restricted as a new one: no members other
-- than the creator's ADMIN-only edge, no memberships, no ownership and no
-- privileges on any relation in the schema.
DO $capability_baseline$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles capability
        WHERE capability.rolname = 'nofries_email_reminders'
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
        RAISE EXCEPTION 'email_reminders_role_baseline_invalid';
    END IF;
END
$capability_baseline$;

GRANT USAGE ON SCHEMA nofries TO nofries_email_reminders;
REVOKE ALL ON nofries.dashboard_starter_accounts, nofries.dashboard_starter_scopes, nofries.email_preferences,
    nofries.email_outbox FROM nofries_email_reminders;
GRANT SELECT (account_id, activated_at) ON nofries.dashboard_starter_accounts TO nofries_email_reminders;
GRANT SELECT (tenant_id, organisation_id, account_id, ordinal) ON nofries.dashboard_starter_scopes TO nofries_email_reminders;
GRANT SELECT (account_id, email_type, unsubscribed_at) ON nofries.email_preferences TO nofries_email_reminders;
GRANT SELECT (account_id, organisation_id, email_type, dedupe_key) ON nofries.email_outbox TO nofries_email_reminders;
GRANT INSERT (outbox_id, tenant_id, organisation_id, account_id, email_type, dedupe_key, template_version, params, not_before)
    ON nofries.email_outbox TO nofries_email_reminders;

-- RLS is already enabled and forced on all four tables (0011, 0021).
CREATE POLICY starter_accounts_email_reminders ON nofries.dashboard_starter_accounts
    FOR SELECT TO nofries_email_reminders USING (activated_at IS NOT NULL);
CREATE POLICY starter_scopes_email_reminders ON nofries.dashboard_starter_scopes
    FOR SELECT TO nofries_email_reminders USING (ordinal = 0);
CREATE POLICY email_preferences_reminders ON nofries.email_preferences
    FOR SELECT TO nofries_email_reminders USING (email_type = 'monthly_status');
CREATE POLICY email_outbox_reminders_select ON nofries.email_outbox
    FOR SELECT TO nofries_email_reminders USING (email_type = 'monthly_status');
-- Only a fresh pending monthly_status row with empty params, keyed by month, in
-- the account's own activated scope. Every delivery column starts at its default.
CREATE POLICY email_outbox_reminders_insert ON nofries.email_outbox
    FOR INSERT TO nofries_email_reminders
    WITH CHECK (email_type = 'monthly_status' AND dedupe_key ~ '^monthly-[0-9]{4}-(0[1-9]|1[0-2])$'
        AND params = '{}'::jsonb AND status = 'pending' AND attempts = 0 AND locked_until IS NULL AND sent_at IS NULL
        AND last_error_code IS NULL AND provider_message_id IS NULL
        AND EXISTS (SELECT 1 FROM nofries.dashboard_starter_scopes s JOIN nofries.dashboard_starter_accounts a
            ON a.account_id = s.account_id
            WHERE s.account_id = email_outbox.account_id AND s.tenant_id = email_outbox.tenant_id
              AND s.organisation_id = email_outbox.organisation_id AND s.ordinal = 0 AND a.activated_at IS NOT NULL));
