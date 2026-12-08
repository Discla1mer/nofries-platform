-- Release owner only. Run inside one transaction after stopping all writers and
-- restoring the earlier wipe implementation. Protect against concurrent inserts.
SET LOCAL lock_timeout = '2s';
LOCK TABLE nofries.dashboard_obligation_profiles, nofries.dashboard_obligation_links,
    nofries.dashboard_obligation_reviews IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
    IF EXISTS (SELECT FROM nofries.dashboard_obligation_profiles)
        OR EXISTS (SELECT FROM nofries.dashboard_obligation_links)
        OR EXISTS (SELECT FROM nofries.dashboard_obligation_reviews) THEN
        RAISE EXCEPTION 'obligation_storage_in_use';
    END IF;
END
$empty$;
DROP TABLE nofries.dashboard_obligation_reviews;
DROP TABLE nofries.dashboard_obligation_links;
DROP TABLE nofries.dashboard_obligation_profiles;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0049_obligation_reviews.sql';
