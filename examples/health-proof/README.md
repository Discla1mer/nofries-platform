# Health proof pack review

Run `node scripts/preview-health-proof.js` and open the printed loopback address in Chromium. Choose a fictional service, select a topic and preview the reader’s view, then revoke the pack. Prepare another and test it at the expiry boundary. Switch services to clear the selection and previous preview. Reload to clear the fixture. This example reads no account data, has no recipient and generates no share link.

The candidate module projects approved topic and status labels from a single service snapshot. Reference and note fields stay out of the projection. It checks the selected service, tenant, organisation, validity interval and revocation timestamp each time it renders. The browser fixture is for product review only.

Before a customer route can call this code, resolve the current server-side entitlement and membership for the selected organisation on each operation, require edit authority for preparation and revocation, and read the current row inside the existing generation-bound tenant transaction. Keep revocation atomic and prevent retries from reactivating a pack. Follow the hashed-token pattern in the share-link service if external viewing is approved. Record only action and scoped internal IDs in the audit, include scoped rows in export/wipe, and verify rollback denies every read. Track the integration and schema coordination in #1273.
