-- 0056: #1409 read-only API v1 keys. An organisation admin creates a key that reads
-- the organisation's live summary at GET /api/v1/summary.
-- Only the SHA-256 digest of the token is stored. Organisation members (runtime,
-- inside their selected tenant and organisation) create, list and revoke keys; the
-- creator is stamped by the database. A key holder (runtime, no tenant) sees exactly
-- one live row, selected by the digest it presents in nofries.api_token_sha256, and
-- can only record that the key was used. Staff reset and delete remove the keys.
-- Inverse: database/proposals/0056-api-keys-rollback.sql.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $precheck$
BEGIN
    IF to_regclass('nofries.dashboard_api_keys') IS NOT NULL THEN
        RAISE EXCEPTION 'api_keys_already_exists';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_runtime')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_account_wipe') THEN
        RAISE EXCEPTION 'api_keys_precondition';
    END IF;
END
$precheck$;

CREATE TABLE nofries.dashboard_api_keys (
    key_id uuid NOT NULL PRIMARY KEY,
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    token_sha256 text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
    label text NOT NULL CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 60 AND label !~ '[[:cntrl:]]'),
    scope text NOT NULL CHECK (scope = 'summary.read'),
    created_by text NOT NULL DEFAULT nullif(current_setting('nofries.subject_key', true), '')
        CHECK (created_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    created_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', clock_timestamp()) CHECK (isfinite(created_at)),
    expires_at timestamptz(3) NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at + interval '366 days'),
    revoked_at timestamptz(3) CHECK (revoked_at IS NULL OR revoked_at >= created_at),
    last_used_at timestamptz(3) CHECK (last_used_at IS NULL OR last_used_at >= created_at),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX dashboard_api_keys_organisation ON nofries.dashboard_api_keys (tenant_id, organisation_id, created_at);

-- Inserts start live and unused. Afterwards only revocation (once) or a use stamp on a
-- live, unexpired key may change a row; every other column is fixed.
CREATE FUNCTION nofries.guard_api_key() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $guard$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT (NEW.revoked_at IS NULL AND NEW.last_used_at IS NULL
            AND NEW.created_at >= date_trunc('milliseconds', transaction_timestamp())
            AND NEW.created_at <= clock_timestamp()) IS TRUE THEN
            RAISE EXCEPTION 'api_key_invalid';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'revoked_at' - 'last_used_at') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at' - 'last_used_at') THEN
        RAISE EXCEPTION 'api_key_invalid';
    END IF;
    IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
        IF NOT (NEW.last_used_at IS NOT DISTINCT FROM OLD.last_used_at
            AND NEW.revoked_at >= date_trunc('milliseconds', transaction_timestamp())
            AND NEW.revoked_at <= clock_timestamp()) IS TRUE THEN
            RAISE EXCEPTION 'api_key_invalid';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT (OLD.revoked_at IS NULL AND NEW.revoked_at IS NULL AND OLD.expires_at > clock_timestamp()
        AND NEW.last_used_at >= date_trunc('milliseconds', transaction_timestamp())
        AND NEW.last_used_at <= clock_timestamp()) IS TRUE THEN
        RAISE EXCEPTION 'api_key_invalid';
    END IF;
    RETURN NEW;
END
$guard$;
CREATE TRIGGER guard_api_key BEFORE INSERT OR UPDATE ON nofries.dashboard_api_keys
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_api_key();

ALTER TABLE nofries.dashboard_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_api_keys FORCE ROW LEVEL SECURITY;
-- Organisation members, inside their selected tenant and organisation.
CREATE POLICY api_keys_organisation_read ON nofries.dashboard_api_keys FOR SELECT TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL);
CREATE POLICY api_keys_organisation_create ON nofries.dashboard_api_keys FOR INSERT TO nofries_runtime
    WITH CHECK (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND created_by = nullif(current_setting('nofries.subject_key', true), ''));
CREATE POLICY api_keys_organisation_revoke ON nofries.dashboard_api_keys FOR UPDATE TO nofries_runtime
    USING (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '')
        AND nullif(current_setting('nofries.subject_key', true), '') IS NOT NULL AND revoked_at IS NULL)
    WITH CHECK (tenant_id = nullif(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = nullif(current_setting('nofries.organisation_id', true), '') AND revoked_at IS NOT NULL);
-- A key holder presenting one token digest: that live row only.
CREATE POLICY api_keys_token_read ON nofries.dashboard_api_keys FOR SELECT TO nofries_runtime
    USING (token_sha256 = nullif(current_setting('nofries.api_token_sha256', true), '')
        AND revoked_at IS NULL AND expires_at > clock_timestamp());
CREATE POLICY api_keys_token_use ON nofries.dashboard_api_keys FOR UPDATE TO nofries_runtime
    USING (token_sha256 = nullif(current_setting('nofries.api_token_sha256', true), '')
        AND revoked_at IS NULL AND expires_at > clock_timestamp())
    WITH CHECK (token_sha256 = nullif(current_setting('nofries.api_token_sha256', true), '') AND revoked_at IS NULL);
CREATE POLICY api_keys_account_wipe ON nofries.dashboard_api_keys FOR ALL TO nofries_account_wipe
    USING (tenant_id = nullif(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_api_keys FROM PUBLIC, nofries_runtime, nofries_account_wipe;
REVOKE ALL ON FUNCTION nofries.guard_api_key() FROM PUBLIC, nofries_runtime;
GRANT SELECT ON nofries.dashboard_api_keys TO nofries_runtime;
GRANT INSERT (key_id, tenant_id, organisation_id, token_sha256, label, scope, expires_at) ON nofries.dashboard_api_keys TO nofries_runtime;
GRANT UPDATE (revoked_at, last_used_at) ON nofries.dashboard_api_keys TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_api_keys TO nofries_account_wipe;
