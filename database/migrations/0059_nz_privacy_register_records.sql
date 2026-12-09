-- NZ privacy registers (#1417): a personal information map (privacy_system) and a privacy
-- request log (privacy_request) on the paid plan. Install and inverse: docs/tool-records-storage-rollout.md.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE nofries.dashboard_tool_records
    DROP CONSTRAINT dashboard_tool_records_module_key_check,
    DROP CONSTRAINT dashboard_tool_records_record_kind_check,
    ADD CONSTRAINT dashboard_tool_records_module_key_check CHECK (module_key IN (
        'ai_governance', 'it_optimisation', 'essential_eight_ml1', 'nz_privacy', 'au_privacy', 'supplier_review', 'nz_privacy_register'
    )),
    ADD CONSTRAINT dashboard_tool_records_record_kind_check CHECK (record_kind IN (
        'answers', 'ai_tool', 'device_group', 'licence', 'subscription', 'supplier_review', 'privacy_system', 'privacy_request'
    )),
    ADD CONSTRAINT nz_privacy_register_module_kind CHECK (
        ((module_key = 'nz_privacy_register') = (record_kind IN ('privacy_system', 'privacy_request')))
        AND (module_key <> 'nz_privacy_register' OR display_order BETWEEN 1 AND 9007199254740991)
    );

-- Mirrors normaliseSystem and normaliseRequest in api/shared/protectedAssets/nzPrivacyRegisters.js.
-- Text is trimmed, free of control characters and counted in UTF-16 units like the form.
-- Optional text is null when empty. Request references are numbered so names stay out of the log.
CREATE FUNCTION nofries.guard_nz_privacy_register() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    doc jsonb := NEW.payload;
    keys text[];
    limits jsonb;
    field text;
    value text;
    trimmed_chars text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
    IF NEW.record_kind = 'privacy_system' THEN
        keys := ARRAY['name','informationKinds','people','source','noticeOrException','storage','storageCountry',
            'overseasDisclosure','disclosureBasis','owner','reviewDate'];
        limits := '{"name":120,"informationKinds":300,"people":200,"noticeOrException":500,"storageCountry":100,"disclosureBasis":500,"owner":120}';
    ELSE
        keys := ARRAY['receivedOn','type','reference','extensionDays','extensionReason','status','closedOn'];
        limits := '{"extensionReason":300}';
    END IF;
    IF jsonb_typeof(doc) IS DISTINCT FROM 'object' THEN
        RAISE check_violation USING MESSAGE = 'privacy_register_fields_invalid';
    END IF;
    IF NOT (doc ?& keys) OR doc - keys <> '{}' THEN
        RAISE check_violation USING MESSAGE = 'privacy_register_fields_invalid';
    END IF;
    FOR field IN SELECT jsonb_object_keys(limits) LOOP
        IF jsonb_typeof(doc->field) = 'null' THEN CONTINUE; END IF;
        value := doc->>field;
        IF jsonb_typeof(doc->field) <> 'string' OR length(value)
            + length(regexp_replace(value COLLATE "C", U&'[^\+010000-\+10FFFF]', '', 'g')) NOT BETWEEN 1 AND (limits->>field)::int
            OR btrim(value, trimmed_chars) <> value OR value COLLATE "C" ~ '[[:cntrl:]]' THEN
            RAISE check_violation USING MESSAGE = 'privacy_register_text_invalid';
        END IF;
    END LOOP;
    IF NEW.record_kind = 'privacy_system' THEN
        IF (jsonb_typeof(doc->'name') = 'string' AND jsonb_typeof(doc->'informationKinds') = 'string'
            AND jsonb_typeof(doc->'people') = 'string' AND jsonb_typeof(doc->'owner') = 'string'
            AND doc->>'source' IN ('direct','others') AND jsonb_typeof(doc->'source') = 'string'
            AND doc->>'storage' IN ('nz','australia','other') AND jsonb_typeof(doc->'storage') = 'string'
            AND doc->>'overseasDisclosure' IN ('yes','no') AND jsonb_typeof(doc->'overseasDisclosure') = 'string'
            AND jsonb_typeof(doc->'reviewDate') = 'string' AND doc->>'reviewDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
            AND pg_input_is_valid(doc->>'reviewDate', 'date') AND NOT starts_with(doc->>'reviewDate', '0000')
            AND (doc->>'source' = 'direct' OR jsonb_typeof(doc->'noticeOrException') = 'string')
            AND ((doc->>'storage' = 'other') = (jsonb_typeof(doc->'storageCountry') = 'string'))
            AND ((doc->>'overseasDisclosure' = 'yes') = (jsonb_typeof(doc->'disclosureBasis') = 'string'))) IS NOT TRUE THEN
            RAISE check_violation USING MESSAGE = 'privacy_register_fields_invalid';
        END IF;
    ELSE
        IF (doc->>'type' IN ('access','correction') AND jsonb_typeof(doc->'type') = 'string'
            AND jsonb_typeof(doc->'reference') = 'string' AND doc->>'reference' ~ '^PR-[0-9]{1,6}$'
            AND doc->>'status' IN ('open','in_progress','closed') AND jsonb_typeof(doc->'status') = 'string'
            AND jsonb_typeof(doc->'receivedOn') = 'string' AND doc->>'receivedOn' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
            AND pg_input_is_valid(doc->>'receivedOn', 'date') AND NOT starts_with(doc->>'receivedOn', '0000')
            AND jsonb_typeof(doc->'extensionDays') = 'number' AND (doc->>'extensionDays') ~ '^(0|[1-9][0-9]{0,2})$'
            AND (doc->>'extensionDays')::int <= 365
            AND (((doc->>'extensionDays') <> '0') = (jsonb_typeof(doc->'extensionReason') = 'string'))
            AND jsonb_typeof(doc->'closedOn') = CASE WHEN doc->>'status' = 'closed' THEN 'string' ELSE 'null' END
            AND (doc->>'status' <> 'closed' OR (doc->>'closedOn' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                AND pg_input_is_valid(doc->>'closedOn', 'date') AND NOT starts_with(doc->>'closedOn', '0000')
                AND (doc->>'closedOn') COLLATE "C" >= (doc->>'receivedOn') COLLATE "C"))) IS NOT TRUE THEN
            RAISE check_violation USING MESSAGE = 'privacy_register_fields_invalid';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER validate_nz_privacy_register BEFORE INSERT OR UPDATE OF payload, record_kind ON nofries.dashboard_tool_records
    FOR EACH ROW WHEN (NEW.record_kind IN ('privacy_system', 'privacy_request')) EXECUTE FUNCTION nofries.guard_nz_privacy_register();
REVOKE ALL ON FUNCTION nofries.guard_nz_privacy_register() FROM PUBLIC;
