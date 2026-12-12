'use strict';

// Server only. No routes or default store. The host must lock current authority,
// sources and records, commit audit and state together and recheck at disclosure.
// Only input is a browser command. All other arguments come from the trusted host.
const { randomBytes, randomUUID } = require('node:crypto');
const { requireTenantRequestContext } = require('../appLifecycle/tenantRequestContext');
const { resolvePortalPermission } = require('../appLifecycle/portalPermissions');
const { fields, freeze, copy, scope, subject, instant, uuid, digest, hash, equal } = require('../appLifecycle/dashboardRuntimeRecords');
const { TOKEN, tokenDigest } = require('./shareLinksService');

const notice = 'Self-checks only. These results do not confirm certification.';
const day = 86400000;
const labels = Object.freeze({
    cyber_security: 'NCSC cyber security check', essential_eight_ml1: 'Essential Eight check',
    nz_privacy: 'NZ Privacy check', au_privacy: 'AU Privacy check'
});
function check(value) { if (!value) throw new Error('trust_page_unavailable'); }
function text(value, limit, multiline = false) {
    check(typeof value === 'string' && value.trim() && value.length <= limit && value.isWellFormed() &&
        !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(multiline ? value.replace(/[\r\n\t]/g, '') : value));
    return value;
}
function row(key, result, at) {
    check(typeof key === 'string' && Object.hasOwn(labels, key) && result.state === 'done');
    const headline = text(result.headline, 60);
    const counts = /^(0|[1-9]\d{0,2}) of ([1-9]\d{0,2}) practices in place$/.exec(headline);
    check(key === 'cyber_security' ? /^(100|[1-9]?\d)% in place$/.test(headline)
        : counts && Number(counts[1]) <= Number(counts[2]));
    check(instant(result.date) <= at);
    return { key, label: labels[key], headline, date: result.date };
}
function policy(record, at) {
    check(instant(record.approvedAt) <= at && Number.isSafeInteger(record.version) && record.version > 0);
    return { id: uuid(record.id), version: record.version, approvedAt: record.approvedAt,
        title: text(record.title, 120), body: text(record.body, 20000, true) };
}
function validateRows(rows, at) {
    check(Array.isArray(rows) && rows.length && rows.length <= 4 && new Set(rows.map(r => r.key)).size === rows.length);
    for (const item of rows) check(equal(item, row(item.key, { ...item, state: 'done' }, at)));
}
async function review(tx, input, now) {
    const { keys, policyId, expiresAt } = input;
    check(Array.isArray(keys) && keys.length && keys.length <= 4 && new Set(keys).size === keys.length);
    const end = Date.parse(instant(expiresAt));
    check(end > Date.parse(now) && end <= Date.parse(now) + 30 * day);
    const checks = [];
    for (const key of keys) {
        check(typeof key === 'string' && Object.hasOwn(labels, key));
        const result = await tx.completed(key);
        check(equal(scope(result.scope), tx.scope) && result.key === key);
        checks.push(row(key, result, now));
    }
    let document = null;
    if (policyId !== null) {
        const source = await tx.publishedPolicy(uuid(policyId));
        check(equal(scope(source.scope), tx.scope) && source.id === policyId);
        document = policy(source, now);
    }
    const page = { organisation: text(tx.organisationName, 200), checks, expiresAt,
        documentAvailable: document !== null, notice };
    return freeze({ page, document });
}
function live(tx, record, now) {
    check(equal(scope(record.scope), tx.scope) && record.withdrawnAt === null && instant(record.createdAt) <= now);
    const { page, documentHash } = record;
    fields(page, ['organisation', 'checks', 'expiresAt', 'documentAvailable', 'notice']);
    check(instant(page.expiresAt) > now && Date.parse(page.expiresAt) - Date.parse(record.createdAt) <= 30 * day);
    text(page.organisation, 200);
    validateRows(page.checks, record.createdAt);
    check(page.notice === notice && page.documentAvailable === (documentHash !== null));
    if (documentHash !== null) digest(documentHash);
    check(record.contentHash === hash({ scope: tx.scope, id: uuid(record.id), page, documentHash }));
    return page;
}
function validateRequest(record, request, now) {
    check(equal(scope(request.scope), record.scope) && request.pageId === record.id &&
        request.contentHash === record.contentHash && request.withdrawnAt === null &&
        instant(request.createdAt) >= record.createdAt && request.createdAt <= now);
    uuid(request.id);
    subject(request.subjectKey);
    check(record.documentHash !== null);
}
async function loadDocument(tx, record, request) {
    const row = await tx.document(record.id, request.id);
    check(equal(scope(row.scope), record.scope) && row.pageId === record.id);
    const document = policy(row.document, record.createdAt);
    check(record.documentHash === hash(document));
    return document;
}
function ticket(tx, action, value, issuedAt, now) {
    check(instant(issuedAt) <= now && Date.parse(now) - Date.parse(issuedAt) < 600000);
    return hash({ action, value, issuedAt, scope: tx.scope, actor: subject(tx.actor), binding: digest(tx.authorityDigest) });
}
function confirm(input, expected) {
    check(input.confirmed === true && digest(input.review) === expected);
}
async function manage(tx, input, now) {
    const { action, pageId, requestId } = input;
    if (action === 'preview' || action === 'publish') {
        const preview = action === 'preview';
        fields(input, ['action', 'keys', 'policyId', 'expiresAt', ...(preview ? [] : ['pageId', 'issuedAt', 'confirmed', 'review'])]);
        const snapshot = await review(tx, input, now);
        const id = preview ? randomUUID() : uuid(pageId);
        const receipt = ticket(tx, 'publish', { id, snapshot }, preview ? now : input.issuedAt, now);
        if (preview) return { ...snapshot, pageId: id, issuedAt: now, review: receipt };
        confirm(input, receipt);
        const token = randomBytes(32).toString('base64url');
        const { page, document } = snapshot;
        const documentHash = document === null ? null : hash(document);
        const record = { scope: tx.scope, id, page, documentHash, tokenHash: tokenDigest(token), createdAt: now,
            contentHash: hash({ scope: tx.scope, id, page, documentHash }), withdrawnAt: null };
        // Unique page ID makes a second confirmation, even after withdrawal, fail.
        check(await tx.insertPage(record, document) === true);
        return { pageId: id, token };
    }
    if (action === 'withdraw') {
        fields(input, ['action', 'pageId']);
        check(await tx.withdrawPage(uuid(pageId)) === true);
        return { withdrawn: true };
    }
    if (action === 'withdrawDocument') {
        fields(input, ['action', 'pageId', 'requestId']);
        check(await tx.withdrawRequest(uuid(pageId), uuid(requestId)) === true);
        return { withdrawn: true };
    }
    const preview = action === 'reviewRequest';
    check(preview || action === 'approve');
    fields(input, ['action', 'pageId', 'requestId', ...(preview ? [] : ['issuedAt', 'review', 'confirmed'])]);
    const record = await tx.page(uuid(pageId));
    check(record.id === pageId);
    const page = live(tx, record, now);
    const request = await tx.request(uuid(requestId));
    validateRequest(record, request, now);
    check(request.id === requestId && request.approvedAt === null && request.subjectKey !== tx.actor);
    const decision = { pageId, requestId, requester: text(await tx.requesterLabel(request.subjectKey), 200),
        document: await loadDocument(tx, record, request), expiresAt: page.expiresAt };
    const receipt = ticket(tx, 'approve', { decision, subjectKey: request.subjectKey,
        contentHash: record.contentHash }, preview ? now : input.issuedAt, now);
    if (preview) return { ...decision, issuedAt: now, review: receipt };
    confirm(input, receipt);
    check(await tx.approve(pageId, requestId, now) === true);
    return { approved: true };
}

function trustPages(store) {
    return Object.freeze({
        async admin(context, command) {
            requireTenantRequestContext(context);
            const input = freeze(copy(command));
            return store.withAdmin(context, async tx => {
                check(equal(scope(tx.scope), context.scope) && tx.actor === context.identity.subjectKey);
                const now = instant(tx.now());
                const { membershipState, tenantAggregate } = tx.authority;
                const access = resolvePortalPermission(membershipState, tenantAggregate, { ...tx.scope,
                    subjectKey: tx.actor, permission: 'organisation.manage', module: 'overview' }, null, now);
                check(access.role === 'admin' && await tx.current() === true);
                const result = await manage(tx, input, now);
                await tx.audit(input.action);
                check(await tx.current() === true);
                const end = instant(tx.now());
                check(end >= now);
                if (input.action === 'publish' || input.action === 'approve') {
                    check(Date.parse(end) - Date.parse(input.issuedAt) < 600000);
                    const record = await tx.page(input.pageId);
                    check(record.id === input.pageId);
                    live(tx, record, end);
                }
                return freeze(result);
            });
        },
        // The host identifies a named visitor independently of the bearer token.
        // Its restricted transaction exposes only this page and the visitor's own request.
        async visit(token, session, command) {
            try {
                check(typeof token === 'string' && TOKEN.test(token));
                const tokenHash = tokenDigest(token);
                const input = freeze(copy(command));
                return await store.withVisitor(tokenHash, session, async tx => {
                    const now = instant(tx.now());
                    const record = await tx.pageByDigest(tokenHash);
                    check(record.tokenHash === tokenHash && await tx.current() === true);
                    const page = live(tx, record, now);
                    let result;
                    if (input.action === 'read') {
                        fields(input, ['action']);
                        result = page;
                    } else {
                        const subjectKey = subject(tx.actor);
                        check(page.documentAvailable);
                        if (input.action === 'request') {
                            fields(input, ['action']);
                            const id = randomUUID();
                            check(await tx.insertRequest({ scope: tx.scope, id, pageId: record.id, subjectKey,
                                contentHash: record.contentHash, createdAt: now, approvedAt: null, withdrawnAt: null }) === true);
                            result = { requestId: id };
                        } else {
                            fields(input, ['action', 'requestId']);
                            check(input.action === 'document');
                            const request = await tx.request(uuid(input.requestId));
                            validateRequest(record, request, now);
                            check(request.id === input.requestId && request.subjectKey === subjectKey &&
                                instant(request.approvedAt) >= request.createdAt && request.approvedAt <= now);
                            const { title, body, version, approvedAt } = await loadDocument(tx, record, request);
                            result = { title, body, version, approvedAt, expiresAt: page.expiresAt };
                        }
                    }
                    await tx.audit(input.action);
                    check(await tx.current() === true);
                    const end = instant(tx.now());
                    check(end >= now);
                    live(tx, record, end);
                    return freeze(copy(result));
                });
            } catch (_) { return null; }
        }
    });
}
module.exports = { trustPages };
