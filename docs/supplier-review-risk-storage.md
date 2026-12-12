# Supplier review risk details

The release owner installs 0069 after 0068 and before the updated supplier register. Migration 0069 replaces only the existing 0050 trigger function. It adds no grants, tables or backfill. All existing reviews remain valid.

The optional `risk` object holds a tier, owner role, data categories, review cadence and next review date. Each field is optional. An omitted category list means the data shared is unknown. Only an explicit `none` means no data is shared. The review date is independent of evidence expiry dates. A role records responsibility without granting access.

Keep writers stopped until all readers and exports understand the new fields. Older readers reject enriched reviews. Once any active or archived review contains risk details, retain compatible readers and fix forward. Before first use only, the release owner can run the reviewed 0069 inverse in one transaction with writers stopped. It checks the ledger and refuses rollback if risk details exist or rows could be hidden. Reverse 0069 before reversing 0050.
