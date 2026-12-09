-- Reviewed inverse for 0059. Run within a transaction with the privacy register writers stopped.
-- Restoring the 0050 checks aborts the transaction if any register row exists, archived rows included.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
ALTER TABLE nofries.dashboard_tool_records
    DROP CONSTRAINT nz_privacy_register_module_kind,
    DROP CONSTRAINT dashboard_tool_records_module_key_check,
    DROP CONSTRAINT dashboard_tool_records_record_kind_check,
    ADD CONSTRAINT dashboard_tool_records_module_key_check CHECK (module_key IN (
        'ai_governance', 'it_optimisation', 'essential_eight_ml1', 'nz_privacy', 'au_privacy', 'supplier_review'
    )),
    ADD CONSTRAINT dashboard_tool_records_record_kind_check CHECK (record_kind IN (
        'answers', 'ai_tool', 'device_group', 'licence', 'subscription', 'supplier_review'
    ));
DROP TRIGGER validate_nz_privacy_register ON nofries.dashboard_tool_records;
DROP FUNCTION nofries.guard_nz_privacy_register();
DELETE FROM nofries.schema_migrations WHERE migration_id = '0059_nz_privacy_register_records.sql';
