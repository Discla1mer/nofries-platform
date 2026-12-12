(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesAccessReview = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const header = 'organisation,account,access';
    const limit = 32768;
    function parse(text, code) {
        const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
        if (text.length > limit || lines.shift() !== header || !lines.length || lines.length > 500 ||
            !/^[a-f0-9]{24}$/.test(code)) throw new Error('invalid_csv');
        const seen = new Set();
        return lines.map(line => {
            const row = line.split(',');
            const [organisation, account, access] = row;
            if (row.length !== 3 || organisation !== 'org-' + code || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(account) ||
                seen.has(account.toLowerCase()) || !['user', 'admin'].includes(access)) throw new Error('invalid_csv');
            seen.add(account.toLowerCase());
            return { account, access };
        });
    }

    const intervals = { monthly: 1, quarterly: 3, yearly: 12 };
    const dateLabel = day => new Date(day).toLocaleDateString('en-NZ', { dateStyle: 'medium', timeZone: 'UTC' });

    // Anchor each occurrence to the first due date so a short February never shifts March.
    function schedule(first, cadence) {
        if (!Object.hasOwn(intervals, cadence) || !/^[1-9]\d{3}-\d\d-\d\d$/.test(first) ||
            new Date(first).toISOString().slice(0, 10) !== first) throw new Error('invalid_schedule');
        const [year, month, day] = first.split('-').map(Number);
        const months = intervals[cadence];
        const dates = [0, 1, 2].map(step => {
            const target = month - 1 + step * months;
            const last = new Date(Date.UTC(year, target + 1, 0)).getUTCDate();
            const iso = new Date(Date.UTC(year, target, Math.min(last, day))).toISOString();
            if (iso.startsWith('+')) throw new Error('invalid_schedule');
            return iso.slice(0, 10);
        });
        // RFC 5545 §3.3.10. Pick the earlier of the requested day and the last day.
        const rule = 'FREQ=MONTHLY;INTERVAL=' + months + (day > 28 ? ';BYMONTHDAY=' + day + ',-1;BYSETPOS=1' : '');
        return { dates, rule };
    }

    // A local all-day event. Never put organisation, audit or account data in a calendar.
    function calendar(first, cadence, uid, signedAt) {
        const { rule } = schedule(first, cadence);
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(uid) ||
            new Date(signedAt).toISOString() !== signedAt) throw new Error('invalid_calendar');
        return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//No Fries//Access Reviews//EN', 'BEGIN:VEVENT',
            'UID:' + uid, 'DTSTAMP:' + signedAt.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z'),
            'DTSTART;VALUE=DATE:' + first.replace(/-/g, ''), 'RRULE:' + rule,
            'SUMMARY:Review Microsoft 365 access', 'CLASS:PRIVATE', 'TRANSP:TRANSPARENT',
            'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
    }

    function mount(root, isCurrent, service) {
        const doc = root.ownerDocument;
        function make(tag, text, style) {
            const el = doc.createElement(tag);
            if (style) el.className = style;
            if (text) el.textContent = text;
            return el;
        }
        const panel = make('section', '', 'dashboard-panel access-review');
        panel.setAttribute('aria-label', 'Microsoft 365 access review');
        const body = make('div'), status = make('p');
        status.setAttribute('role', 'status');
        status.tabIndex = -1;
        let version = 0, url;
        const current = id => id === version && panel.isConnected && isCurrent();
        function button(text, click, secondary = false) {
            const control = make('button', text, 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''));
            control.type = 'button';
            control.addEventListener('click', () => {
                if (panel.contains(control) && !control.disabled && isCurrent()) click(control);
            });
            return control;
        }
        function download(content, file, type) {
            if (url) URL.revokeObjectURL(url);
            url = URL.createObjectURL(new Blob([content], { type }));
            const link = make('a');
            link.href = url;
            link.download = file;
            link.click();
        }
        function field(label, control) {
            const box = make('label', label, 'dashboard-field');
            box.append(control);
            return box;
        }
        function reset(message) {
            version++;
            if (url) URL.revokeObjectURL(url);
            url = null;
            body.replaceChildren(start);
            start.disabled = false;
            status.textContent = message;
        }
        const start = button('Start access review', async () => {
            const id = ++version;
            start.disabled = true;
            status.textContent = 'Checking access…';
            try {
                const operationId = service.newId();
                const { status: result, value } = await service.send({ action: 'start', operationId });
                if (!current(id)) return;
                if (result !== 200 || value?.operationId !== operationId || !/^[a-f0-9]{64}$/.test(value.reviewDigest) ||
                    !/^[a-f0-9]{24}$/.test(value.organisationCode) || !/^[a-f0-9]{16}$/.test(value.reviewerCode) ||
                    !/^\d{4}-\d\d-\d\d$/.test(value.today)) throw new Error();
                choose(value);
            } catch {
                if (current(id)) reset('Could not confirm your access. Refresh Evidence and try again.');
            }
        });
        const clear = button('Clear review', () => { reset(''); start.focus(); }, true);
        function choose(scope) {
            const file = make('input'), rows = make('div');
            file.type = 'file';
            file.accept = '.csv,text/csv';
            const template = button('Download CSV template', () =>
                download(header + '\norg-' + scope.organisationCode + ',,\n', 'access-review.csv', 'text/csv'), true);
            file.addEventListener('change', async () => {
                const id = ++version, source = file.files?.[0];
                rows.replaceChildren();
                status.textContent = '';
                if (!source || !current(id)) return;
                try {
                    if (source.size > limit) throw new Error();
                    const accounts = parse(await source.text(), scope.organisationCode);
                    if (current(id)) decisions(rows, scope, accounts, file, template);
                } catch {
                    if (current(id)) status.textContent = 'Check the organisation code, unique account references and access column. Use this organisation’s template for up to 500 accounts.';
                }
            });
            status.textContent = '';
            body.replaceChildren(template, make('p', 'Repeat the organisation code on every row. Use a reference such as A12 for each account and enter user or admin. List admins once. Leave out names and email addresses.'),
                field('Choose the completed CSV (up to 32 KB)', file), rows, clear);
            template.focus();
        }
        function decisions(rows, scope, accounts, file, template) {
            const date = make('input'), next = make('input');
            date.type = next.type = 'date';
            date.max = scope.today;
            next.min = new Date(Date.parse(scope.today) + 86400000).toISOString().slice(0, 10);
            const admins = accounts.filter(row => row.access === 'admin').length;
            const users = accounts.length - admins;
            rows.append(make('h3', 'Review each account'), make('p', users + (users === 1 ? ' user' : ' users') +
                ' · ' + admins + (admins === 1 ? ' admin' : ' admins')),
                field('Account list date', date));
            const choices = accounts.map(row => {
                const select = make('select');
                for (const label of ['Choose a decision', 'Keep access', 'Follow up']) select.append(make('option', label));
                rows.append(field(row.account + ' · ' + (row.access === 'admin' ? 'Admin' : 'User'), select));
                return select;
            });
            for (const el of [date, next, ...choices]) el.addEventListener('change', () => { status.textContent = ''; });
            const repeat = make('select'), preview = make('p');
            for (const [key, label] of [['', 'No repeat'], ['monthly', 'Monthly'], ['quarterly', 'Every three months'], ['yearly', 'Yearly']]) {
                const option = make('option', label);
                option.value = key;
                repeat.append(option);
            }
            preview.setAttribute('role', 'status');
            function showSchedule() {
                preview.textContent = '';
                if (!repeat.value || !next.value || !next.validity.valid) return true;
                try {
                    const { dates } = schedule(next.value, repeat.value);
                    preview.textContent = 'First three dates · ' + dates.map(dateLabel).join(' · ') +
                        '. After sign-off, import the calendar file to set up the series. Your calendar manages reminders.';
                    return true;
                } catch {
                    preview.textContent = 'Choose an earlier date for the series.';
                    return false;
                }
            }
            for (const el of [next, repeat]) el.addEventListener('change', showSchedule);
            const sign = button('Sign off and download', async () => {
                const id = version;
                const missing = choices.find(el => el.selectedIndex < 1);
                if (!date.value || !date.validity.valid || missing || !next.value || !next.validity.valid) {
                    status.textContent = 'Check the list date, choose a decision for every account and set a future review date.';
                    ((!date.value || !date.validity.valid) ? date : missing || next).focus();
                    return;
                }
                if (!showSchedule()) { next.focus(); return; }
                const record = { scope: 'Microsoft 365 access · supplied CSV', organisation: service.organisation,
                    organisationCode: scope.organisationCode, reviewerCode: scope.reviewerCode, observedOn: date.value,
                    nextReviewOn: next.value, ...(repeat.value ? { cadence: repeat.value } : {}),
                    decisions: accounts.map((row, i) => ({ ...row, decision: choices[i].value })) };
                for (const el of [sign, file, template, date, next, repeat, clear, ...choices]) el.disabled = true;
                status.textContent = 'Recording sign-off…';
                try {
                    const bytes = new TextEncoder().encode(JSON.stringify(record));
                    const hash = await crypto.subtle.digest('SHA-256', bytes);
                    if (!current(id)) return;
                    const recordSha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
                    const { operationId, reviewDigest } = scope;
                    const { status: result, value } = await service.send({ action: 'sign', confirmed: true, operationId, reviewDigest, recordSha256 });
                    if (!current(id)) return;
                    if ([401, 403, 409].includes(result)) return reset('Access or review details changed. Start a new review.');
                    if (result !== 200 || value?.operationId !== operationId || value.recordSha256 !== recordSha256 ||
                        !/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-a[a-f0-9]{3}-[a-f0-9]{12}$/.test(value.eventId) ||
                        new Date(value.signedAt).toISOString() !== value.signedAt) throw new Error();
                    const { signedAt, eventId } = value;
                    const save = () => download(JSON.stringify({ record, operationId, recordSha256, signedAt, eventId }, null, 2),
                        'access-review-' + scope.today + '.json', 'application/json');
                    const follow = choices.filter(el => el.selectedIndex === 2).length;
                    body.replaceChildren(make('p', 'Signed off by reviewer ' + scope.reviewerCode + '. ' + follow +
                        ' to follow up. Next review ' + dateLabel(record.nextReviewOn) + '.'), button('Download record again', save), clear);
                    if (record.cadence) {
                        let calendarId;
                        body.append(make('p', 'Repeat from ' + dateLabel(record.nextReviewOn) + ' · ' + repeat.selectedOptions[0].textContent +
                            '. Import once into your calendar. The event says only “Review Microsoft 365 access”.'),
                        button('Download calendar file', () => {
                            calendarId ||= service.newId();
                            download(calendar(record.nextReviewOn, record.cadence, calendarId, signedAt),
                                'access-review.ics', 'text/calendar');
                        }), clear);
                    }
                    status.textContent = 'Keep the JSON record securely. No Fries cannot recover the account decisions.';
                    status.focus();
                    save();
                } catch {
                    if (current(id) && panel.contains(sign)) {
                        status.textContent = 'Sign-off could not be confirmed. Retry to check this same record.';
                        sign.textContent = 'Retry sign-off';
                        sign.disabled = false;
                    }
                } finally { clear.disabled = false; }
            });
            rows.append(field('Next review date', next), field('Repeat in your calendar', repeat), preview, make('p', 'You are reviewer ' + scope.reviewerCode +
                '. Sign off only after checking the whole list. No Fries logs your sign-off. Only the download contains your decisions.'), sign);
        }
        panel.append(make('h2', 'Microsoft 365 access review'), make('p', 'Check user and admin access for ' + service.organisation +
            ' from a CSV. The list stays on this device. No permissions change.'), body, status);
        reset('');
        root.append(panel);
        return { destroy() { reset(''); panel.remove(); } };
    }
    return { mount, parse, schedule, calendar };
}));
