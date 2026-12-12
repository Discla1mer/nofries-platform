-- Run inside a transaction on the migration connection after stopping consumers
-- and restoring the earlier wipe code. Never discard an assignment or read log.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off; -- Error if row security would hide any rows.
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_auditor_reads, nofries.dashboard_auditor_assignments IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations WHERE migration_id = '0067_auditor_assignments.sql'
        AND checksum_sha256 = '6f0a2e121d6f9143b12ac75e2847eacfe2aaf821e44225b40ee7879794fbaeac' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'auditor_migration_mismatch'; END IF;
    IF EXISTS (SELECT FROM nofries.dashboard_auditor_assignments) OR EXISTS (SELECT FROM nofries.dashboard_auditor_reads)
        THEN RAISE EXCEPTION 'auditor_storage_in_use'; END IF;
END
$empty$;
DROP TABLE nofries.dashboard_auditor_reads, nofries.dashboard_auditor_assignments;
DROP FUNCTION nofries.guard_auditor_assignment();
DELETE FROM nofries.schema_migrations WHERE migration_id = '0067_auditor_assignments.sql';
