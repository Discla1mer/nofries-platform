-- Run in one transaction after quiescing staff colleague adds, colleague sign-up joins and account wipes.
-- Revoke every live row through the normal revoke first, so memberships end; this
-- inverse then refuses while any row remains. Revert the wipe manifest with the
-- application before resuming account operations. The capability role stays: drop it
-- only after checking all databases and removing any separately authorised login membership.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
-- Serialize with scripts/db-migrate.js before taking table or ledger locks.
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_colleague_invitations IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations
        WHERE migration_id = '0057_colleague_invitations.sql'
          AND checksum_sha256 = 'a83764f6cff86991f83160d85ebb9f2c72390dbf50dc939eb24e3fdc9cb0afb2'
        FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'colleague_invitation_migration_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM nofries.dashboard_colleague_invitations) THEN
        RAISE EXCEPTION 'colleague_invitations_not_empty';
    END IF;
END
$rollback$;
DROP POLICY colleague_admission_insert ON nofries.dashboard_admission_decisions;
DROP POLICY colleague_authority_insert ON nofries.dashboard_admission_authorities;
DROP TABLE nofries.dashboard_colleague_invitations;
DROP FUNCTION nofries.guard_colleague_invitation();
REVOKE USAGE ON SCHEMA nofries FROM nofries_colleague_inviter;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0057_colleague_invitations.sql';
