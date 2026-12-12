(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesPolicyDraft = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const templates = [
        ['Information security', 'We keep a list of the information and services we rely on. Each has an owner who checks access, records risks and agrees what to fix first.',
            'Who checks the list after a change? Where do we record exceptions and when do they expire?'],
        ['Acceptable use', 'We use approved accounts and apps for work. We lock devices when we step away and report lost devices promptly.',
            'Which devices can we use at home? Who can approve a new app? How do we report a loss?'],
        ['Access', 'We give each person their own account and only the access their role needs. We check access when roles change and remove it when people leave.',
            'Who approves access? Which accounts need an extra sign-in check? When do we review administrator access?'],
        ['Backup', 'We keep a separate, protected copy of important information. We practise restoring it and record what worked and what needs fixing.',
            'What do we copy and how often? How quickly do we need it back? Who checks the last restore test?'],
        ['Incident response', 'We report suspected incidents promptly. The response lead records decisions, coordinates recovery and checks who needs to know.',
            'Who takes the first call outside business hours? How do we reach the team if email is down? Who checks for privacy impacts?'],
        ['Privacy', 'We explain why we collect personal information, limit who can use it and review when to delete it. We pass questions and concerns to our privacy lead.',
            'What do we keep in New Zealand, Australia or elsewhere? Who handles access requests and reviews proposed sharing?'],
        ['AI use', 'We use approved AI tools for agreed tasks. We keep confidential information out of prompts and check outputs before using them.',
            'Which tasks need human review? Who checks a new tool and records how it handles our information?']
    ];

    function mount(root, isCurrent, metadata) {
        const doc = root.ownerDocument, win = doc.defaultView;
        const make = (tag, text, style) => {
            const el = doc.createElement(tag);
            if (text) el.textContent = text;
            if (style) el.className = style;
            return el;
        };
        const panel = make('details', '', 'dashboard-panel policy-draft');
        const active = () => root.contains(panel) && isCurrent();
        const start = make('div'), editor = make('form'), preview = make('section');
        editor.autocomplete = 'off';
        preview.hidden = editor.hidden = true;
        panel.append(make('summary', 'Draft a policy'),
            make('p', 'Only this tab holds your draft. Download a copy before leaving. Keep personal details and secrets out.'),
            start, editor, preview);
        function button(text, action, secondary = false) {
            const el = make('button', text, 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''));
            el.type = 'button';
            el.addEventListener('click', () => { if (active()) action(); });
            return el;
        }
        function field(label, type, limit) {
            const wrap = make('label', label, 'dashboard-field');
            const el = make(type === 'textarea' ? type : 'input');
            if (type !== 'textarea') el.type = type;
            if (limit) el.maxLength = limit;
            el.required = true;
            el.spellcheck = false;
            el.addEventListener('input', () => el.setCustomValidity(''));
            wrap.append(el);
            editor.append(wrap);
            return el;
        }
        const choose = make('label', 'Starting point', 'dashboard-field'), select = make('select');
        for (const name of ['Paste or write my own', ...templates.map(row => row[0])]) select.append(make('option', name));
        choose.append(select);
        start.append(choose, button('Start draft', () => {
            const template = templates[select.selectedIndex - 1];
            title.value = template ? template[0] : '';
            body.value = template ? template[1] : '';
            guidance.textContent = template ? template[2] : 'Paste your existing policy as plain text, or write one here.';
            editor.hidden = false;
            start.hidden = true;
            title.focus();
        }));

        const title = field('Policy title', 'text', 120);
        const guidance = make('p');
        editor.append(guidance);
        const body = field('Policy text (up to 20,000 characters)', 'textarea');
        body.rows = 8;
        const owner = field('Owner role', 'text', 100), approver = field('Proposed approver role', 'text', 100);
        const version = field('Draft version', 'text', 32), due = field('Review due', 'date');
        version.defaultValue = '1';
        due.max = '9999-12-31';
        const links = make('details');
        links.append(make('summary', 'Link to NCSC check controls (optional)'),
            make('p', 'These links describe what the draft covers. They leave answers and scores unchanged.'));
        const controls = metadata.controls.map(control => {
            const wrap = make('label', '', 'policy-control'), box = make('input');
            box.type = 'checkbox';
            wrap.append(box, make('span', control.title));
            links.append(wrap);
            return { control, box };
        });
        const fields = [title, body, owner, approver, version];
        let dirty = false;
        function beforeUnload(event) {
            if (!dirty || !root.contains(panel)) return;
            event.preventDefault();
            event.returnValue = true;
        }
        function clearGuard() {
            dirty = false;
            win.removeEventListener('beforeunload', beforeUnload);
        }
        function markDirty() {
            if (!dirty && root.contains(panel)) {
                dirty = true;
                win.addEventListener('beforeunload', beforeUnload);
            }
        }
        editor.addEventListener('input', markDirty);
        editor.addEventListener('change', markDirty);
        const review = make('button', 'Preview draft', 'dashboard-button');
        review.type = 'submit';
        const discard = button('Start again', () => {
            if (dirty && !win.confirm('Discard this draft and start again?')) return;
            editor.reset();
            fields.forEach(el => el.setCustomValidity(''));
            links.open = false;
            clearGuard();
            editor.hidden = true;
            start.hidden = false;
            select.focus();
        }, true);
        const actions = make('div', '', 'dashboard-contact-actions');
        actions.append(review, discard);
        editor.append(links, actions);

        const heading = make('h2', 'Draft for review');
        heading.tabIndex = -1;
        const copy = make('div', '', 'policy-copy');
        const status = make('p');
        status.setAttribute('role', 'status');
        const download = button('Download draft (.txt)', () => {
            try {
                const url = win.URL.createObjectURL(new win.Blob([copy.textContent], { type: 'text/plain;charset=utf-8' }));
                const a = make('a');
                a.download = 'policy-draft.txt';
                a.href = url;
                try { a.click(); } finally { win.setTimeout(() => win.URL.revokeObjectURL(url), 1000); }
                status.textContent = 'Check your downloads before leaving.';
            } catch {
                status.textContent = 'Download unavailable. Select and copy the draft above.';
            }
        });
        const back = button('Edit draft', () => {
            preview.hidden = true;
            copy.textContent = status.textContent = '';
            editor.hidden = false;
            title.focus();
        }, true);
        const options = make('div', '', 'dashboard-contact-actions');
        options.append(download, back);
        preview.append(heading, copy, options, status);
        editor.addEventListener('submit', event => {
            event.preventDefault();
            if (!active()) return;
            if (body.value.length > 20000) {
                body.setCustomValidity('Shorten the policy to 20,000 characters or fewer.');
                body.reportValidity();
                return;
            }
            for (const el of fields) {
                if (!el.value.trim()) {
                    el.setCustomValidity('Enter some text.');
                    el.reportValidity();
                    return;
                }
            }
            const selected = controls.filter(row => row.box.checked).map(({ control }) => control.title + ' (' + control.id + ')');
            copy.textContent = [
                'DRAFT · ' + title.value.trim(), 'Version ' + version.value.trim(), 'Owner · ' + owner.value.trim(),
                'Proposed approver · ' + approver.value.trim(), 'Review due · ' + due.value,
                'Approval and publication unrecorded', '', body.value.trim(),
                ...(selected.length ? ['', 'Related NCSC check controls · ' + metadata.profileRef.profileVersion, ...selected] : [])
            ].join('\n');
            editor.hidden = true;
            preview.hidden = false;
            heading.focus();
        });
        root.append(panel);
        return {
            requestLeave(accept) {
                if (!dirty || win.confirm('Leave and discard the draft in this tab?')) return accept();
            },
            destroy() {
                clearGuard();
                fields.concat(due).forEach(el => { el.value = ''; });
                copy.textContent = '';
                panel.remove();
            }
        };
    }
    return { mount };
}));
