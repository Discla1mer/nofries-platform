-- 0037, owner approved 30 Nov 2026 (Joel, decision 4): #778 shareable security
-- summary. A link shows a frozen, customer-approved summary of one submitted
-- assessment to anyone holding its token, until it expires or is revoked.
-- Only the SHA-256 digest of the token is stored. The summary is written once,
-- when the link is created, and is never read back into the dashboard.
-- Organisation members (runtime, inside their selected tenant and organisation)
-- create, list and revoke links; the creator is stamped. A signed-out viewer
-- (runtime, no tenant) sees exactly one live row, selected by the token digest
-- it presents in nofries.share_token_sha256, and can only add one view.
-- Staff reset and delete remove the organisation's links (account wipe role).
-- Forward-only. Rollback, while no released code reads or writes the table:
-- DROP TABLE nofries.dashboard_share_links (policies, trigger and grants go with
-- it), DROP FUNCTION nofries.guard_share_link(), and remove the ledger entry.
-- Existing links stop working.
DO $precheck$
BEGIN
    IF to_regclass('nofries.dashboard_share_links') IS NOT NULL THEN
        RAISE EXCEPTION 'share_links_already_exists';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_runtime')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_account_wipe') THEN
        RAISE EXCEPTION 'share_links_precondition';
    END IF;
END
$precheck$;

CREATE TABLE nofries.dashboard_share_links (
    share_id text NOT NULL PRIMARY KEY CHECK (share_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    tenant_id text NOT NULL,
    organisation_id text NOT NULL,
    token_sha256 text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
    summary jsonb NOT NULL CHECK (jsonb_typeof(summary) = 'object' AND octet_length(summary::text) <= 16384),
    created_by text NOT NULL CHECK (created_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    created_at timestamptz(3) NOT NULL CHECK (isfinite(created_at)),
    expires_at timestamptz(3) NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at + interval '366 days'),
    revoked_at timestamptz(3) CHECK (revoked_at IS NULL OR revoked_at >= created_at),
    view_count integer NOT NULL DEFAULT 0 CHECK (view_count >= 0),
    last_viewed_at timestamptz(3) CHECK (last_viewed_at IS NULL OR last_viewed_at >= created_at),
    FOREIGN KEY (tenant_id, organisation_id) REFERENCES nofries.dashboard_organisations
        (tenant_id, organisation_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX dashboard_share_links_organisation ON nofries.dashboard_share_links (tenant_id, organisation_id, created_at);

-- A new link starts unrevoked and unviewed at the current time. Afterwards the
-- only changes are: revoke once, or add exactly one view to a live link.
CREATE FUNCTION nofries.guard_share_link() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $guard$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT (NEW.view_count = 0 AND NEW.revoked_at IS NULL AND NEW.last_viewed_at IS NULL
            AND NEW.created_at >= date_trunc('milliseconds', transaction_timestamp())
            AND NEW.created_at <= clock_timestamp()) IS TRUE THEN
            RAISE EXCEPTION 'share_link_invalid';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'revoked_at' - 'view_count' - 'last_viewed_at') IS DISTINCT FROM
        (to_jsonb(OLD) - 'revoked_at' - 'view_count' - 'last_viewed_at') THEN
        RAISE EXCEPTION 'share_link_invalid';
    END IF;
    IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
        IF NOT (NEW.view_count = OLD.view_count AND NEW.last_viewed_at IS NOT DISTINCT FROM OLD.last_viewed_at
            AND NEW.revoked_at >= date_trunc('milliseconds', transaction_timestamp())
            AND NEW.revoked_at <= clock_timestamp()) IS TRUE THEN
            RAISE EXCEPTION 'share_link_invalid';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT (OLD.revoked_at IS NULL AND NEW.revoked_at IS NULL AND OLD.expires_at > clock_timestamp()
        AND NEW.view_count = OLD.view_count + 1
        AND NEW.last_viewed_at >= date_trunc('milliseconds', transaction_timestamp())
        AND NEW.last_viewed_at <= clock_timestamp()) IS TRUE THEN
        RAISE EXCEPTION 'share_link_invalid';
    END IF;
    RETURN NEW;
END
$guard$;
CREATE TRIGGER guard_share_link BEFORE INSERT OR UPDATE ON nofries.dashboard_share_links
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_share_link();

ALTER TABLE nofries.dashboard_share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_share_links FORCE ROW LEVEL SECURITY;
-- Organisation members, inside their selected tenant and organisation.
CREATE POLICY share_links_organisation_read ON nofries.dashboard_share_links FOR SELECT TO nofries_runtime
    USING (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), ''));
CREATE POLICY share_links_organisation_create ON nofries.dashboard_share_links FOR INSERT TO nofries_runtime
    WITH CHECK (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '')
        AND created_by = NULLIF(current_setting('nofries.subject_key', true), ''));
CREATE POLICY share_links_organisation_revoke ON nofries.dashboard_share_links FOR UPDATE TO nofries_runtime
    USING (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '') AND revoked_at IS NULL)
    WITH CHECK (tenant_id = NULLIF(current_setting('nofries.tenant_id', true), '')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id', true), '') AND revoked_at IS NOT NULL);
-- A signed-out viewer presenting one token digest: that live row only.
CREATE POLICY share_links_token_read ON nofries.dashboard_share_links FOR SELECT TO nofries_runtime
    USING (token_sha256 = NULLIF(current_setting('nofries.share_token_sha256', true), '')
        AND revoked_at IS NULL AND expires_at > clock_timestamp());
CREATE POLICY share_links_token_view ON nofries.dashboard_share_links FOR UPDATE TO nofries_runtime
    USING (token_sha256 = NULLIF(current_setting('nofries.share_token_sha256', true), '')
        AND revoked_at IS NULL AND expires_at > clock_timestamp())
    WITH CHECK (token_sha256 = NULLIF(current_setting('nofries.share_token_sha256', true), '') AND revoked_at IS NULL);
CREATE POLICY share_links_account_wipe ON nofries.dashboard_share_links
    FOR ALL TO nofries_account_wipe
    USING (tenant_id = NULLIF(current_setting('nofries.wipe_tenant_id', true), '')) WITH CHECK (false);

REVOKE ALL ON nofries.dashboard_share_links FROM PUBLIC, nofries_runtime, nofries_account_wipe;
REVOKE ALL ON FUNCTION nofries.guard_share_link() FROM PUBLIC, nofries_runtime;
GRANT SELECT, INSERT ON nofries.dashboard_share_links TO nofries_runtime;
GRANT UPDATE (revoked_at, view_count, last_viewed_at) ON nofries.dashboard_share_links TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_share_links TO nofries_account_wipe;
