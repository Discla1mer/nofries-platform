-- Run in one transaction after quiescing staff linking, device-health readers and account wipes.
-- Revert the wipe manifest with the application before resuming account operations.
-- The capability role stays: drop it only after checking all databases and removing any
-- separately authorised login membership.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
-- Serialize with scripts/db-migrate.js before taking table or ledger locks.
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_provider_site_bindings IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0054_provider_site_bindings.sql'
          AND checksum_sha256 = '5bde2cac66aa0ae26109dd46691f481eb66aacd8da2cf7fe41a62711566178e7'
        FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'provider_binding_migration_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM nofries.dashboard_provider_site_bindings) THEN
        RAISE EXCEPTION 'provider_site_bindings_not_empty';
    END IF;
END
$rollback$;
DROP TABLE nofries.dashboard_provider_site_bindings;
REVOKE USAGE ON SCHEMA nofries FROM nofries_provider_binder;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0054_provider_site_bindings.sql';
