-- Run in one transaction after quiescing Google Workspace and Microsoft 365 MFA readers and account wipes.
-- Revert the application first: the Microsoft 365 reader keeps working on the restored table.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
-- Serialize with scripts/db-migrate.js before taking table or ledger locks.
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_mfa_registration_reads IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0060_google_workspace_2sv_reads.sql'
          AND checksum_sha256 = '77967929a783b7c0e80d555143d3fcb5ed32358dbfc0207f8173c0ce5d81a23e'
        FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'google_workspace_migration_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM nofries.dashboard_mfa_registration_reads WHERE source <> 'microsoft_graph') THEN
        RAISE EXCEPTION 'google_workspace_reads_not_empty';
    END IF;
END
$rollback$;
ALTER TABLE nofries.dashboard_mfa_registration_reads
    DROP CONSTRAINT dashboard_mfa_registration_reads_enforced_check,
    DROP CONSTRAINT dashboard_mfa_registration_reads_source_check,
    DROP COLUMN mfa_enforced,
    ADD CONSTRAINT dashboard_mfa_registration_reads_source_check CHECK (source = 'microsoft_graph');
DELETE FROM nofries.schema_migrations WHERE migration_id = '0060_google_workspace_2sv_reads.sql';
