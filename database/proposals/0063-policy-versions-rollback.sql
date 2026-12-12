-- Release owner: stop readers/writers and restore the earlier wipe implementation first.
-- Run as migration owner inside one transaction. Never discard working documents to downgrade.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off; -- Fail if a policy would hide rows from the emptiness check.
SELECT pg_advisory_xact_lock(1313822278, 1); -- Same lock as the migration runner.
LOCK TABLE nofries.dashboard_policy_versions IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0063_dashboard_policy_versions.sql'
        AND checksum_sha256 = 'a154efd0d628f19ac9ec7091c50980121d584ff01c2239a5abc9f3089271023f' FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'policy_version_migration_mismatch';
    END IF;
    IF EXISTS (SELECT FROM nofries.dashboard_policy_versions) THEN
        RAISE EXCEPTION 'policy_versions_in_use';
    END IF;
END
$empty$;
DROP TABLE nofries.dashboard_policy_versions;
DROP FUNCTION nofries.policy_version_update();
DELETE FROM nofries.schema_migrations WHERE migration_id = '0063_dashboard_policy_versions.sql';
