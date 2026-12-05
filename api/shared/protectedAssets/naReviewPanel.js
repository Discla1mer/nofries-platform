(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesNaReview = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    // #1008 step 3: review of Not applicable answers on a submitted assessment.
    // Shown only while the session says naReviewAvailable; the route re-checks
    // assessment.read to list and assessment.write to decide.
    const mounts = new WeakMap();
    const CRITICAL = 'This is one of the five critical questions, so it cannot be confirmed as not applicable.';
    const ERRORS = {
        ncsc_quota_exceeded: 'Your organisation has reached today\'s limit for reviews. Try again tomorrow.',
        ncsc_state_conflict: 'This answer has changed since the list was loaded. Reload the list to see the latest.',
        ncsc_access_denied: 'You do not have permission to review this answer.',
        ncsc_not_found: 'This assessment is no longer available. Reload the list to see the latest.'
    };
    const dateLabel = value => new Date(value).toLocaleDateString('en-NZ', { dateStyle: 'long', timeZone: 'Pacific/Auckland' });
    function stateText(review) {
        if (!review) return 'Not reviewed';
        const who = review.decidedByYou ? 'you' : 'a colleague', on = dateLabel(review.decidedAt);
        return review.decision === 'approved' ? 'Confirmed by ' + who + ' on ' + on : 'Needs an answer, marked by ' + who + ' on ' + on;
    }
    function errorText(error) {
        if (error && Object.hasOwn(ERRORS, error.code)) return ERRORS[error.code];
        if (error && error.ambiguous) return 'We could not tell whether your choice was saved. Reload the list to check before trying again.';
        return 'Your choice could not be saved. Check your connection and try again.';
    }

    function mount(container, { session, client, metadata, assessmentId, editable, isCurrent }) {
        mounts.get(container)?.destroy();
        if (session?.naReviewAvailable !== true || typeof isCurrent !== 'function' || isCurrent() !== true ||
            !client || typeof client.applicability !== 'function') return null;
        const canDecide = editable === true && typeof client.decideApplicability === 'function';
        const questions = new Map(metadata.questions.map(q => [q.id, q.smallBusiness?.question || q.prompt]));
        const doc = container.ownerDocument;
        const prefix = 'na-review-' + String(assessmentId).replace(/[^A-Za-z0-9_-]/g, '-');
        function node(tag, text, className) {
            const el = doc.createElement(tag);
            if (text !== undefined) el.textContent = text;
            if (className) el.className = className;
            return el;
        }
        const section = node('section', undefined, 'na-review');
        const heading = node('h3', 'Not applicable answers');
        heading.id = prefix + '-heading';
        section.setAttribute('aria-labelledby', heading.id);
        const intro = node('p', canDecide
            ? 'These questions were answered Not applicable, with the reason given. For each one, confirm that it does not apply to you, or mark that it needs an answer.'
            : 'These questions were answered Not applicable, with the reason given. An editor or admin in your organisation can review them.');
        const list = node('ul', undefined, 'na-review-list'), status = node('p'), reload = node('button', 'Reload the list');
        status.setAttribute('role', 'status');
        reload.type = 'button'; reload.className = 'dashboard-button dashboard-button-secondary'; reload.hidden = true;
        let busy = false;
        const handle = { destroy() {
            if (mounts.get(container) === handle) { section.remove(); mounts.delete(container); }
        } };
        function active() {
            if (mounts.get(container) === handle && container.contains(section) &&
                session.naReviewAvailable === true && isCurrent() === true) return true;
            handle.destroy();
            return false;
        }
        function item(row, index) {
            const li = node('li'), title = node('h4', questions.get(row.itemId) || 'Question');
            title.id = prefix + '-q' + index;
            const state = node('p', stateText(row.review), 'na-review-state'), message = node('p', undefined, 'na-review-error');
            message.setAttribute('role', 'alert');
            li.append(title, node('p', 'Reason given: ' + row.rationale.text), state);
            if (!row.approvable) li.append(node('p', CRITICAL));
            if (!canDecide) return li;
            const group = node('div', undefined, 'na-review-actions');
            group.setAttribute('role', 'group');
            group.setAttribute('aria-labelledby', title.id);
            const buttons = [];
            function choice(label, decision) {
                const button = node('button', label);
                button.type = 'button';
                button.className = 'dashboard-button' + (decision === 'approved' ? '' : ' dashboard-button-secondary');
                button.setAttribute('aria-describedby', title.id);
                button.addEventListener('click', () => decide(row, decision, state, message, buttons));
                buttons.push([button, decision]);
                group.append(button);
            }
            if (row.approvable) choice('Confirm', 'approved');
            choice('Needs an answer', 'rejected');
            pressed(buttons, row.review);
            if (row.approvable) li.append(node('p', 'Confirm that this question does not apply to you.', 'na-review-hint'));
            li.append(group, message);
            return li;
        }
        function pressed(buttons, review) {
            for (const [button, decision] of buttons) button.setAttribute('aria-pressed', String(review?.decision === decision));
        }
        async function decide(row, decision, state, message, buttons) {
            if (!active() || busy) return;
            busy = true;
            buttons.forEach(([button]) => button.setAttribute('aria-disabled', 'true'));
            message.textContent = '';
            state.textContent = 'Saving…';
            try {
                const result = await client.decideApplicability(assessmentId, { itemId: row.itemId, decision });
                if (!active()) return;
                row.review = { decision: result.decision, decidedAt: result.decidedAt, decidedByYou: true };
                pressed(buttons, row.review);
            } catch (error) {
                if (!active()) return;
                message.textContent = errorText(error);
                if (error?.code === 'ncsc_state_conflict' || error?.code === 'ncsc_not_found' || error?.ambiguous) reload.hidden = false;
            } finally {
                busy = false;
                buttons.forEach(([button]) => button.removeAttribute('aria-disabled'));
                if (mounts.get(container) === handle) state.textContent = stateText(row.review);
            }
        }
        async function load() {
            if (!active() || busy) return;
            busy = true;
            reload.hidden = true;
            status.textContent = 'Loading Not applicable answers…';
            try {
                const result = await client.applicability(assessmentId);
                if (!active()) return;
                // Nothing to review: Overview stays as it was.
                if (!result.items.length) { handle.destroy(); return; }
                list.replaceChildren(...result.items.map((row, index) => item({ ...row }, index)));
                status.textContent = '';
            } catch {
                if (!active()) return;
                list.replaceChildren();
                status.textContent = 'Not applicable answers could not be loaded.';
                reload.hidden = false;
            } finally { busy = false; }
        }
        reload.addEventListener('click', load);
        section.append(heading, intro, status, list, reload);
        container.append(section);
        mounts.set(container, handle);
        load();
        return handle;
    }
    return { mount };
}));
