# Device health storage

Migration 0053 prepares an empty table for confirmed Datto RMM device-health reads (issue #1286). It depends on the runtime role from 0001, the organisation table from 0003 and the account-wipe capability from 0025. It uses no objects from 0049 to 0052.

Each receipt records tenant, organisation, operation UUID, digest of the canonical aggregate, source (`datto_rmm` only), observation time, database acceptance time and authenticated actor. The only measurements are the device count and patch and antivirus counts split into current, attention and unknown; each split must add up to the device count. There are no columns for device names, device or site identifiers, operating system text, alerts or any other provider payload.

## Release and recovery

Apply the reviewed schema before deploying the wipe manifest that names its table. Account reset and delete both clear these receipts for the selected tenant.

For rollback, quiesce device-health writers, account wipes and forward migration jobs. Run `database/proposals/0053-device-health-reads-rollback.sql` in one transaction. It takes the migration runner's advisory lock and an exclusive table lock, checks the recorded forward checksum and refuses to drop any retained read. If reads exist, preserve them pending an authorised retention or recovery decision.

The live reader depends on this schema, Datto RMM API settings in production (not yet configured, so the dashboard will show "Not connected"), the organisation's staff-recorded Datto site, paid managed-endpoint authority and explicit customer confirmation of the exact counts. This migration exposes no route.
