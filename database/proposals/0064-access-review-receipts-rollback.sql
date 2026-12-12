-- Release owner: stop readers/writers and restore the earlier wipe implementation first.
-- Run as migration owner inside one transaction. Never discard issued receipts to downgrade.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off; -- Fail if a policy would hide rows from the emptiness check.
SELECT pg_advisory_xact_lock(1313822278, 1); -- Same lock as the migration runner.
LOCK TABLE nofries.dashboard_access_review_receipts IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0064_access_review_receipts.sql'
        AND checksum_sha256 = '5d64e75157de7aa8a06a3e4211588a679c39c02c9e037e28a3012d34806dc317' FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'access_review_receipt_migration_mismatch';
    END IF;
    IF EXISTS (SELECT FROM nofries.dashboard_access_review_receipts) THEN
        RAISE EXCEPTION 'access_review_receipts_in_use';
    END IF;
END
$empty$;
DROP TABLE nofries.dashboard_access_review_receipts;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0064_access_review_receipts.sql';
