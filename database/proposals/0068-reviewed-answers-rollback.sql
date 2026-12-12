-- Run only in one transaction with application consumers stopped.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off; -- fail if any drafts could be hidden
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_reviewed_answers IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations WHERE migration_id = '0068_reviewed_answers.sql'
        AND checksum_sha256 = '0e881f001d44df7b463e9b3c74ebb5f8758c5eee38c3123b6a6370055eed6672' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'reviewed_answers_migration_mismatch'; END IF;
    IF EXISTS (SELECT FROM nofries.dashboard_reviewed_answers)
        THEN RAISE EXCEPTION 'reviewed_answers_in_use'; END IF;
END
$empty$;
DROP TABLE nofries.dashboard_reviewed_answers;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0068_reviewed_answers.sql';
