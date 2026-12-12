# Access review receipt storage

Migration 0064 follows 0063. Install the schema before the corresponding account wipe code, then enable the receipt feature only after both are present. There is no backfill. Earlier evidence events have no review dates, and other workflows also use the evidence link action.

Each row records one sign-off, with a scoped reviewer code, operation and audit references, the list date, next review date and optional recurrence in months. The record digest stays out of the table. The private JSON file holds the account decisions. A receipt cannot reproduce the file or establish that the list was complete.

The application must authorise the selected company, bind the operation to the exact record and write the evidence audit event and receipt in one transaction. The insert policy requires a matching new event from that transaction, including actor, timestamp, tenant and organisation. A retry reads the existing receipt. It cannot restore a receipt removed by reset. Reads require organisation authority in the application and matching session settings in PostgreSQL.

Reset and deletion remove receipts for the selected account. Audit retention is unchanged. For an empty table, first restore the previous wipe code and stop all receipt consumers. The inverse in database/proposals checks the migration checksum and rejects a populated table. Keep the schema and wipe support once receipts exist.
