SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off; -- Refuse an incomplete emptiness check.
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_risk_reviews IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations WHERE migration_id = '0065_dashboard_risk_reviews.sql'
        AND checksum_sha256 = 'fea8c4242c0dfe7edee1cf7268a5dac1b9b47ed44d9b72f88330b894692fadcc' FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'risk_review_migration_mismatch';
    END IF;
    IF EXISTS (SELECT FROM nofries.dashboard_risk_reviews) THEN
        RAISE check_violation USING MESSAGE='risk_reviews_in_use';
    END IF;
END
$empty$;
DROP TABLE nofries.dashboard_risk_reviews;
DROP FUNCTION nofries.guard_risk_review();
DELETE FROM nofries.schema_migrations WHERE migration_id = '0065_dashboard_risk_reviews.sql';
