# Private supplier proof request

An authorised editor selects an active supplier service, its linked requirement and exact supplier-rule edition, and the questions to include. `prepareSupplierRequest` returns the existing composer's fixed questions, redaction instructions, source citation and a review receipt. It records a read audit. The document table stays empty until explicit confirmation.

After review, pass the same selection, its receipt and `confirmed: true` to `confirmSupplierRequest`. A changed question, decision, source, authority or session invalidates a pending confirmation. Each approval stores the opted-in `requested` markers, the database-bound actor, timestamp and scoped edition link in 0052. The command returns only its private document ID. An exact retry under current authority returns that ID and records a read audit. The original write audit and document commit together.

Both commands require the host's generation-bound tenant transaction, its transaction-bound audit sink and server clock. They use the existing paid organisation plan, both active paid frameworks and current assessment read and write permissions. The single request decision is `health_supplier_request`. An absent decision follows the plan and an explicit false disables requests. Before an operator persists this decision, rollback readers must recognise the key.

This is an internal service entry point. The signed-in editor screen and host binding remain open on [#1279](https://github.com/Discla1mer/nofries-platform/issues/1279). The command has no recipient, message transport or upload input. The ordinary scoped wipe for 0052 includes approved requests.
