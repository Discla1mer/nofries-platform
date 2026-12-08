# Paid supplier review register

The existing NZ$9.90 + GST monthly plan includes ongoing supplier reviews. Eligible organisations inherit access. The single `supplier_review` entitlement switch can revoke it. The free fictional self-check runs independently.

Install 0050 and the additive entitlement reader before the service. The normal customer request checks the selected organisation, current paid entitlement and assessment permission for every read and write. The dashboard reads the effective write permission from that service. Each accepted write records an audit event with the action and module. Download register rechecks the selected organisation and reads all active and archived review metadata. Account reset and deletion use the existing tenant-scoped wipe.

To roll back the feature after a revocation, withdraw the register UI and service while retaining the entitlement reader that recognises `supplier_review`. Older readers reject a stored switch as an unknown key. Preserve saved revocations and verify that the rest of the dashboard still loads. For the separate storage inverse see [the storage release notes](tool-records-storage-rollout.md#supplier-review-register-1276).
