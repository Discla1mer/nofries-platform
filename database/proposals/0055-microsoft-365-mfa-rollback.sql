-- Run in one transaction after quiescing Microsoft 365 connections, MFA readers and account wipes.
-- Revert the wipe manifest with the application before resuming account operations.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
-- Serialize with scripts/db-migrate.js before taking table or ledger locks.
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_m365_connections, nofries.dashboard_mfa_registration_reads IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0055_microsoft_365_mfa.sql'
          AND checksum_sha256 = 'f98e6132a01abdbf8c3f26b68896779b63974c519639f9e1d5a4e837c7a9af97'
        FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'microsoft_365_migration_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM nofries.dashboard_m365_connections) OR EXISTS (SELECT 1 FROM nofries.dashboard_mfa_registration_reads) THEN
        RAISE EXCEPTION 'microsoft_365_tables_not_empty';
    END IF;
END
$rollback$;
DROP TABLE nofries.dashboard_mfa_registration_reads;
DROP TABLE nofries.dashboard_m365_connections;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0055_microsoft_365_mfa.sql';
