-- Run in one transaction after quiescing writers and account wipes.
-- Revert the wipe manifest with the application before resuming account operations.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
-- Serialize with scripts/db-migrate.js before taking table or ledger locks.
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_admin_report_imports IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0051_confirmed_admin_report_imports.sql'
          AND checksum_sha256 = '7d21b6739a0b5e9df66a700adddb67d7ddaec3d1ed8362477fbdd14b1d477d1c'
        FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'admin_report_migration_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM nofries.dashboard_admin_report_imports) THEN
        RAISE EXCEPTION 'admin_report_imports_not_empty';
    END IF;
END
$rollback$;
DROP TABLE nofries.dashboard_admin_report_imports;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0051_confirmed_admin_report_imports.sql';
