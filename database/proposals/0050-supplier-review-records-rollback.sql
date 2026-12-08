-- Reviewed inverse for 0050. Run within a transaction with register writers stopped.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
ALTER TABLE nofries.dashboard_tool_records
    DROP CONSTRAINT supplier_review_module_kind,
    DROP CONSTRAINT dashboard_tool_records_module_key_check,
    DROP CONSTRAINT dashboard_tool_records_record_kind_check,
    ADD CONSTRAINT dashboard_tool_records_module_key_check CHECK (module_key IN (
        'ai_governance', 'it_optimisation', 'essential_eight_ml1', 'nz_privacy', 'au_privacy'
    )),
    ADD CONSTRAINT dashboard_tool_records_record_kind_check CHECK (record_kind IN (
        'answers', 'ai_tool', 'device_group', 'licence', 'subscription'
    ));
DROP INDEX nofries.dashboard_tool_records_active_supplier_scope;
DROP TRIGGER validate_supplier_review ON nofries.dashboard_tool_records;
DROP FUNCTION nofries.guard_supplier_review();
DELETE FROM nofries.schema_migrations WHERE migration_id = '0050_supplier_review_records.sql';
