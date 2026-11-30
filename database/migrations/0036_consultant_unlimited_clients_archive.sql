-- 0036, owner approved 30 Nov 2026 (Joel): the consultant package.
-- #721: consultants get unlimited client organisations. guard_starter_scope()
-- drops the 0019 count of three activated clients (starter_client_limit) and
-- keeps the account lock and READ COMMITTED check, so client activations of one
-- account still run one after the other. dashboard_starter_scopes_ordinal_bound
-- widens from 0-12 to 0-200, which is now only an abuse ceiling.
-- #730: archive a client. dashboard_starter_scopes gains archived_at, set and
-- cleared only by the owning subject on an activated, undiscarded client scope
-- (policy starter_scopes_archive, UPDATE grant on archived_at only). This
-- migration only records the archive marker; it deletes and revokes nothing.
-- Hiding archived clients in the app is separate work. Every other 0019 guard
-- rule is kept unchanged.
-- The archive policy makes an owner's activated client row visible to its
-- UPDATE; the guard still refuses any change but archived_at there
-- (starter_scope_transition_invalid), and the app's activation UPDATE keeps
-- filtering activation IS NULL.
-- Forward-only, idempotent, rewrites no rows. Rollback, only while no row is
-- archived and no ordinal exceeds 12: restore the 0019 guard, drop
-- starter_scopes_archive, revoke the column grant, drop the archive check,
-- restore the 0-12 bound, drop the column.
-- App rollback hazard: once any consultant has more than 12 client
-- reservations, application code from before #721 refuses that starter account
-- record (more than 1 + 12 organisations) as starter_record_invalid, so do not
-- roll the app back past this release after that point.
DO $precheck$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'nofries.dashboard_starter_scopes'::regclass
               AND conname = 'dashboard_starter_scopes_ordinal_bound')
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'nofries.dashboard_starter_scopes'::regclass
               AND attname = 'discarded_at' AND NOT attisdropped) THEN
        RAISE EXCEPTION 'consultant_package_precondition: migration 0019 is not applied';
    END IF;
END
$precheck$;

ALTER TABLE nofries.dashboard_starter_scopes ADD COLUMN IF NOT EXISTS archived_at timestamptz;

DO $bound$
DECLARE table_oid oid := 'nofries.dashboard_starter_scopes'::regclass;
BEGIN
    IF pg_catalog.pg_get_constraintdef((SELECT oid FROM pg_catalog.pg_constraint
            WHERE conrelid = table_oid AND conname = 'dashboard_starter_scopes_ordinal_bound')) LIKE '%ordinal <= 12%' THEN
        ALTER TABLE nofries.dashboard_starter_scopes DROP CONSTRAINT dashboard_starter_scopes_ordinal_bound;
        ALTER TABLE nofries.dashboard_starter_scopes ADD CONSTRAINT dashboard_starter_scopes_ordinal_bound
            CHECK (ordinal BETWEEN 0 AND 200 AND (account_type = 'consultant' OR ordinal = 0));
    ELSIF pg_catalog.pg_get_constraintdef((SELECT oid FROM pg_catalog.pg_constraint
            WHERE conrelid = table_oid AND conname = 'dashboard_starter_scopes_ordinal_bound')) NOT LIKE '%ordinal <= 200%' THEN
        RAISE EXCEPTION 'starter_ordinal_bound_drift';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = table_oid AND conname = 'dashboard_starter_scopes_archive_client') THEN
        ALTER TABLE nofries.dashboard_starter_scopes ADD CONSTRAINT dashboard_starter_scopes_archive_client
            CHECK (archived_at IS NULL OR activation IS NOT NULL AND ordinal > 0 AND discarded_at IS NULL);
    END IF;
END
$bound$;

CREATE OR REPLACE FUNCTION nofries.guard_starter_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $guard$
DECLARE start_at timestamptz; stop_at timestamptz; actual_at timestamptz; a jsonb; grant_value jsonb; membership_value jsonb; consent jsonb; usage_value jsonb;
BEGIN
    -- 0036 (#730): archive or restore an activated client. The only change is
    -- archived_at, made by the owning subject; nothing is deleted.
    IF OLD.archived_at IS DISTINCT FROM NEW.archived_at THEN
        IF (to_jsonb(NEW)-'archived_at') IS DISTINCT FROM (to_jsonb(OLD)-'archived_at')
            OR OLD.activation IS NULL OR OLD.ordinal < 1 OR OLD.discarded_at IS NOT NULL
            OR NOT (NEW.subject_key = NULLIF(current_setting('nofries.subject_key',true),'')) IS TRUE
            OR NEW.archived_at IS NOT NULL AND (OLD.archived_at IS NOT NULL
                OR NOT (NEW.archived_at >= date_trunc('milliseconds',transaction_timestamp())
                    AND NEW.archived_at <= clock_timestamp()) IS TRUE) THEN
            RAISE EXCEPTION 'starter_scope_archive_invalid';
        END IF;
        RETURN NEW;
    END IF;
    -- Discard: the only change is discarded_at, set once by the owning subject
    -- on a client draft that has not been activated.
    IF OLD.discarded_at IS NULL AND NEW.discarded_at IS NOT NULL THEN
        IF (to_jsonb(NEW)-'discarded_at') IS DISTINCT FROM (to_jsonb(OLD)-'discarded_at')
            OR OLD.activation IS NOT NULL OR OLD.ordinal < 1
            OR NOT (NEW.subject_key = NULLIF(current_setting('nofries.subject_key',true),'')
                AND NEW.discarded_at >= date_trunc('milliseconds',transaction_timestamp())
                AND NEW.discarded_at <= clock_timestamp()) IS TRUE THEN
            RAISE EXCEPTION 'starter_scope_discard_invalid';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW)-'activation') IS DISTINCT FROM (to_jsonb(OLD)-'activation')
        OR OLD.activation IS NOT NULL OR NEW.activation IS NULL THEN
        RAISE EXCEPTION 'starter_scope_transition_invalid';
    END IF;
    IF OLD.discarded_at IS NOT NULL THEN RAISE EXCEPTION 'starter_scope_discarded'; END IF;
    a := NEW.activation;
    -- Lock the account row before counting so two client activations of one
    -- account run one after the other. Under READ COMMITTED each statement in
    -- this function takes a new snapshot, so the count below sees any
    -- activation committed while this transaction waited for the lock. A
    -- REPEATABLE READ or SERIALIZABLE snapshot would not, so they are refused.
    SELECT activated_at INTO start_at FROM nofries.dashboard_starter_accounts
        WHERE account_id = NEW.account_id AND subject_key = NEW.subject_key FOR UPDATE;
    IF NEW.ordinal > 0 THEN
        IF current_setting('transaction_isolation') <> 'read committed' THEN
            RAISE EXCEPTION 'starter_activation_isolation_invalid';
        END IF;
        -- 0036 (#721, owner decision 29 Nov 2026): no product limit on activated
        -- clients. The ordinal bound (0 to 200) is the abuse ceiling.
    END IF;
    stop_at := start_at + interval '336 hours';
    actual_at := (a->>'occurredAt')::timestamptz;
    -- An organisation activated after the account's recorded period records the
    -- same 336-hour period from its own activation; before it, the shared end.
    IF actual_at >= stop_at THEN stop_at := actual_at + interval '336 hours'; END IF;
    IF NOT (start_at IS NOT NULL AND actual_at >= date_trunc('milliseconds',transaction_timestamp()) AND actual_at <= clock_timestamp()
        AND actual_at >= start_at
        AND a->>'planId' = 'nf-starter-2026-09-r1'
        AND a->>'subjectKey' = NEW.subject_key
        AND a->>'bindingId' = NEW.binding_id::text
        AND a->'scope' = jsonb_build_object('tenantId',NEW.tenant_id,'organisationId',NEW.organisation_id)
        AND (a->>'validFrom')::timestamptz = start_at AND (a->>'validUntil')::timestamptz = stop_at
        AND a#>>'{admission,authorityId}' = NEW.authority_id::text
        AND a#>>'{admission,payload,decision}' = 'eligible'
        AND a#>'{admission,revision}' = '0'::jsonb
        AND a#>>'{admission,payload,actorSubjectKey}' = NEW.subject_key
        AND a#>'{admission,scope}' = a->'scope'
        AND (a#>>'{admission,payload,validFrom}')::timestamptz = actual_at
        AND (a#>>'{admission,payload,validUntil}')::timestamptz = stop_at) IS TRUE THEN
        RAISE EXCEPTION 'starter_activation_invalid';
    END IF;
    -- Independently bound the canonical product being admitted by this lane.
    SELECT payload->'grants' INTO grant_value FROM nofries.dashboard_entitlement_states
        WHERE tenant_id = NEW.tenant_id AND organisation_id = NEW.organisation_id;
    SELECT payload->'memberships' INTO membership_value FROM nofries.dashboard_membership_states
        WHERE tenant_id = NEW.tenant_id AND organisation_id = NEW.organisation_id;
    SELECT payload->'receipt' INTO consent FROM nofries.signup_acceptance_receipts
        WHERE tenant_id = NEW.tenant_id AND organisation_id = NEW.organisation_id
        AND invitation_id = NEW.preparation->>'invitationId' AND subject_key = NEW.subject_key;
    SELECT payload->'counters' INTO usage_value FROM nofries.dashboard_usage
        WHERE tenant_id = NEW.tenant_id AND organisation_id = NEW.organisation_id
        AND grant_id = NEW.preparation#>>'{slot,grantId}';
    IF NOT (jsonb_array_length(grant_value) = 1
        AND consent = a->'acceptance'
        AND consent->>'termsVersion' = 'nf-dashboard-2026-09-r2'
        AND consent->>'termsDigest' = '257fdd66a5359392428c0e5f16734a7ac64ff886e9b359218e4e87b4c7f68acc'
        AND consent->>'scheduleId' = NEW.preparation#>>'{schedule,scheduleId}'
        AND consent->>'scheduleDigest' = NEW.preparation#>>'{schedule,scheduleDigest}'
        AND consent->>'status' = 'pending_admission' AND consent->'dashboardAccess' = 'false'::jsonb
        AND usage_value = '{"assessment_runs":0,"memberships":1,"ai_requests":0,"evidence_bytes":0,"report_exports":0}'::jsonb
        AND grant_value#>>'{0,grantId}' = NEW.preparation#>>'{slot,grantId}'
        AND grant_value#>>'{0,agreementRef}' = consent->>'scheduleId'
        AND grant_value#>>'{0,code}' = 'dashboard_score' AND grant_value#>>'{0,status}' = 'active'
        AND (grant_value#>>'{0,validFrom}')::timestamptz = start_at
        AND (grant_value#>>'{0,validUntil}')::timestamptz = stop_at
        AND grant_value#>'{0,limits}' = '{"assessment_runs":5,"memberships":1,"ai_requests":0,"evidence_bytes":0,"report_exports":0}'::jsonb
        AND grant_value#>'{0,modules}' @> '["overview","cyber_security","improvement_plan"]'::jsonb
        AND jsonb_array_length(grant_value#>'{0,modules}') = 3
        AND grant_value#>'{0,actions}' = '[]'::jsonb AND grant_value#>'{0,coverage}' = '[]'::jsonb
        AND jsonb_array_length(membership_value) = 1
        AND membership_value#>>'{0,subjectKey}' = NEW.subject_key
        AND membership_value#>>'{0,status}' = 'active'
        AND membership_value#>'{0,roles}' = '["admin"]'::jsonb
        AND (membership_value#>>'{0,validFrom}')::timestamptz = actual_at
        AND (membership_value#>>'{0,validUntil}')::timestamptz = stop_at) IS TRUE THEN
        RAISE EXCEPTION 'starter_product_invalid';
    END IF;
    RETURN NEW;
END
$guard$;


DROP POLICY IF EXISTS starter_scopes_archive ON nofries.dashboard_starter_scopes;
CREATE POLICY starter_scopes_archive ON nofries.dashboard_starter_scopes FOR UPDATE TO nofries_runtime
    USING (subject_key = NULLIF(current_setting('nofries.subject_key',true),'')
        AND tenant_id = NULLIF(current_setting('nofries.tenant_id',true),'')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id',true),'')
        AND ordinal > 0 AND activation IS NOT NULL AND discarded_at IS NULL)
    WITH CHECK (subject_key = NULLIF(current_setting('nofries.subject_key',true),'')
        AND tenant_id = NULLIF(current_setting('nofries.tenant_id',true),'')
        AND organisation_id = NULLIF(current_setting('nofries.organisation_id',true),'')
        AND ordinal > 0 AND activation IS NOT NULL AND discarded_at IS NULL);
GRANT UPDATE (archived_at) ON nofries.dashboard_starter_scopes TO nofries_runtime;
