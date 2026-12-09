-- Run in one transaction after quiescing API key issuance, the API v1 route and account wipes.
-- Revert the wipe manifest with the application before resuming account operations.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
-- Serialize with scripts/db-migrate.js before taking table or ledger locks.
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_api_keys IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0056_api_keys.sql'
          AND checksum_sha256 = '441a0e2d9eb96ea38f4c98182e1bc5d949f1367eb5c2ca3dd7a28e9a20257bf1'
        FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'api_keys_migration_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM nofries.dashboard_api_keys) THEN
        RAISE EXCEPTION 'api_keys_table_not_empty';
    END IF;
END
$rollback$;
DROP TABLE nofries.dashboard_api_keys;
DROP FUNCTION nofries.guard_api_key();
DELETE FROM nofries.schema_migrations WHERE migration_id = '0056_api_keys.sql';
