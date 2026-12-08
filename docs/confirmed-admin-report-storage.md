# Confirmed admin report storage

Migration 0051 prepares an empty table for the paid CSV workflow in issue #1284. It depends on the runtime role from 0001, the organisation table from 0003 and the account-wipe capability from 0025. The release queue reserves 0049 for #1296 and 0050 for #1276. The SQL uses no objects from either reservation.

Each receipt records tenant, organisation, operation UUID, digest of the canonical aggregate, database acceptance time and authenticated actor. The only measurements are MFA and managed-device counts, their denominators and their observation times. An absent measurement has three null fields. The table is specific to admin CSV, so the source is implicit. The schema has no columns for raw rows, filenames, messages, device identifiers or attachments.

## Release and recovery

Apply the reviewed schema before deploying the wipe manifest that names its table. Account reset and delete both clear these receipts for the selected tenant. The release owner coordinates the migration order and confirms the migration catalogue and native database cleanup lists still include all queued changes.

For rollback, quiesce imports, account wipes and forward migration jobs. Run the inverse in one transaction. It takes the migration runner’s advisory lock and an exclusive table lock, checks the recorded forward checksum and refuses to drop any retained report. A lock timeout, checksum mismatch or restricted view requires investigation. If receipts exist, preserve them pending an authorised retention or recovery decision. Restore the application and migration bundle without 0051 before resuming account operations and forward migrations.

The future writer depends on this schema and independently reviewed paid company editor authorization, selected tenant/session checks, explicit confirmation of the exact aggregate, actor-bound retry handling and transactional audit. The browser confirmation control depends on that writer. This migration exposes no import route.
