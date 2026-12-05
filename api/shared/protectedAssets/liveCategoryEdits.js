(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesCategoryEdits = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const same = (a, b) => a && b && a.optionId === b.optionId && a.rationale?.text === b.rationale?.text;
    const indexed = rows => new Map(rows.map(row => [row.itemId, row]));

    function reconcile(before, latest, edits) {
        const base = indexed(before), current = indexed(latest), keep = [], conflicts = [];
        for (const edit of edits) {
            if (same(current.get(edit.itemId), edit)) continue;
            if (same(base.get(edit.itemId), current.get(edit.itemId))) keep.push(edit);
            else conflicts.push(edit.itemId);
        }
        return { keep, conflicts };
    }

    // The caller supplies scoped, validated reads and writes. No transport, storage or unload writes.
    function create(assessment, port, notify) {
        let base = assessment, edits = new Map(), timer, inFlight, packet, disposed = false;
        let quotaBlocked = false;
        let status = '', attention = [], review = false, uncertain = false;
        const current = () => !disposed && port.isCurrent();
        const state = () => ({ base, edits, status, attention, quotaBlocked, locked: Boolean(inFlight) || uncertain || quotaBlocked, review });
        const publish = () => { if (current()) notify(state()); };
        function stage(row) {
            if (!current() || inFlight || uncertain || quotaBlocked) return;
            clearTimeout(timer); review = false; attention = []; packet = null;
            if (same(base.responses.find(answer => answer.itemId === row.itemId), row)) edits.delete(row.itemId);
            else edits.set(row.itemId, row);
            status = edits.size ? 'Unsaved changes' : '';
            if (edits.size) timer = setTimeout(() => flush(), 3000);
        }
        function command() {
            return { assessmentId: port.newId(), idempotencyKey: port.newId(), expectedRevision: base.revision,
                responses: Array.from(edits.values()) };
        }
        async function write() {
            for (let attempt = 0; attempt < 2; attempt++) {
                if (!current()) return false;
                packet ||= command();
                let receipt;
                try {
                    receipt = await port.amendNcscAssessment(base.assessmentId, packet);
                } catch (error) {
                    if (!current()) return false;
                    if (error.code === 'ncsc_quota_exceeded') {
                        quotaBlocked = true; status = 'Daily change limit reached. Your changes were not saved.'; return false;
                    }
                    // #1008: this change gives a reviewer-rejected Not applicable answer its rejected reason again.
                    if (error.code === 'ncsc_not_applicable_rejected') {
                        status = 'A reviewer did not accept that Not applicable answer. Give the question a real answer (Yes, Partial, No or I don\'t know), or a new reason, then save again. Your changes were not saved.';
                        packet = null; return false;
                    }
                    if ((error.statusCode ?? error.status) !== 409 ||
                        !['ncsc_state_conflict', 'ncsc_revision_conflict'].includes(error.code)) throw error;
                    const latest = await port.readCurrent(base);
                    if (!current()) return false;
                    if (!port.accept(latest)) throw new Error('invalid_current');
                    const { keep, conflicts } = reconcile(base.responses, latest.responses, edits.values());
                    base = latest; packet = null; edits = indexed(keep); attention = conflicts; uncertain = false;
                    if (conflicts.length || attempt === 1) {
                        status = 'The assessment changed. Review the latest answers before continuing.';
                        review = true; return false;
                    }
                    if (!edits.size) { status = 'Changes are already saved.'; return true; }
                    continue;
                }
                if (!current()) return false;
                const next = receipt?.assessment;
                if (receipt?.schemaVersion !== 1 || receipt.action !== 'amend' || receipt.supersedesAssessmentId !== base.assessmentId || next?.assessmentId !== packet.assessmentId ||
                    !port.accept(next) || !base.responses.every(row => {
                        const after = next.responses.find(answer => answer.itemId === row.itemId);
                        // #1008: a reviewer-rejected Not applicable answer the change did not touch comes back as I don't know.
                        return same(after, edits.get(row.itemId) || row) || (!edits.has(row.itemId) && row.optionId === 'not_applicable' &&
                            after?.optionId === 'unknown' && after.rationale === null);
                    })) {
                    throw new Error('invalid_receipt');
                }
                const reset = base.responses.filter(row => !edits.has(row.itemId) && row.optionId === 'not_applicable' &&
                    next.responses.find(answer => answer.itemId === row.itemId)?.optionId === 'unknown').length;
                base = next; edits.clear(); packet = null; uncertain = false;
                status = 'Changes saved.' + (reset ? ' A reviewer did not accept ' + (reset === 1 ? 'a Not applicable answer, so it is' : reset + ' Not applicable answers, so they are') + ' now I don\'t know.' : '');
                return true;
            }
            return false;
        }
        function flush() {
            clearTimeout(timer);
            if (!current() || quotaBlocked) return Promise.resolve(false);
            if (inFlight) return inFlight;
            if (!edits.size) return Promise.resolve(true);
            if (Array.from(edits.values()).some(row => row.optionId === 'not_applicable' && !row.rationale?.text?.trim())) {
                status = 'Enter a reason for Not applicable.'; publish(); return Promise.resolve(false);
            }
            review = false; status = 'Saving changes…';
            inFlight = Promise.resolve().then(write).catch(() => {
                // Retry an uncertain write with the original target, key and response bytes.
                uncertain = true; status = 'Save could not be confirmed. Retry to check it.'; return false;
            }).finally(() => { inFlight = null; publish(); });
            publish(); return inFlight;
        }
        // #948 extras: show the latest sealed answers after another session changed them. Only when
        // nothing is waiting to save, so no edit is ever dropped.
        async function refresh() {
            if (!current() || inFlight || uncertain || edits.size) return false;
            let latest;
            try { latest = await port.readCurrent(base); } catch (_) { return false; }
            if (!current() || inFlight || uncertain || edits.size || !port.accept(latest)) return false;
            base = latest; attention = []; review = false; status = ''; packet = null; publish(); return true;
        }
        return { state, stage, flush, refresh, destroy() { disposed = true; clearTimeout(timer); } };
    }
    return Object.freeze({ create, reconcile });
}));
