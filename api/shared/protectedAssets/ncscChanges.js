(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesNcscChanges = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const mounts = new WeakMap();
    function mount(container, { session, client, metadata, isCurrent }) {
        mounts.get(container)?.destroy();
        if (session?.liveAssessmentAvailable !== true || isCurrent() !== true) return null;
        const questions = new Map(metadata.questions.map(q => [q.id, q.smallBusiness?.question || q.prompt]));
        const options = new Map(metadata.responseOptions.map(o => [o.id, o.label]));
        const doc = container.ownerDocument;
        function node(tag, text) {
            const el = doc.createElement(tag);
            if (text !== undefined) el.textContent = text;
            return el;
        }
        const section = node('section'), heading = node('h3', 'Changes'), list = node('ol');
        section.setAttribute('aria-label', 'Changes');
        const status = node('p'), next = node('button', 'Load more changes');
        status.setAttribute('role', 'status');
        next.type = 'button';
        next.className = 'dashboard-button dashboard-button-secondary';
        let before, busy = false;
        const handle = { destroy() {
            if (mounts.get(container) === handle) { section.remove(); mounts.delete(container); }
        } };
        function active() {
            if (mounts.get(container) === handle && container.contains(section) &&
                session.liveAssessmentAvailable === true && isCurrent() === true) return true;
            handle.destroy();
            return false;
        }
        async function page() {
            if (!active() || busy) return;
            busy = true;
            next.setAttribute('aria-disabled', 'true');
            status.textContent = 'Loading changes…';
            try {
                const result = await client.live(before ? { view: 'history', before } : { view: 'history' });
                if (!active()) return;
                const entries = doc.createDocumentFragment();
                let first;
                for (const change of result.changes) {
                    const item = node('li');
                    const date = new Date(change.changedAt).toLocaleDateString('en-NZ', { dateStyle: 'long' });
                    const title = node('h4', (change.byYou === true ? 'You' : 'Someone in your organisation') + ' · ' + date);
                    title.tabIndex = -1;
                    first ||= title;
                    item.append(title);
                    // #1163: a scope change is recorded like an answer change.
                    if (change.scopeChanged === true) item.append(node('p', 'Changed the assessment scope'));
                    for (const answer of change.answers) {
                        item.append(node('p', questions.get(answer.itemId) || 'Question'),
                            node('p', (options.get(answer.from) || 'Answer unavailable') + ' → ' +
                                (options.get(answer.to) || 'Answer unavailable')));
                    }
                    entries.append(item);
                }
                const subsequent = Boolean(before);
                list.append(entries);
                before = result.changes.at(-1)?.supersedesAssessmentId;
                next.hidden = !(result.more && before);
                status.textContent = list.children.length ? '' : 'No changes yet.';
                if (subsequent && first) first.focus();
            } catch {
                if (!active()) return;
                status.textContent = 'Changes could not be loaded.';
                next.textContent = 'Try again';
                next.hidden = false;
            } finally {
                busy = false;
                next.removeAttribute('aria-disabled');
                if (!status.textContent) next.textContent = 'Load more changes';
            }
        }
        next.hidden = true;
        next.addEventListener('click', page);
        section.append(heading, list, status, next);
        container.append(section);
        mounts.set(container, handle);
        page();
        return handle;
    }
    return { mount };
}));
