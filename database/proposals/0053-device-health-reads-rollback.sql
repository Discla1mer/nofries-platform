-- Run in one transaction after quiescing writers and account wipes.
-- Revert the wipe manifest with the application before resuming account operations.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
-- Serialize with scripts/db-migrate.js before taking table or ledger locks.
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_device_health_reads IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0053_device_health_reads.sql'
          AND checksum_sha256 = '99e8751f45464a63c069a8e4f2f01b0a57b00c78450520879c01b761075bf929'
        FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'device_health_migration_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM nofries.dashboard_device_health_reads) THEN
        RAISE EXCEPTION 'device_health_reads_not_empty';
    END IF;
END
$rollback$;
DROP TABLE nofries.dashboard_device_health_reads;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0053_device_health_reads.sql';
