'use strict';

// Signed-in host for Health proof packs (#1273). The request guard supplies the
// generation-bound transaction, its audit sink, the server clock and a binding
// digest for this session. Statuses come from the supplier review record.
const { readHealthProofPack } = require('./privateProofReader');
const { prepareHealthProofPack, confirmHealthProofPack } = require('./confirmProofPack');
const { loadSupplierEvidence } = require('./supplierEvidence');
const { HealthProofError } = require('./proofPackAccess');
const { prepareSupplierRequest, confirmSupplierRequest } = require('./confirmSupplierRequest');

const invalid = () => new HealthProofError('health_proof_selection_invalid', 400);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const SHAPES = Object.freeze({
    read: ['serviceId', 'documentId'],
    prepare: ['serviceId', 'requirementId', 'id', 'version', 'days', 'topics'],
    confirm: ['serviceId', 'requirementId', 'id', 'version', 'days', 'topics', 'confirmed', 'review'],
    // Supplier proof requests (#1279) use the separate health_supplier_request switch.
    prepareRequest: ['serviceId', 'requirementId', 'id', 'version', 'topics'],
    confirmRequest: ['serviceId', 'requirementId', 'id', 'version', 'topics', 'confirmed', 'review']
});
// { action: 'read' | 'prepare' | 'confirm' | 'prepareRequest' | 'confirmRequest', ...fields }. The services validate each field.
function normaliseHealthCommand(input) {
    if (!plain(input) || typeof input.action !== 'string' || !Object.hasOwn(SHAPES, input.action)) throw invalid();
    const { action, ...rest } = input;
    if (Object.keys(rest).length !== SHAPES[action].length || !SHAPES[action].every(key => Object.hasOwn(rest, key))) throw invalid();
    return Object.freeze({ action, input: rest });
}
const isWrite = command => command.action === 'confirm' || command.action === 'confirmRequest';
const isRequest = command => command.action === 'prepareRequest' || command.action === 'confirmRequest';
const operationName = command => 'health.' + (isRequest(command) ? 'request' : 'pack') + (isWrite(command) ? '.write' : '.read');

async function healthProofPack(dependencies, context, { action, input }) {
    const deps = { ...dependencies, loadEvidence: loadSupplierEvidence };
    if (action === 'read') return Object.freeze({ schemaVersion: 1, pack: await readHealthProofPack(deps, context, input) });
    if (action === 'prepareRequest') return Object.freeze({ schemaVersion: 1, request: await prepareSupplierRequest(dependencies, context, input) });
    if (action === 'confirmRequest') return Object.freeze({ schemaVersion: 1, receipt: await confirmSupplierRequest(dependencies, context, input) });
    if (action === 'prepare') return Object.freeze({ schemaVersion: 1, preview: await prepareHealthProofPack(deps, context, input) });
    return Object.freeze({ schemaVersion: 1, receipt: await confirmHealthProofPack(deps, context, input) });
}

module.exports = { normaliseHealthCommand, isWrite, isRequest, operationName, healthProofPack };
