# Private supplier proof request

An authorised editor selects an active supplier service, its linked requirement and exact supplier-rule edition, and the questions to include. `prepareSupplierRequest` returns the existing composer's fixed questions, redaction instructions, source citation and a review receipt. It records a read audit. The document table stays empty until explicit confirmation.

After review, pass the same selection, its receipt and `confirmed: true` to `confirmSupplierRequest`. A changed question, decision, source, authority or session invalidates a pending confirmation. Each approval stores the opted-in `requested` markers, the database-bound actor, timestamp and scoped edition link in 0052. The command returns only its private document ID. An exact retry under current authority returns that ID and records a read audit. The original write audit and document commit together.

Both commands require the host's generation-bound tenant transaction, its transaction-bound audit sink and server clock. They use the existing paid organisation plan, both active paid frameworks and current assessment read and write permissions. The single request decision is `health_supplier_request`. An absent decision follows the plan and an explicit false disables requests. Before an operator persists this decision, rollback readers must recognise the key.

The signed-in editor screen remains open on [#1279](https://github.com/Discla1mer/nofries-platform/issues/1279). The command has no recipient, message transport or upload input. The ordinary scoped wipe for 0052 includes approved requests.

## Signed-in route

`POST /api/dashboard/health/proof-packs` carries both commands beside the proof pack ones:

- `{ action: 'prepareRequest', serviceId, requirementId, id, version, topics }` returns `{ schemaVersion: 1, request: { draft, source, review } }`.
- `{ action: 'confirmRequest', ...same selection, confirmed: true, review }` returns `{ schemaVersion: 1, receipt: { documentId } }`.

The request guard runs them as `health.request.read` and `health.request.write`. Both need the paid plan, current assessment read and write permission and a customer session; the `health_supplier_request` switch is checked independently of `health_proof_pack`. Confirmation takes the exclusive tenant lock, and the service's binding digest comes from the session, binding and organisation, as for packs.

