-- One paid working review per active vendor, product, plan and instance in an organisation.
-- Install and inverse order: docs/tool-records-storage-rollout.md.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE nofries.dashboard_tool_records
    DROP CONSTRAINT dashboard_tool_records_module_key_check,
    DROP CONSTRAINT dashboard_tool_records_record_kind_check,
    ADD CONSTRAINT dashboard_tool_records_module_key_check CHECK (module_key IN (
        'ai_governance', 'it_optimisation', 'essential_eight_ml1', 'nz_privacy', 'au_privacy', 'supplier_review'
    )),
    ADD CONSTRAINT dashboard_tool_records_record_kind_check CHECK (record_kind IN (
        'answers', 'ai_tool', 'device_group', 'licence', 'subscription', 'supplier_review'
    )),
    ADD CONSTRAINT supplier_review_module_kind CHECK (
        ((module_key = 'supplier_review') = (record_kind = 'supplier_review'))
        AND (record_kind <> 'supplier_review' OR display_order BETWEEN 1 AND 9007199254740991)
    );

-- Validate scope and evidence metadata before the first writer.
CREATE FUNCTION nofries.guard_supplier_review() RETURNS trigger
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

CREATE TRIGGER validate_supplier_review BEFORE INSERT OR UPDATE OF payload ON nofries.dashboard_tool_records
    FOR EACH ROW WHEN (NEW.record_kind = 'supplier_review') EXECUTE FUNCTION nofries.guard_supplier_review();
REVOKE ALL ON FUNCTION nofries.guard_supplier_review() FROM PUBLIC;

CREATE UNIQUE INDEX dashboard_tool_records_active_supplier_scope
    ON nofries.dashboard_tool_records (tenant_id, organisation_id,
        lower(payload->>'vendor'), lower(payload->>'product'), lower(payload->>'plan'), lower(payload->>'instance'))
    WHERE record_kind = 'supplier_review' AND NOT archived;
