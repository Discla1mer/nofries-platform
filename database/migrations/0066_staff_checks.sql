-- #1624 G2. The existing forced RLS, runtime and wipe grants remain unchanged.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE nofries.dashboard_tool_records
    DROP CONSTRAINT dashboard_tool_records_module_key_check,
    DROP CONSTRAINT dashboard_tool_records_record_kind_check,
    ADD CONSTRAINT dashboard_tool_records_module_key_check CHECK (module_key IN (
        'ai_governance', 'it_optimisation', 'essential_eight_ml1', 'nz_privacy', 'au_privacy', 'supplier_review', 'nz_privacy_register', 'people'
    )),
    ADD CONSTRAINT dashboard_tool_records_record_kind_check CHECK (record_kind IN (
        'answers', 'ai_tool', 'device_group', 'licence', 'subscription', 'supplier_review', 'privacy_system', 'privacy_request', 'staff_check'
    )),
    ADD CONSTRAINT people_module_kind CHECK (
        ((module_key = 'people') = (record_kind = 'staff_check'))
        AND (module_key <> 'people' OR display_order BETWEEN 1 AND 9007199254740991)
    ),
    ADD CONSTRAINT staff_check_fields CHECK (record_kind <> 'staff_check' OR (
        jsonb_typeof(payload) = 'object'
        AND payload ?& ARRAY['staff','owner','task','due','version','completed']
        AND payload - ARRAY['staff','owner','task','due','version','completed'] = '{}'
        AND jsonb_typeof(payload->'staff') = 'string' AND payload->>'staff' ~ '^Staff-[0-9]{1,6}$'
        AND payload->>'owner' IN ('Team lead','IT manager','Business owner','People lead')
        AND payload->>'task' IN ('confirm_access','set_up_mfa','training','acknowledgement','hand_over_files','remove_access','collect_equipment')
        AND jsonb_typeof(payload->'due') = 'string' AND payload->>'due' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND pg_input_is_valid(payload->>'due', 'date') AND NOT starts_with(payload->>'due','0000')
        AND CASE WHEN payload->>'task' = 'acknowledgement'
            THEN jsonb_typeof(payload->'version') = 'string'
                AND (payload->>'version') COLLATE "C" ~ '^[A-Za-z][A-Za-z0-9_-]{0,17}-[vV][0-9]{1,5}([.][0-9]{1,3})?$'
            ELSE jsonb_typeof(payload->'version') = 'null' END
        AND (jsonb_typeof(payload->'completed') = 'null' OR
            (jsonb_typeof(payload->'completed') = 'string' AND payload->>'completed' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
             AND pg_input_is_valid(payload->>'completed','date') AND NOT starts_with(payload->>'completed','0000')))
    ) IS TRUE);

-- One active task per staff reference, due date and policy version in this organisation.
CREATE UNIQUE INDEX dashboard_staff_check_active ON nofries.dashboard_tool_records
    (tenant_id, organisation_id, (payload->>'staff'), (payload->>'task'),
     (payload->>'due'), (COALESCE(payload->>'version','')))
    WHERE record_kind = 'staff_check' AND NOT archived;
