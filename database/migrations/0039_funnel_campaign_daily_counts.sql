-- 0039: #784 which ad campaign produced visits and sign-ups, as daily totals only.
-- One row per NZ calendar day (Pacific/Auckland, computed by the writer), campaign
-- label and step. The label is the "source/medium/campaign" text already kept in
-- the visitor's own browser tab from the ad link (#402, #483); click identifiers
-- such as fbclid are never part of it.
-- There is deliberately no tenant, account, organisation, subject, IP, user-agent,
-- referrer, cookie or click-id column: rows are site-wide totals and cannot
-- identify a visitor or be linked to an account.
-- Only steps that can carry the label are listed: the four the browser reports
-- and enquiry_sent, where the label arrives with the enquiry itself.
-- A day holds at most 60 different labels, so made-up labels cannot grow the
-- table without bound; further new labels that day are refused and skipped.
-- nofries_runtime may SELECT, INSERT and UPDATE (count) only. It has no DELETE,
-- TRUNCATE or key UPDATE. RLS is enabled and forced; the runtime policies are
-- permissive because the rows carry no tenant scope to bind.
-- Nothing writes to the table until the writer ships behind its own default-off flag.
-- Forward-only. Rollback: DROP TABLE nofries.funnel_campaign_daily_counts (the
-- policies, trigger and grants go with it), DROP FUNCTION
-- nofries.cap_funnel_campaign_labels(), and remove the ledger entry.
DO $precheck$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nofries_runtime')
        OR to_regclass('nofries.funnel_campaign_daily_counts') IS NOT NULL THEN
        RAISE EXCEPTION 'funnel_campaign_daily_counts_precondition';
    END IF;
END
$precheck$;

CREATE TABLE nofries.funnel_campaign_daily_counts (
    day date NOT NULL,
    campaign text NOT NULL CHECK (campaign ~ '^[a-z0-9._-]{1,40}/[a-z0-9._-]{0,40}/[a-z0-9._-]{0,40}$'),
    event text NOT NULL CHECK (event IN ('visit','signup_started','first_answer','result_viewed','enquiry_sent')),
    count bigint NOT NULL DEFAULT 0 CHECK (count BETWEEN 0 AND 10000000),
    PRIMARY KEY (day, campaign, event)
);

-- At most 60 different labels a day. A label already counted that day may add
-- its other steps. Concurrent first inserts can pass the check together, so the
-- bound is approximate by a few labels; it is a growth limit, not a count.
CREATE FUNCTION nofries.cap_funnel_campaign_labels() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $cap$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM nofries.funnel_campaign_daily_counts
            WHERE day = NEW.day AND campaign = NEW.campaign)
        AND (SELECT count(DISTINCT campaign) FROM nofries.funnel_campaign_daily_counts
            WHERE day = NEW.day) >= 60 THEN
        RAISE EXCEPTION 'funnel_campaign_label_limit' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$cap$;
CREATE TRIGGER cap_funnel_campaign_labels BEFORE INSERT ON nofries.funnel_campaign_daily_counts
    FOR EACH ROW EXECUTE FUNCTION nofries.cap_funnel_campaign_labels();

ALTER TABLE nofries.funnel_campaign_daily_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.funnel_campaign_daily_counts FORCE ROW LEVEL SECURITY;
CREATE POLICY funnel_campaign_daily_counts_runtime_select ON nofries.funnel_campaign_daily_counts
    FOR SELECT TO nofries_runtime
    USING (true);
CREATE POLICY funnel_campaign_daily_counts_runtime_insert ON nofries.funnel_campaign_daily_counts
    FOR INSERT TO nofries_runtime
    WITH CHECK (true);
CREATE POLICY funnel_campaign_daily_counts_runtime_update ON nofries.funnel_campaign_daily_counts
    FOR UPDATE TO nofries_runtime
    USING (true)
    WITH CHECK (true);
REVOKE ALL ON nofries.funnel_campaign_daily_counts FROM PUBLIC, nofries_runtime;
REVOKE ALL ON FUNCTION nofries.cap_funnel_campaign_labels() FROM PUBLIC, nofries_runtime;
GRANT SELECT, INSERT ON nofries.funnel_campaign_daily_counts TO nofries_runtime;
GRANT UPDATE (count) ON nofries.funnel_campaign_daily_counts TO nofries_runtime;
