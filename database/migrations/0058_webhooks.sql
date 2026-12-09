-- 0058: signed webhooks (docs/webhooks.md). An organisation admin registers up to three
-- HTTPS endpoints. A successful dashboard write queues a small event (type, module and
-- time, never answers or evidence) for each live endpoint that subscribes to it, in the
-- same transaction as the write. nofries_webhook_dispatcher, a new NOLOGIN capability,
-- claims due events across tenants, records each delivery attempt and may switch off an
-- endpoint after repeated failures. Signing secrets are not stored: the application
-- derives each one from a key held outside the database, the endpoint id and
-- secret_version. Staff reset and delete remove endpoints and their events.
-- Inverse: database/proposals/0058-webhooks-rollback.sql.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $precheck$
BEGIN
    IF to_regclass('nofries.dashboard_webhook_endpoints') IS NOT NULL
        OR to_regclass('nofries.dashboard_webhook_events') IS NOT NULL THEN
        RAISE EXCEPTION 'webhooks_already_exists';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_runtime')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_account_wipe') THEN
        RAISE EXCEPTION 'webhooks_precondition';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nofries_webhook_dispatcher') THEN
        CREATE ROLE nofries_webhook_dispatcher NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS
            NOCREATEDB NOCREATEROLE NOREPLICATION;
    ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname = 'nofries_webhook_dispatcher' AND
        (rolcanlogin OR rolinherit OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication))
        OR EXISTS (SELECT FROM pg_auth_members WHERE member = 'nofries_webhook_dispatcher'::regrole) THEN
        RAISE EXCEPTION 'webhook_dispatcher_configuration_invalid';
    END IF;
END
$precheck$;

-- A pre-existing role must be as restricted as a new one; the PostgreSQL 17 creator's
-- ADMIN-only edge is the only membership tolerated.
DO $capability_baseline$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles capability
        WHERE capability.rolname = 'nofries_webhook_dispatcher'
          AND (EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = capability.oid)
            OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid = capability.oid
                AND (m.set_option OR m.inherit_option OR m.member <> (SELECT oid FROM pg_roles WHERE rolname = current_user)))
            OR has_schema_privilege(capability.oid, 'nofries', 'CREATE')
            OR EXISTS (SELECT 1 FROM pg_class relation JOIN pg_namespace ns ON ns.oid = relation.relnamespace
                WHERE ns.nspname = 'nofries' AND (relation.relowner = capability.oid
                    OR relation.relkind IN ('r','p','v','m','f')
                    AND (has_table_privilege(capability.oid, relation.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
                        OR has_any_column_privilege(capability.oid, relation.oid, 'SELECT,INSERT,UPDATE,REFERENCES')))))
    ) THEN
        RAISE EXCEPTION 'webhook_dispatcher_baseline_invalid';
    END IF;
END
$capability_baseline$;

CREATE TABLE nofries.dashboard_webhook_endpoints (
    endpoint_id uuid NOT NULL PRIMARY KEY,
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    -- HTTPS on the default port to a lower-case DNS name: no user, port, IP literal or fragment.
    url text NOT NULL CHECK (char_length(url) <= 500 AND url ~
        '^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?(/[A-Za-z0-9._~!$&''()*+,;=:@%/-]*)?(\?[A-Za-z0-9._~!$&''()*+,;=:@%/?-]*)?$'),
    label text NOT NULL CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 60 AND label !~ '[[:cntrl:]]'),
    events text[] NOT NULL CHECK (cardinality(events) BETWEEN 1 AND 7 AND array_position(events, NULL) IS NULL
        AND events <@ ARRAY['webhook.test', 'assessment.updated', 'evidence.updated', 'actions.updated',
            'registers.updated', 'obligations.reviewed', 'health.updated']::text[]),
    secret_version smallint NOT NULL DEFAULT 1 CHECK (secret_version BETWEEN 1 AND 1000),
    created_by text NOT NULL DEFAULT nullif(current_setting('nofries.subject_key', true), '')
        CHECK (created_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    created_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', clock_timestamp()) CHECK (isfinite(created_at)),
    -- First 2xx answer to a signed delivery; only verified endpoints receive dashboard events.
    verified_at timestamptz(3) CHECK (verified_at IS NULL OR verified_at >= created_at),
    disabled_at timestamptz(3) CHECK (disabled_at IS NULL OR disabled_at >= created_at),
    disabled_reason text CHECK (disabled_reason IN ('owner', 'failures')),
    consecutive_failures smallint NOT NULL DEFAULT 0 CHECK (consecutive_failures BETWEEN 0 AND 1000),
    last_attempt_at timestamptz(3) CHECK (last_attempt_at IS NULL OR last_attempt_at >= created_at),
    last_status smallint CHECK (last_status BETWEEN 0 AND 599),
    CHECK ((disabled_at IS NULL) = (disabled_reason IS NULL)),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX dashboard_webhook_endpoints_organisation
    ON nofries.dashboard_webhook_endpoints (tenant_id, organisation_id, created_at);

CREATE TABLE nofries.dashboard_webhook_events (
    event_id uuid NOT NULL PRIMARY KEY,
    endpoint_id uuid NOT NULL REFERENCES nofries.dashboard_webhook_endpoints (endpoint_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    event_type text NOT NULL CHECK (event_type IN ('webhook.test', 'assessment.updated', 'evidence.updated',
        'actions.updated', 'registers.updated', 'obligations.reviewed', 'health.updated')),
    module text NOT NULL CHECK (module ~ '^[a-z][a-z0-9_]{0,39}$'),
    occurred_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', clock_timestamp()) CHECK (isfinite(occurred_at)),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'delivered', 'failed', 'cancelled')),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
    not_before timestamptz NOT NULL DEFAULT clock_timestamp(),
    locked_until timestamptz,
    delivered_at timestamptz(3),
    last_status smallint CHECK (last_status BETWEEN 0 AND 599),
    last_error_code text CHECK (last_error_code ~ '^[a-z0-9_]{1,40}$'),
    CHECK ((status = 'delivered') = (delivered_at IS NOT NULL))
);
CREATE INDEX dashboard_webhook_events_due ON nofries.dashboard_webhook_events (not_before) WHERE status IN ('pending', 'sending');
CREATE INDEX dashboard_webhook_events_endpoint ON nofries.dashboard_webhook_events (endpoint_id, occurred_at);

-- Endpoints: the address, owner and identity never change. A switched-off endpoint is final.
-- The secret version only moves up by one; verification happens once.
CREATE FUNCTION nofries.guard_webhook_endpoint() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $guard$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT (NEW.secret_version = 1 AND NEW.verified_at IS NULL AND NEW.disabled_at IS NULL
            AND NEW.consecutive_failures = 0 AND NEW.last_attempt_at IS NULL AND NEW.last_status IS NULL
            AND NEW.created_at >= date_trunc('milliseconds', transaction_timestamp())
            AND NEW.created_at <= clock_timestamp()) IS TRUE THEN
            RAISE EXCEPTION 'webhook_endpoint_invalid';
        END IF;
        -- Serialise registrations per organisation so the limit holds under concurrency.
        PERFORM pg_advisory_xact_lock(1313822279, hashtext(NEW.tenant_id || '/' || NEW.organisation_id));
        IF (SELECT count(*) FROM nofries.dashboard_webhook_endpoints
            WHERE tenant_id = NEW.tenant_id AND organisation_id = NEW.organisation_id AND disabled_at IS NULL) >= 3 THEN
            RAISE EXCEPTION 'webhook_endpoint_limit';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'events' - 'secret_version' - 'verified_at' - 'disabled_at' - 'disabled_reason'
            - 'consecutive_failures' - 'last_attempt_at' - 'last_status')
        IS DISTINCT FROM (to_jsonb(OLD) - 'events' - 'secret_version' - 'verified_at' - 'disabled_at' - 'disabled_reason'
            - 'consecutive_failures' - 'last_attempt_at' - 'last_status')
        OR OLD.disabled_at IS NOT NULL
        OR NEW.secret_version NOT IN (OLD.secret_version, OLD.secret_version + 1)
        OR OLD.verified_at IS NOT NULL AND NEW.verified_at IS DISTINCT FROM OLD.verified_at
        OR OLD.verified_at IS NULL AND NEW.verified_at IS NOT NULL
            AND NOT (NEW.verified_at >= date_trunc('milliseconds', transaction_timestamp()) AND NEW.verified_at <= clock_timestamp())
        OR NEW.disabled_at IS NOT NULL
            AND NOT (NEW.disabled_at >= date_trunc('milliseconds', transaction_timestamp()) AND NEW.disabled_at <= clock_timestamp())
        OR NEW.last_attempt_at IS DISTINCT FROM OLD.last_attempt_at AND NOT (NEW.last_attempt_at IS NOT NULL
            AND NEW.last_attempt_at >= date_trunc('milliseconds', transaction_timestamp()) AND NEW.last_attempt_at <= clock_timestamp()) THEN
        RAISE EXCEPTION 'webhook_endpoint_invalid';
    END IF;
    RETURN NEW;
END
$guard$;
CREATE TRIGGER guard_webhook_endpoint BEFORE INSERT OR UPDATE ON nofries.dashboard_webhook_endpoints
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_webhook_endpoint();

-- Events: identity, type and time never change; a finished event stays finished.
CREATE FUNCTION nofries.guard_webhook_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $guard$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT (NEW.status = 'pending' AND NEW.attempts = 0 AND NEW.locked_until IS NULL AND NEW.delivered_at IS NULL
            AND NEW.last_status IS NULL AND NEW.last_error_code IS NULL
            AND NEW.occurred_at >= date_trunc('milliseconds', transaction_timestamp())
            AND NEW.occurred_at <= clock_timestamp() AND NEW.not_before >= transaction_timestamp()) IS TRUE THEN
            RAISE EXCEPTION 'webhook_event_invalid';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'status' - 'attempts' - 'not_before' - 'locked_until' - 'delivered_at' - 'last_status' - 'last_error_code')
        IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'attempts' - 'not_before' - 'locked_until' - 'delivered_at' - 'last_status' - 'last_error_code')
        OR OLD.status IN ('delivered', 'failed', 'cancelled')
        OR NEW.attempts < OLD.attempts THEN
        RAISE EXCEPTION 'webhook_event_invalid';
    END IF;
    RETURN NEW;
END
$guard$;
CREATE TRIGGER guard_webhook_event BEFORE INSERT OR UPDATE ON nofries.dashboard_webhook_events
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_webhook_event();

ALTER TABLE nofries.dashboard_webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_webhook_endpoints FORCE ROW LEVEL SECURITY;
-- Organisation members, inside their selected tenant and organisation.
CREATE POLICY webhook_endpoints_organisation_read ON nofries.dashboard_webhook_endpoints FOR SELECT TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL);
CREATE POLICY webhook_endpoints_organisation_create ON nofries.dashboard_webhook_endpoints FOR INSERT TO nofries_runtime
    WITH CHECK (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND created_by = nullif(current_setting('nofries.subject_key', true), ''));
-- The owner changes events, rotates the secret or switches a live endpoint off.
CREATE POLICY webhook_endpoints_organisation_change ON nofries.dashboard_webhook_endpoints FOR UPDATE TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL AND disabled_at IS NULL)
    WITH CHECK (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND (disabled_reason IS NULL OR disabled_reason = 'owner'));
CREATE POLICY webhook_endpoints_dispatcher_read ON nofries.dashboard_webhook_endpoints FOR SELECT TO nofries_webhook_dispatcher
    USING (true);
CREATE POLICY webhook_endpoints_dispatcher_record ON nofries.dashboard_webhook_endpoints FOR UPDATE TO nofries_webhook_dispatcher
    USING (disabled_at IS NULL) WITH CHECK (disabled_reason IS NULL OR disabled_reason = 'failures');
CREATE POLICY webhook_endpoints_account_wipe ON nofries.dashboard_webhook_endpoints FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

ALTER TABLE nofries.dashboard_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_webhook_events FORCE ROW LEVEL SECURITY;
CREATE POLICY webhook_events_organisation_read ON nofries.dashboard_webhook_events FOR SELECT TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL);
-- A write queues events only for a live endpoint of the same organisation. A test can go to
-- any live endpoint (it is how one is verified); a dashboard event needs a verified endpoint
-- that asked for that type.
CREATE POLICY webhook_events_organisation_queue ON nofries.dashboard_webhook_events FOR INSERT TO nofries_runtime
    WITH CHECK (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL
        AND EXISTS (SELECT 1 FROM nofries.dashboard_webhook_endpoints e
            WHERE e.endpoint_id = dashboard_webhook_events.endpoint_id
              AND e.tenant_id = dashboard_webhook_events.tenant_id
              AND e.organisation_id = dashboard_webhook_events.organisation_id
              AND e.disabled_at IS NULL
              AND (dashboard_webhook_events.event_type = 'webhook.test'
                OR (e.verified_at IS NOT NULL AND dashboard_webhook_events.event_type = ANY (e.events)))));
CREATE POLICY webhook_events_dispatcher_read ON nofries.dashboard_webhook_events FOR SELECT TO nofries_webhook_dispatcher
    USING (true);
CREATE POLICY webhook_events_dispatcher_record ON nofries.dashboard_webhook_events FOR UPDATE TO nofries_webhook_dispatcher
    USING (status IN ('pending', 'sending')) WITH CHECK (true);
-- Finished events are kept 30 days for the delivery list, then the dispatcher removes them.
CREATE POLICY webhook_events_dispatcher_prune ON nofries.dashboard_webhook_events FOR DELETE TO nofries_webhook_dispatcher
    USING (status IN ('delivered', 'failed', 'cancelled') AND occurred_at < clock_timestamp() - interval '30 days');
CREATE POLICY webhook_events_account_wipe ON nofries.dashboard_webhook_events FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_webhook_endpoints, nofries.dashboard_webhook_events
    FROM PUBLIC, nofries_runtime, nofries_account_wipe, nofries_webhook_dispatcher;
REVOKE ALL ON FUNCTION nofries.guard_webhook_endpoint(), nofries.guard_webhook_event() FROM PUBLIC, nofries_runtime;
GRANT USAGE ON SCHEMA nofries TO nofries_webhook_dispatcher;

GRANT SELECT ON nofries.dashboard_webhook_endpoints TO nofries_runtime;
GRANT INSERT (endpoint_id, tenant_id, organisation_id, url, label, events) ON nofries.dashboard_webhook_endpoints TO nofries_runtime;
GRANT UPDATE (events, secret_version, disabled_at, disabled_reason) ON nofries.dashboard_webhook_endpoints TO nofries_runtime;
GRANT SELECT ON nofries.dashboard_webhook_endpoints TO nofries_webhook_dispatcher;
GRANT UPDATE (verified_at, disabled_at, disabled_reason, consecutive_failures, last_attempt_at, last_status)
    ON nofries.dashboard_webhook_endpoints TO nofries_webhook_dispatcher;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_webhook_endpoints TO nofries_account_wipe;

GRANT SELECT ON nofries.dashboard_webhook_events TO nofries_runtime;
GRANT INSERT (event_id, endpoint_id, tenant_id, organisation_id, event_type, module) ON nofries.dashboard_webhook_events TO nofries_runtime;
GRANT SELECT, DELETE ON nofries.dashboard_webhook_events TO nofries_webhook_dispatcher;
GRANT UPDATE (status, attempts, not_before, locked_until, delivered_at, last_status, last_error_code)
    ON nofries.dashboard_webhook_events TO nofries_webhook_dispatcher;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_webhook_events TO nofries_account_wipe;
