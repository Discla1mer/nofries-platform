-- Run in a transaction with writers stopped. Restore the 0050 guard only before risk data exists.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
SELECT pg_advisory_xact_lock(1313822278, 1);
LOCK TABLE nofries.dashboard_tool_records IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
    PERFORM 1 FROM nofries.schema_migrations WHERE migration_id = '0069_supplier_review_risk.sql'
        AND checksum_sha256 = '9e71ba1c85a8321c1ac47844c33dc4e839e64796ac977804e7c59120e3cc1a04' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'supplier_risk_migration_mismatch'; END IF;
    IF EXISTS (SELECT FROM nofries.dashboard_tool_records WHERE record_kind = 'supplier_review' AND payload ? 'risk')
        THEN RAISE EXCEPTION 'supplier_risk_in_use'; END IF;
END
$check$;

CREATE OR REPLACE FUNCTION nofries.guard_supplier_review() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    doc jsonb := NEW.payload;
    keys text[] := ARRAY['vendor','product','plan','instance','intendedUse','decision','layers'];
    categories text[] := ARRAY['identity','data','sharing','visibility','recovery'];
    observed_keys text[] := ARRAY['result','basis','reviewedOn','reviewDue'];
    field text;
    label text;
    layer text;
    entries jsonb;
    entry jsonb;
    basis_options text[];
    trimmed_chars text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
    IF NOT (doc ?& keys) OR doc - keys <> '{}' OR
        doc->>'decision' NOT IN ('approved','approved_with_restrictions','needs_review','not_approved_for_this_use')
        OR jsonb_typeof(doc->'decision') <> 'string' THEN
        RAISE check_violation USING MESSAGE = 'supplier_review_fields_invalid';
    END IF;
    FOREACH field IN ARRAY ARRAY['vendor','product','plan','instance','intendedUse'] LOOP
        label := doc->>field;
        -- Supplementary characters count twice toward the form's UTF-16 limit.
        IF jsonb_typeof(doc->field) <> 'string' OR length(label)
            + length(regexp_replace(label COLLATE "C", U&'[^\+010000-\+10FFFF]', '', 'g')) NOT BETWEEN 1 AND 80
            OR btrim(label, trimmed_chars) <> label OR label COLLATE "C" ~ '[[:cntrl:]]' THEN
            RAISE check_violation USING MESSAGE = 'supplier_review_label_invalid';
        END IF;
        IF TG_OP = 'UPDATE' AND OLD.payload->field IS DISTINCT FROM doc->field THEN
            RAISE check_violation USING MESSAGE = 'supplier_review_scope_immutable';
        END IF;
    END LOOP;
    IF jsonb_typeof(doc->'layers') <> 'object' OR NOT (doc->'layers' ?& ARRAY['vendor','settings','outside'])
        OR (doc->'layers') - ARRAY['vendor','settings','outside'] <> '{}' THEN
        RAISE check_violation USING MESSAGE = 'supplier_review_layers_invalid';
    END IF;
    FOREACH layer IN ARRAY ARRAY['vendor','settings','outside'] LOOP
        basis_options := CASE layer WHEN 'vendor' THEN ARRAY['plan_guide','service_terms','supplier_statement']
            WHEN 'settings' THEN ARRAY['reviewed_settings','admin_report']
            ELSE ARRAY['reviewed_public_document','reviewed_existing_capture'] END;
        entries := doc->'layers'->layer;
        IF jsonb_typeof(entries) <> 'object' OR NOT (entries ?& categories) OR entries - categories <> '{}' THEN
            RAISE check_violation USING MESSAGE = 'supplier_review_categories_invalid';
        END IF;
        FOREACH field IN ARRAY categories LOOP
            entry := entries->field;
            IF entry = '{"result":"unknown"}' THEN CONTINUE; END IF;
            IF jsonb_typeof(entry) <> 'object' OR NOT (entry ?& observed_keys) OR entry - observed_keys <> '{}'
                OR (entry->>'result' IN ('pass','partial','fail') AND entry->>'basis' = ANY(basis_options)
                    AND entry->>'reviewedOn' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                    AND entry->>'reviewDue' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                    AND pg_input_is_valid(entry->>'reviewedOn','date') AND pg_input_is_valid(entry->>'reviewDue','date')
                    AND (entry->>'reviewDue') COLLATE "C" > (entry->>'reviewedOn') COLLATE "C") IS NOT TRUE THEN
                RAISE check_violation USING MESSAGE = 'supplier_review_observation_invalid';
            END IF;
        END LOOP;
    END LOOP;
    RETURN NEW;
END;
$$;

DELETE FROM nofries.schema_migrations WHERE migration_id = '0069_supplier_review_risk.sql';
