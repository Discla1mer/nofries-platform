(function (root) {
    'use strict';

    function mount(host, active, send, newId) {
        const doc = host.ownerDocument, win = doc.defaultView;
        function el(tag, text, style) {
            const item = doc.createElement(tag);
            if (text) item.textContent = text;
            if (style) item.className = style;
            return item;
        }
        const panel = el('details', '', 'dashboard-panel policy-library');
        const view = el('div'), status = el('p');
        status.setAttribute('role', 'status');
        panel.append(el('summary', 'Saved policies'), status, view);
        host.append(panel);
        let pending = null, dirty = false, closed = false;
        const current = () => !closed && active() && host.contains(panel);
        function beforeUnload(event) {
            if (dirty) { event.preventDefault(); event.returnValue = true; }
        }
        function clear() {
            dirty = false;
            win.removeEventListener('beforeunload', beforeUnload);
            view.replaceChildren();
        }
        function show(title, ...items) {
            clear();
            const heading = el('h2', title);
            heading.tabIndex = -1;
            view.append(heading, ...items);
            heading.focus();
        }
        function button(label, click, primary = false) {
            const item = el('button', label, primary ? 'dashboard-button' : 'dashboard-button dashboard-button-secondary');
            item.type = 'button';
            item.addEventListener('click', () => {
                if (!pending && current() && panel.contains(item)) click();
            });
            return item;
        }
        async function request(command, done) {
            if (!current() || pending) return;
            pending = command;
            status.textContent = 'Please wait…';
            const fields = view.querySelector('fieldset');
            if (fields) fields.disabled = true;
            try {
                const result = await send(command);
                if (!current()) return;
                if (result.status !== 200) {
                    if ([401,403].includes(result.status)) clear();
                    status.textContent = result.status === 409 ? 'The policy has changed. Reopen it before continuing.'
                        : result.status === 400 ? 'Check the text, roles and review date.'
                        : 'Policies are unavailable. Check your access and try again.';
                    if (!view.childElementCount) view.append(back());
                    return;
                }
                pending = null;
                status.textContent = '';
                done(result.value);
            } catch {
                if (current()) status.textContent = 'Could not confirm the result. Reopen Saved policies to check.';
            } finally {
                // Publication can start a new read before this request finishes.
                if (pending === command) pending = null;
                if (fields) fields.disabled = false;
            }
        }
        const back = () => button('Policy list', () => {
            if (!dirty || win.confirm('Discard these changes?')) list();
        });
        function list() {
            request({ action: 'list' }, ({ policies, full, controls }) => {
                const items = [];
                if (!policies.length) items.push(el('p', 'No saved policies yet.'));
                if (!full) items.push(button('New policy', () => editor({ id: newId(), version: 1, revision: 0 }, controls), true));
                else items.push(el('p', 'You have reached the limit of 100 policies.'));
                for (const row of policies) {
                    const section = el('section');
                    section.append(el('h3', row.title), el('p', (row.published ? 'Published' : 'Draft') +
                        ' · Version ' + row.version + ' · Review due ' + row.due));
                    if (!row.published) section.append(button('Review draft', () => open(row, 'draft', controls)));
                    if (row.published || row.version > 1) section.append(button('Read published policy', () => open(row, 'published', controls)));
                    items.push(section);
                }
                show('Policies', ...items);
            });
        }
        function open(row, action, controls) {
            request({ action, id: row.id }, ({ policy, review }) => {
                const published = action === 'published';
                const items = [el('p', (published ? 'Published' : 'Draft') + ' · Version ' + policy.version +
                    ' · Review due ' + policy.due), el('p', 'Owner · ' + policy.owner),
                    el('p', published ? 'Approved on ' + policy.approvedAt.slice(0,10) + ' UTC' : 'Proposed approver · ' + policy.approver),
                    el('div', policy.body, 'policy-reading')];
                if (policy.controls.length) items.push(el('p', 'NCSC check ' + policy.profile + ' · ' +
                    policy.controls.map(id => controls.find(c => c.id === id)?.title || id).join(', ')));
                if (!published) {
                    items.push(button('Edit draft', () => editor(policy, controls)));
                    if (review) items.push(button('Approve and publish', () => {
                        if (!win.confirm('Publish version ' + policy.version + ' inside this organisation? This version will be locked.')) return;
                        request({ action: 'publish', id: policy.id, version: policy.version, revision: policy.revision,
                            confirmed: true, review }, () => open({ published: true, id: policy.id }, 'published', controls));
                    }, true));
                    else items.push(el('p', 'An organisation administrator can approve this version.'));
                } else if (row.published) items.push(button('Draft next version', () =>
                    editor({ ...policy, revision: 0, version: policy.version + 1 }, controls)));
                show(policy.title, ...items, back());
            });
        }
        function editor(policy, controls) {
            const form = el('form'), group = el('fieldset'), fields = {};
            form.autocomplete = 'off';
            group.append(el('legend', 'Version ' + policy.version), el('p', 'Paste plain text. Keep personal details and secrets out.'));
            for (const [key,label,max] of [['title','Title',120],['body','Policy text (up to 20,000 characters)'],
                ['owner','Owner role',100],['approver','Proposed approver role',100],['due','Review due']]) {
                const wrap = el('label', label, 'dashboard-field');
                const field = fields[key] = el(key === 'body' ? 'textarea' : 'input');
                if (max) field.maxLength = max;
                if (key === 'due') field.type = 'date';
                if (key === 'body') field.rows = 8;
                field.spellcheck = false;
                field.required = true;
                field.value = policy[key] || '';
                wrap.append(field);
                group.append(wrap);
            }
            const links = el('details');
            links.append(el('summary', 'Related NCSC check controls'));
            const selected = controls.map(({ id, title }) => {
                const label = el('label'), input = el('input');
                input.type = 'checkbox';
                input.checked = policy.controls?.includes(id) || false;
                label.append(input, el('span', title));
                links.append(label);
                return { id, input };
            });
            group.append(links, el('button', 'Save draft', 'dashboard-button'), back());
            form.append(group);
            form.addEventListener('input', () => {
                if (!current() || !view.contains(form)) return;
                dirty = true;
                win.addEventListener('beforeunload', beforeUnload);
            });
            form.addEventListener('submit', event => {
                event.preventDefault();
                if (!view.contains(form)) return;
                if (fields.body.value.length > 20000) {
                    status.textContent = 'Shorten the policy to 20,000 characters or fewer.';
                    fields.body.focus();
                    return;
                }
                request({ action: 'save', id: policy.id, version: policy.version, revision: policy.revision,
                    ...Object.fromEntries(Object.entries(fields).map(([k,v]) => [k,v.value])),
                    controls: selected.filter(row => row.input.checked).map(row => row.id) }, () => {
                    show('Draft saved', button('Review draft', () => open(policy, 'draft', controls)), back());
                });
            });
            show('Policy draft', form);
        }
        view.append(button('Open policy list', list));
        return { requestLeave(accept) {
            if (!dirty || win.confirm('Leave and discard unsaved policy changes?')) return accept();
        }, destroy() { closed = true; clear(); panel.remove(); } };
    }
    root.NoFriesPolicyLibrary = { mount };
}(globalThis));
