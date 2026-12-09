-- Run in one transaction after quiescing webhook registration, event capture, the
-- dispatcher and account wipes. Revert the wipe manifest with the application before
-- resuming account operations. The NOLOGIN role nofries_webhook_dispatcher is left in
-- place without schema access; drop it separately once no login can SET it.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
-- Serialize with scripts/db-migrate.js before taking table or ledger locks.
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_webhook_events, nofries.dashboard_webhook_endpoints IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0058_webhooks.sql'
          AND checksum_sha256 = 'e591df95d29429af34e47644f5a9cbd1118ae3bd97418632406858d21ca5d4d8'
        FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'webhooks_migration_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM nofries.dashboard_webhook_endpoints) OR EXISTS (SELECT 1 FROM nofries.dashboard_webhook_events) THEN
        RAISE EXCEPTION 'webhooks_tables_not_empty';
    END IF;
END
$rollback$;
DROP TABLE nofries.dashboard_webhook_events;
DROP TABLE nofries.dashboard_webhook_endpoints;
DROP FUNCTION nofries.guard_webhook_event();
DROP FUNCTION nofries.guard_webhook_endpoint();
REVOKE USAGE ON SCHEMA nofries FROM nofries_webhook_dispatcher;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0058_webhooks.sql';
