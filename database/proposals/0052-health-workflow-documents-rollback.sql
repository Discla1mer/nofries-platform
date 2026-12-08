-- Release owner: stop readers/writers and restore the earlier wipe implementation first.
-- Run as migration owner inside one transaction. Never discard working documents to downgrade.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off; -- Fail if a policy would hide rows from the emptiness check.
SELECT pg_advisory_xact_lock(1313822278, 1); -- Same lock as the migration runner.
LOCK TABLE nofries.dashboard_health_documents IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0052_health_workflow_documents.sql'
        AND checksum_sha256 = '15aed11940a2259ee81b34b6c51de773e424d12e24304292d9f2880c718e2247' FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'health_document_migration_mismatch';
    END IF;
    IF EXISTS (SELECT FROM nofries.dashboard_health_documents) THEN
        RAISE EXCEPTION 'health_documents_in_use';
    END IF;
END
$empty$;
DROP TABLE nofries.dashboard_health_documents;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0052_health_workflow_documents.sql';
