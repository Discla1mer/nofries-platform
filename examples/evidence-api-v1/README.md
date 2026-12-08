# Evidence API v1 sandbox

The workshop and studio fixtures belong to distinct synthetic tenants.

Run `node examples/evidence-api-v1/sandbox.js` to start a temporary loopback listener, read the workshop’s aggregate evidence, revoke its key and repeat the request. Output contains the synthetic report and the revocation result. The command closes the listener. Keys are generated in memory for the run, used in the Authorization header and never printed.

The sole route is `GET /api/v1/organisations/{sandbox-id}/evidence`. A key is scoped to one fictional paid organisation and the `evidence.read` permission. The response includes source, read time and synthetic mode. Invalid or expired keys return 401. Cross-organisation reads return 403, unsupported paths 404 and write methods 405. Read budgets are ten per key and twenty per organisation per minute. The service returns 429 with Retry-After when a budget is exhausted.

This single-process example stores SHA-256 digests of random 256-bit secrets and revocation metadata in memory. Restarting the sandbox invalidates every key. Production integration needs independently reviewed issuance, durable hashed-key storage, shared rate limits, a scoped audit trail and revocation/wipe transactions before a route is installed.
