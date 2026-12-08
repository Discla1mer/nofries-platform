-- Reviewed inverse only. Run in one transaction with the new writers stopped.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
-- PostgreSQL validates every row under the table lock, including archived rows.
-- Any incompatible row aborts the transaction before the ledger change.
ALTER TABLE nofries.dashboard_tool_records
    DROP CONSTRAINT dashboard_tool_records_module_key_check,
    ADD CONSTRAINT dashboard_tool_records_module_key_check
        CHECK (module_key IN ('ai_governance', 'it_optimisation'));
DELETE FROM nofries.schema_migrations WHERE migration_id = '0048_readiness_tool_records.sql';
