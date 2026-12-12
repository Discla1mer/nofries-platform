-- G8. No web route or existing share-link grant changes. The host verifies
-- the review receipt and locks authority, source and page through commit.
CREATE FUNCTION nofries.trust_admin(t text, o text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, nofries AS $$
    SELECT t = nullif(current_setting('nofries.tenant_id',true),'')
       AND o = nullif(current_setting('nofries.organisation_id',true),'')
       AND EXISTS (SELECT FROM nofries.dashboard_membership_states m
         JOIN nofries.dashboard_organisations org USING (tenant_id,organisation_id)
         JOIN nofries.dashboard_tenants tenant USING (tenant_id)
         WHERE m.tenant_id=t AND m.organisation_id=o
           AND org.payload->>'recordStatus'='active' AND tenant.payload->>'recordStatus'='active'
           AND EXISTS (SELECT FROM jsonb_array_elements(m.payload->'memberships') member
             WHERE member->>'subjectKey'=nullif(current_setting('nofries.subject_key',true),'')
               AND member->>'status'='active' AND member->'roles' @> '["admin"]'::jsonb
               AND (member->>'validFrom')::timestamptz <= statement_timestamp()))
$$;

-- Only the four completed headline formats. The reader supplies fixed labels
-- and the self-check notice. No open-ended answers or extra JSON fields.
CREATE FUNCTION nofries.trust_checks(items jsonb, published timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT jsonb_array_length(items) BETWEEN 1 AND 4
       AND count(DISTINCT item->>'key')=jsonb_array_length(items)
       AND bool_and((jsonb_typeof(item)='object' AND item - ARRAY['key','headline','date']='{}'::jsonb
         AND jsonb_typeof(item->'date')='string'
         AND item->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
         AND (item->>'date')::timestamptz <= published
         AND CASE WHEN item->>'key'='cyber_security' THEN item->>'headline' ~ '^(100|[1-9]?[0-9])% in place$'
             WHEN item->>'key' IN ('essential_eight_ml1','nz_privacy','au_privacy') AND
                  item->>'headline' ~ '^(0|[1-9][0-9]{0,2}) of [1-9][0-9]{0,2} practices in place$'
             THEN split_part(item->>'headline',' ',1)::int <= split_part(item->>'headline',' ',3)::int
             ELSE false END) IS TRUE)
    FROM jsonb_array_elements(items) item
$$;

CREATE TABLE nofries.dashboard_trust_pages (
    tenant_id text NOT NULL, organisation_id text NOT NULL, page_id uuid PRIMARY KEY,
    token_sha256 text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[a-f0-9]{64}$'),
    content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
    document_sha256 text CHECK (document_sha256 ~ '^[a-f0-9]{64}$'),
    organisation_name text NOT NULL CHECK (length(btrim(organisation_name)) BETWEEN 1 AND 200),
    checks jsonb NOT NULL,
    published_by text NOT NULL DEFAULT current_setting('nofries.subject_key'),
    published_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
    expires_at timestamptz(3) NOT NULL,
    withdrawn_at timestamptz(3),
    CHECK (expires_at > published_at AND expires_at <= published_at + interval '720 hours'),
    CHECK (nofries.trust_checks(checks,published_at) IS TRUE),
    UNIQUE (tenant_id,organisation_id,page_id,content_sha256,document_sha256),
    FOREIGN KEY (tenant_id,organisation_id) REFERENCES nofries.dashboard_organisations
);
CREATE TABLE nofries.dashboard_trust_documents (
    tenant_id text NOT NULL, organisation_id text NOT NULL, page_id uuid PRIMARY KEY,
    content_sha256 text NOT NULL, document_sha256 text NOT NULL,
    policy_id uuid NOT NULL, version integer NOT NULL CHECK (version > 0),
    approved_at timestamptz(3) NOT NULL CHECK (isfinite(approved_at)),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
    UNIQUE (tenant_id,organisation_id,page_id,content_sha256),
    FOREIGN KEY (tenant_id,organisation_id,page_id,content_sha256,document_sha256)
        REFERENCES nofries.dashboard_trust_pages (tenant_id,organisation_id,page_id,content_sha256,document_sha256)
);
-- A page advertising a document cannot commit without its exact snapshot.
ALTER TABLE nofries.dashboard_trust_documents ADD UNIQUE (page_id,document_sha256);
ALTER TABLE nofries.dashboard_trust_pages ADD CONSTRAINT trust_document_required
    FOREIGN KEY (page_id,document_sha256) REFERENCES nofries.dashboard_trust_documents (page_id,document_sha256)
    DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE nofries.dashboard_trust_requests (
    tenant_id text NOT NULL, organisation_id text NOT NULL, page_id uuid NOT NULL,
    content_sha256 text NOT NULL, request_id uuid PRIMARY KEY,
    requested_by text NOT NULL DEFAULT current_setting('nofries.subject_key')
        CHECK (requested_by ~ '^([a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}):([a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12})$'),
    requested_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
    approved_at timestamptz(3), approved_by text, withdrawn_at timestamptz(3),
    CHECK (approved_by <> requested_by AND approved_at >= requested_at),
    FOREIGN KEY (tenant_id,organisation_id,page_id,content_sha256)
        REFERENCES nofries.dashboard_trust_documents (tenant_id,organisation_id,page_id,content_sha256)
);
CREATE UNIQUE INDEX trust_one_request ON nofries.dashboard_trust_requests
    (tenant_id,organisation_id,page_id,requested_by) WHERE withdrawn_at IS NULL;

CREATE FUNCTION nofries.guard_trust_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, nofries AS $$
DECLARE
    at_time timestamptz := date_trunc('milliseconds',clock_timestamp());
BEGIN
    IF OLD.withdrawn_at IS NOT NULL THEN RAISE EXCEPTION 'trust_withdrawn'; END IF;
    IF NEW.withdrawn_at IS NOT NULL THEN
        IF (to_jsonb(NEW)-'withdrawn_at') IS DISTINCT FROM (to_jsonb(OLD)-'withdrawn_at')
            THEN RAISE EXCEPTION 'trust_invalid_transition'; END IF;
        NEW.withdrawn_at := at_time;
    ELSIF TG_TABLE_NAME='dashboard_trust_requests' THEN
        IF OLD.approved_at IS NOT NULL OR NEW.approved_at IS NULL THEN RAISE EXCEPTION 'trust_invalid_transition'; END IF;
        PERFORM FROM nofries.dashboard_trust_pages p WHERE p.page_id=NEW.page_id
            AND p.withdrawn_at IS NULL AND p.expires_at>clock_timestamp() FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'trust_unavailable'; END IF;
        NEW.approved_at := date_trunc('milliseconds',clock_timestamp());
        NEW.approved_by := current_setting('nofries.subject_key');
    ELSE RAISE EXCEPTION 'trust_invalid_transition';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER trust_page_transition BEFORE UPDATE ON nofries.dashboard_trust_pages
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_trust_transition();
CREATE TRIGGER trust_request_transition BEFORE UPDATE ON nofries.dashboard_trust_requests
    FOR EACH ROW EXECUTE FUNCTION nofries.guard_trust_transition();

ALTER TABLE nofries.dashboard_trust_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_trust_pages FORCE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_trust_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_trust_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_trust_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE nofries.dashboard_trust_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY trust_page_admin ON nofries.dashboard_trust_pages FOR SELECT TO nofries_runtime
    USING (current_setting('nofries.trust_mode',true) IN ('publish','manage','withdraw','approve')
        AND nofries.trust_admin(tenant_id,organisation_id));
CREATE POLICY trust_page_publish ON nofries.dashboard_trust_pages FOR INSERT TO nofries_runtime
    WITH CHECK (current_setting('nofries.trust_mode',true)='publish'
        AND page_id::text=current_setting('nofries.trust_page_id',true) AND nofries.trust_admin(tenant_id,organisation_id));
CREATE POLICY trust_page_withdraw ON nofries.dashboard_trust_pages FOR UPDATE TO nofries_runtime
    -- The approval trigger takes a shared page lock. Only withdrawal can write.
    USING (current_setting('nofries.trust_mode',true) IN ('withdraw','approve') AND nofries.trust_admin(tenant_id,organisation_id)
        AND page_id::text=current_setting('nofries.trust_page_id',true) AND withdrawn_at IS NULL)
    WITH CHECK (current_setting('nofries.trust_mode',true)='withdraw' AND withdrawn_at IS NOT NULL);
CREATE POLICY trust_page_visit ON nofries.dashboard_trust_pages FOR SELECT TO nofries_runtime
    USING (current_setting('nofries.trust_mode',true)='visit'
        AND nullif(current_setting('nofries.tenant_id',true),'') IS NULL
        AND nullif(current_setting('nofries.organisation_id',true),'') IS NULL
        AND token_sha256=current_setting('nofries.trust_token_sha256',true)
        AND withdrawn_at IS NULL AND expires_at>clock_timestamp());

-- SELECT FOR SHARE also requires an UPDATE policy. Permit row locks only
-- on a row visible to this token. No visitor mode passes a write check.
CREATE POLICY trust_visit_lock ON nofries.dashboard_trust_pages FOR UPDATE TO nofries_runtime
    USING (current_setting('nofries.trust_mode',true)='visit'
        AND token_sha256=current_setting('nofries.trust_token_sha256',true)
        AND withdrawn_at IS NULL AND expires_at>clock_timestamp()) WITH CHECK (false);

CREATE POLICY trust_document_publish ON nofries.dashboard_trust_documents FOR INSERT TO nofries_runtime
    WITH CHECK (current_setting('nofries.trust_mode',true)='publish'
        AND EXISTS (SELECT FROM nofries.dashboard_trust_pages p WHERE p.page_id=dashboard_trust_documents.page_id
            AND p.published_by=current_setting('nofries.subject_key',true)
            AND p.page_id::text=current_setting('nofries.trust_page_id',true)
            AND p.published_at>=date_trunc('milliseconds',transaction_timestamp())
            AND p.published_at>=approved_at AND p.withdrawn_at IS NULL AND p.expires_at>clock_timestamp()));
CREATE POLICY trust_document_read ON nofries.dashboard_trust_documents FOR SELECT TO nofries_runtime
    USING (EXISTS (SELECT FROM nofries.dashboard_trust_pages p WHERE p.page_id=dashboard_trust_documents.page_id
        AND p.withdrawn_at IS NULL AND p.expires_at>clock_timestamp())
        AND EXISTS (SELECT FROM nofries.dashboard_trust_requests r WHERE r.page_id=dashboard_trust_documents.page_id
            AND r.request_id::text=current_setting('nofries.trust_request_id',true) AND r.withdrawn_at IS NULL
            AND (current_setting('nofries.trust_mode',true) IN ('manage','approve')
                OR (r.approved_at IS NOT NULL AND r.requested_by=current_setting('nofries.subject_key',true)))));

CREATE POLICY trust_request_admin ON nofries.dashboard_trust_requests FOR SELECT TO nofries_runtime
    USING (current_setting('nofries.trust_mode',true) IN ('manage','approve','withdraw')
        AND nofries.trust_admin(tenant_id,organisation_id));
CREATE POLICY trust_request_visitor ON nofries.dashboard_trust_requests FOR SELECT TO nofries_runtime
    USING (current_setting('nofries.trust_mode',true)='visit'
        AND requested_by=current_setting('nofries.subject_key',true)
        AND request_id::text=current_setting('nofries.trust_request_id',true)
        AND EXISTS (SELECT FROM nofries.dashboard_trust_pages p WHERE p.page_id=dashboard_trust_requests.page_id));
CREATE POLICY trust_request_lock ON nofries.dashboard_trust_requests FOR UPDATE TO nofries_runtime
    USING (current_setting('nofries.trust_mode',true)='visit' AND withdrawn_at IS NULL
        AND request_id::text=current_setting('nofries.trust_request_id',true)
        AND requested_by=current_setting('nofries.subject_key',true)) WITH CHECK (false);
CREATE POLICY trust_request_create ON nofries.dashboard_trust_requests FOR INSERT TO nofries_runtime
    WITH CHECK (current_setting('nofries.trust_mode',true)='visit'
        AND EXISTS (SELECT FROM nofries.dashboard_trust_pages p WHERE p.page_id=dashboard_trust_requests.page_id
            AND p.document_sha256 IS NOT NULL AND p.content_sha256=dashboard_trust_requests.content_sha256
            AND p.tenant_id=dashboard_trust_requests.tenant_id AND p.organisation_id=dashboard_trust_requests.organisation_id));
CREATE POLICY trust_request_decide ON nofries.dashboard_trust_requests FOR UPDATE TO nofries_runtime
    USING (nofries.trust_admin(tenant_id,organisation_id) AND withdrawn_at IS NULL
        AND page_id::text=current_setting('nofries.trust_page_id',true)
        AND request_id::text=current_setting('nofries.trust_request_id',true)
        AND (current_setting('nofries.trust_mode',true)='withdraw'
            OR (current_setting('nofries.trust_mode',true)='approve' AND approved_at IS NULL)))
    WITH CHECK (CASE current_setting('nofries.trust_mode',true)
        WHEN 'withdraw' THEN withdrawn_at IS NOT NULL
        WHEN 'approve' THEN withdrawn_at IS NULL AND approved_at IS NOT NULL ELSE false END);

CREATE POLICY trust_page_wipe ON nofries.dashboard_trust_pages FOR ALL TO nofries_account_wipe
    USING (tenant_id=nullif(current_setting('nofries.wipe_tenant_id',true),'')) WITH CHECK (false);
CREATE POLICY trust_document_wipe ON nofries.dashboard_trust_documents FOR ALL TO nofries_account_wipe
    USING (tenant_id=nullif(current_setting('nofries.wipe_tenant_id',true),'')) WITH CHECK (false);
CREATE POLICY trust_request_wipe ON nofries.dashboard_trust_requests FOR ALL TO nofries_account_wipe
    USING (tenant_id=nullif(current_setting('nofries.wipe_tenant_id',true),'')) WITH CHECK (false);
REVOKE ALL ON FUNCTION nofries.guard_trust_transition(), nofries.trust_admin(text,text),
    nofries.trust_checks(jsonb,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION nofries.trust_admin(text,text), nofries.trust_checks(jsonb,timestamptz) TO nofries_runtime;
REVOKE ALL ON nofries.dashboard_trust_pages, nofries.dashboard_trust_documents, nofries.dashboard_trust_requests
    FROM PUBLIC, nofries_runtime, nofries_account_wipe;
GRANT SELECT, INSERT (tenant_id,organisation_id,page_id,token_sha256,content_sha256,document_sha256,organisation_name,checks,expires_at),
    UPDATE (withdrawn_at) ON nofries.dashboard_trust_pages TO nofries_runtime;
GRANT SELECT, INSERT ON nofries.dashboard_trust_documents TO nofries_runtime;
GRANT SELECT, INSERT (tenant_id,organisation_id,page_id,content_sha256,request_id), UPDATE (approved_at,withdrawn_at)
    ON nofries.dashboard_trust_requests TO nofries_runtime;
GRANT SELECT (tenant_id), DELETE ON nofries.dashboard_trust_pages, nofries.dashboard_trust_documents,
    nofries.dashboard_trust_requests TO nofries_account_wipe;
