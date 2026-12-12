# Saving reviewed questionnaire drafts

The release owner installs 0068 before enabling saves. Reconcile the migration catalogue with 0063–0067 first and run the combined series twice in a disposable database. The table starts empty. The source foreign key takes a brief lock on the NCSC revision table. A lock timeout rolls back the installation.

Each saved version belongs to one tenant, organisation and answer pack row. It pins the assessment revision and digest. The application derives the question, original answer, qualification and submission time from the authorised check. A customer edits the separate draft. Reused wording keeps a link to its first saved version. The database records the review time and requires the reviewer to match the transaction subject.

Writers lock the tenant, check the submitted head and expected version, then append under assessment write authority. Reads use assessment read authority. Recheck the selected organisation before showing any draft. Keep the qualification and original dates with reused text. A review never confirms the source assessment or creates evidence.

Account reset and deletion remove all versions through the source revision foreign key. Include the table with the revisions when backing up and restoring the organisation. Restore the source revisions first, then the drafts in version order.

For rollback, remove application consumers first. Preserve the table once populated. Only for an unused installation, the migration owner can run [the inverse](../database/proposals/0068-reviewed-answers-rollback.sql) in one transaction. It checks the ledger checksum and refuses to discard drafts.
