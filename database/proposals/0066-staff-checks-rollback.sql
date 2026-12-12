-- Only in a reviewed transaction after stopping writers. Any staff row blocks restoration.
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
    DROP CONSTRAINT people_module_kind,
    DROP CONSTRAINT staff_check_fields;
DROP INDEX nofries.dashboard_staff_check_active;
DELETE FROM nofries.schema_migrations WHERE migration_id = '0066_staff_checks.sql';
