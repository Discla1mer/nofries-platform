-- Run in one transaction after consumers stop. Retain any populated tables.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_trust_pages, nofries.dashboard_trust_documents,
    nofries.dashboard_trust_requests IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
    PERFORM FROM nofries.schema_migrations WHERE migration_id='0070_trust_pages.sql'
        AND checksum_sha256='c92d35e9d603d29542845a4359587bc4f5a39d04c9b922a7f683a87be6a8f9af' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'trust_migration_mismatch'; END IF;
    IF EXISTS (SELECT FROM nofries.dashboard_trust_pages)
       OR EXISTS (SELECT FROM nofries.dashboard_trust_documents)
       OR EXISTS (SELECT FROM nofries.dashboard_trust_requests)
       THEN RAISE EXCEPTION 'trust_storage_in_use'; END IF;
END
$empty$;
DROP TABLE nofries.dashboard_trust_requests, nofries.dashboard_trust_documents, nofries.dashboard_trust_pages;
DROP FUNCTION nofries.guard_trust_transition(), nofries.trust_admin(text,text), nofries.trust_checks(jsonb,timestamptz);
DELETE FROM nofries.schema_migrations WHERE migration_id='0070_trust_pages.sql';
