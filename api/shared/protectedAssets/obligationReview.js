(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesObligationReview = factory();
}(globalThis, function () {
    'use strict';
    // Monthly review (#1401) on Your requirements. A person links one of their own
    // requirements to a published No Fries review guide, records the facts that
    // decide whether it applies, and notes when they last checked it. The server
    // decides applicability from those facts; this page never does. Self-reported
    // only: a readiness record, not legal advice or proof of compliance.
    const FIELDS = Object.freeze([
        ['dataKinds', 'What information do you hold?', true, { operational: 'Business and operational data', personal: 'Personal information about people', health: 'Health information' }],
        ['activities', 'What do you do?', true, { 'supplier-management': 'Use suppliers who handle our information', 'health-services': 'Provide health services', 'online-sales': 'Sell online' }],
        ['sector', 'Sector', false, { health: 'Health', retail: 'Retail', 'professional-services': 'Professional services', other: 'Other' }],
        ['hosting', 'Where is your information hosted?', false, { nz: 'New Zealand', au: 'Australia', other: 'Another country', multiple: 'More than one country' }],
        ['support', 'Where are your systems supported from?', false, { nz: 'New Zealand', au: 'Australia', other: 'Another country', multiple: 'More than one country' }],
        ['auPresence', 'Do you operate in Australia?', false, { yes: 'Yes', no: 'No' }],
        ['turnover', 'Annual turnover', false, { 'aud-up-to-3m': 'A$3 million or less', 'aud-over-3m': 'More than A$3 million' }]
    ]);
    const ANSWERS = Object.freeze({ yes: 'Yes', partly: 'Partly', no: 'No', unknown: 'Not sure' });
    const PROOF = Object.freeze({ self_reported: 'self-reported', document_reviewed: 'document reviewed', system_observed: 'system observed' });
    const proofLabel = proof => Object.hasOwn(PROOF, proof.kind) ? PROOF[proof.kind] : 'proof level unknown';
    const APPLIES = Object.freeze({ applies: 'Applies', unknown: 'Answer the questions below to confirm', edition_unavailable: 'Guide no longer published' });
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const day = value => { const [y, m, d] = value.split('-'); return Number(d) + ' ' + MONTHS[Number(m) - 1] + ' ' + y; };

    // read() resolves to { scope, queue, editions } or throws. send(body) resolves to
    // { status: 'saved' | 'conflict' | 'refused', value }. newId() returns a UUID.
    function mount(root, { data, requirements = [], canWrite = false, read, send, newId, readChecks }) {
        const doc = root.ownerDocument;
        let state = data, more = [], cursor = data.queue.next;
        // A refresh starts a new list; a page that arrives for an older list is dropped.
        let listGeneration = 0, paging = null;
        const content = doc.createElement('section');
        content.className = 'obligation-review';
        const notice = doc.createElement('p');
        notice.setAttribute('role', 'status');
        notice.className = 'dashboard-muted';
        root.replaceChildren(content, notice);
        const node = (tag, text, cls) => {
            const el = doc.createElement(tag);
            if (text) el.textContent = text;
            if (cls) el.className = cls;
            return el;
        };
        function button(text, run, secondary = true) {
            const b = node('button', text, 'dashboard-button' + (secondary ? ' dashboard-button-secondary' : ''));
            b.type = 'button';
            b.addEventListener('click', run);
            return b;
        }
        const nameOf = id => requirements.find(row => row.requirementId === id)?.name || 'A requirement';
        const guideOf = item => state.editions.find(edition => edition.id === item.id && edition.version === item.version);

        async function act(body, message) {
            notice.textContent = 'Saving…';
            let result;
            try { result = await send(body); } catch (_) { result = null; }
            if (!root.isConnected) return;
            if (!result || result.status === 'refused') {
                notice.textContent = result?.message || 'That could not be saved. Refresh the page and try again.';
                return;
            }
            try { state = await read(); more = []; cursor = state.queue.next; listGeneration += 1; paging = null; } catch (_) { notice.textContent = 'Saved, but the list could not refresh. Refresh the page.'; return; }
            if (!root.isConnected) return;
            render();
            notice.textContent = result.status === 'conflict' ? 'Someone else changed this just now. This shows their latest version; check it and try again.' : message;
        }

        function queueItem(item) {
            const li = node('li');
            li.append(node('h4', nameOf(item.requirementId)));
            const guide = guideOf(item);
            if (guide) {
                const source = node('p', 'Guide: ' + guide.title + '. Source: ');
                const link = node('a', guide.citation.label);
                link.href = guide.citation.url; link.rel = 'noopener noreferrer'; link.target = '_blank';
                source.append(link);
                li.append(source, node('p', 'What to check: ' + guide.requiredProof.join(' '), 'dashboard-muted'));
            }
            li.append(node('p', (APPLIES[item.applicability] || 'Needs review') + ' · ' +
                (item.dueOn ? 'Due since ' + day(item.dueOn) : 'Not checked yet'), 'obligation-review-status'));
            if (item.proof) {
                li.append(node('p', 'Last checked on ' + day(item.proof.observedOn) + ' by ' + (item.proof.reviewedBy === 'you' ? 'you' : 'a colleague') +
                    ' (' + item.proof.ageDays + ' days ago, ' + proofLabel(item.proof) + ').', 'dashboard-muted'));
            }
            if (canWrite && item.applicability === 'applies') {
                const date = node('input');
                date.type = 'date'; date.value = state.queue.asOf; date.max = state.queue.asOf;
                const label = node('label', 'Checked on', 'dashboard-field');
                label.append(date);
                li.append(label, button('Mark as checked', () => act({ action: 'review', requirementId: item.requirementId, id: item.id,
                    version: item.version, reviewId: newId(), expectedReviewId: item.proof ? item.proof.reviewId : null, observedOn: date.value },
                'Recorded. It is due again in a month.'), false));
            }
            return li;
        }

        function comparisonPanel(mapping, guide) {
            const panel = node('details', '', 'dashboard-panel common-controls');
            panel.append(node('summary', 'Common controls · ' + guide.title),
                node('p', 'Compare one checklist with your saved NZ and AU privacy answers. Nothing changes in either check.'));
            const select = node('select');
            const label = node('label', 'Your requirement', 'dashboard-field');
            label.append(select);
            for (const row of requirements) {
                const option = node('option', row.name + ' · ' + row.source);
                option.value = row.requirementId;
                select.append(option);
            }
            select.value = requirements[0].requirementId;
            const result = node('div');
            const status = node('p', '', 'dashboard-muted');
            status.setAttribute('role', 'status');
            let turn = 0;
            function clear() {
                turn++;
                compare.disabled = false;
                result.replaceChildren();
                status.textContent = '';
            }
            function show(review, checks, row) {
                const scope = review.applicability;
                const proof = scope === 'applies' && review.linked ? review.proof : null;
                const title = node('h3', row.name);
                title.tabIndex = -1;
                const summary = node('div', '', 'picture-scope');
                summary.append(title, node('p', row.source + ' · ' +
                    ({ met: 'Met', in_progress: 'In progress', not_started: 'Not started' }[row.status] || 'Status unknown') + ' (self-reported)'));
                const link = node('a', 'NZ review guide v' + guide.version + ' · ' + day(guide.effectiveOn));
                link.href = guide.citation.url; link.rel = 'noopener noreferrer'; link.target = '_blank';
                summary.append(link, node('p', guide.requiredProof.join(' ')));
                if (scope !== 'applies') {
                    summary.append(node('p', scope === 'excluded' ? 'Outside this review’s scope.' :
                        'Review scope unknown. Check the answers under About your organisation.'));
                } else if (proof) {
                    summary.append(node('p', 'One shared review · ' + proofLabel(proof) + ' · observed ' + day(proof.observedOn) +
                        ' · ' + (proof.dueOn <= review.asOf ? 'due since ' : 'next due ') + day(proof.dueOn)));
                } else if (review.linked) {
                    summary.append(node('p', 'Linked. Record one check in Due now below.'));
                } else if (canWrite) {
                    const linkReview = button('Link for monthly review', async () => {
                        if (linkReview.disabled || !root.contains(linkReview)) return;
                        linkReview.disabled = true;
                        await act({ action: 'link', id: guide.id, version: guide.version, requirementId: row.requirementId },
                            'Linked. Record your check under Due now.');
                        linkReview.disabled = false;
                    }, false);
                    summary.append(node('p', 'Link this requirement to the NZ guide for one monthly review. This does not mark any point as met.'), linkReview);
                } else summary.append(node('p', 'No linked review.'));
                const items = node('ul', '', 'dashboard-attention-list');
                for (const ref of mapping.related) {
                    const { frameworkId, frameworkVersion, controlId } = ref.control;
                    const saved = checks[frameworkId];
                    const value = saved?.payload.answers[controlId];
                    const answer = Object.hasOwn(ANSWERS, value) ? ANSWERS[value] : 'Unknown';
                    const source = node('a', ref.label);
                    source.href = ref.url; source.target = '_blank'; source.rel = 'noopener noreferrer';
                    const item = node('li', '', 'dashboard-attention-item');
                    const detail = node('div');
                    detail.append(source, node('p', 'No Fries guide v' + frameworkVersion + ' · ' + ref.check, 'dashboard-muted'));
                    item.append(detail, node('strong', answer + (saved && Object.hasOwn(ANSWERS, value) ?
                        ' · ' + day(saved.updatedAt.slice(0, 10)) : '')));
                    items.append(item);
                }
                const au = checks.au_privacy?.payload.answers.scope;
                result.append(summary, node('h3', 'Saved answers · self-reported'),
                    node('p', (au === 'covered' ? 'You reported that the AU Privacy Act applies.' : 'AU scope unconfirmed.') +
                    ' Check each request separately. Dates show when each check was saved. This comparison is not certification.', 'dashboard-muted'), items);
                title.focus();
            }
            const compare = button('Compare saved answers', async () => {
                if (compare.disabled) return;
                clear();
                const mine = turn;
                const row = requirements.find(r => r.requirementId === select.value);
                if (!row) return;
                compare.disabled = true;
                status.textContent = 'Reading your review and checks…';
                const current = () => root.isConnected && root.contains(panel) && mine === turn;
                try {
                    const [response, checks] = await Promise.all([
                        send({ action: 'compare', id: guide.id, version: guide.version, requirementId: row.requirementId }), readChecks()
                    ]);
                    if (!current()) return;
                    const review = response?.value?.comparison;
                    if (response?.status !== 'saved' || review?.id !== guide.id || review.version !== guide.version ||
                        review.requirementId !== row.requirementId) throw new Error();
                    status.textContent = '';
                    show(review, checks, row);
                } catch {
                    if (current()) {
                        result.replaceChildren();
                        status.textContent = 'Could not compare these checks. Refresh and try again.';
                    }
                } finally { if (current()) compare.disabled = false; }
            });
            select.addEventListener('change', clear);
            panel.addEventListener('toggle', () => { if (!panel.open) clear(); });
            panel.append(requirements.length > 1 ? label : node('p', requirements[0].name + ' · ' + requirements[0].source), compare, status, result);
            return panel;
        }

        function linkForm() {
            const form = node('div', '', 'dashboard-panel');
            form.append(node('h3', 'Add a requirement to the monthly review'));
            if (!requirements.length) { form.append(node('p', 'Add your requirements above first.')); return form; }
            const pick = (label, options) => {
                const select = node('select');
                for (const [value, text] of options) { const option = node('option', text); option.value = value; select.append(option); }
                select.value = options[0][0];
                const wrap = node('label', label, 'dashboard-field'); wrap.append(select); form.append(wrap);
                return select;
            };
            const requirement = pick('Requirement', requirements.map(row => [row.requirementId, row.name]));
            const guide = pick('Review guide', state.editions.map(edition => [edition.id + '|' + edition.version, edition.title]));
            form.append(button('Add to review', () => {
                const [id, version] = guide.value.split('|');
                act({ action: 'link', id, version, requirementId: requirement.value }, 'Added to the monthly review.');
            }, false));
            return form;
        }

        function scopeForm() {
            const form = node('div', '', 'dashboard-panel');
            form.append(node('h3', 'About your organisation'), node('p',
                'These answers decide which guides apply. Leave anything you are not sure about as Not sure: the guide then stays in the list for review.', 'dashboard-muted'));
            const saved = state.scope.profile, readers = [];
            for (const [key, label, multiple, options] of FIELDS) {
                const set = node('fieldset');
                set.append(node('legend', label));
                if (multiple) {
                    const unsure = node('input'); unsure.type = 'checkbox'; unsure.checked = !Object.hasOwn(saved, key);
                    const boxes = Object.entries(options).map(([value, text]) => {
                        const box = node('input'); box.type = 'checkbox'; box.value = value;
                        box.checked = Object.hasOwn(saved, key) && saved[key].includes(value);
                        const wrap = node('label'); wrap.append(box, node('span', text)); set.append(wrap);
                        return box;
                    });
                    const wrap = node('label'); wrap.append(unsure, node('span', 'Not sure')); set.append(wrap);
                    // A concrete answer and Not sure exclude each other; a ticked answer always wins.
                    boxes.forEach(box => box.addEventListener('change', () => { if (box.checked) unsure.checked = false; }));
                    unsure.addEventListener('change', () => { if (unsure.checked) boxes.forEach(box => { box.checked = false; }); });
                    readers.push(profile => {
                        const chosen = boxes.filter(box => box.checked).map(box => box.value);
                        if (chosen.length || !unsure.checked) profile[key] = chosen;
                    });
                } else {
                    const select = node('select');
                    for (const [value, text] of [['', 'Not sure'], ...Object.entries(options)]) {
                        const option = node('option', text); option.value = value; select.append(option);
                    }
                    select.value = Object.hasOwn(saved, key) ? saved[key] : '';
                    set.append(select);
                    readers.push(profile => { if (select.value) profile[key] = select.value; });
                }
                form.append(set);
            }
            form.append(button('Save answers', () => {
                const profile = {};
                readers.forEach(apply => apply(profile));
                act({ action: 'scope', profile, expectedRevision: state.scope.revision }, 'Answers saved.');
            }, false));
            return form;
        }

        // The queue lives in its own box so loading another page only adds items: the
        // answers and check dates someone is still filling in are left as they are.
        const queueBox = node('div');
        let list = null, showMore = null;
        function moreButton() {
            if (showMore) showMore.remove();
            showMore = null;
            if (!cursor) return;
            const own = button('Show more', async () => {
                if (paging) return;
                const mine = {};
                paging = mine; own.disabled = true;
                const generation = listGeneration, asked = cursor;
                const result = await send({ action: 'queue', cursor: asked }).catch(() => null);
                if (paging !== mine) return;
                paging = null; own.disabled = false;
                if (!root.isConnected || generation !== listGeneration || asked !== cursor) return;
                if (!result || result.status !== 'saved') { notice.textContent = 'More items could not load. Refresh the page.'; return; }
                const page = result.value.queue.items;
                more = more.concat(page);
                cursor = result.value.queue.next;
                if (list) page.forEach(item => list.append(queueItem(item)));
                else if (page.length) renderQueue();
                moreButton();
            });
            own.disabled = Boolean(paging);
            showMore = own;
            queueBox.append(own);
        }
        function renderQueue() {
            const items = [...state.queue.items, ...more];
            list = null; showMore = null;
            if (items.length) {
                list = node('ul', '', 'dashboard-attention-list');
                list.setAttribute('aria-label', 'Due for review');
                items.forEach(item => list.append(queueItem(item)));
                queueBox.replaceChildren(node('h3', 'Due now'), list);
            } else queueBox.replaceChildren(node('p', 'Nothing is due for review right now.'));
            moreButton();
        }

        function render() {
            // #1449: the explanation and the due list sit on a cream card, like the forms below.
            const intro = node('div', '', 'dashboard-panel');
            intro.append(node('h2', 'Monthly review'), node('p',
                'Link a requirement to a No Fries review guide and record when you last checked it. Each check is due again a month later. ' +
                'Your readiness records. Not legal advice.', 'dashboard-intro'), queueBox);
            content.replaceChildren();
            if (requirements.length && readChecks) {
                for (const mapping of state.commonGuides || []) {
                    const guide = guideOf(mapping);
                    if (guide && mapping.related.length) content.append(comparisonPanel(mapping, guide));
                }
            }
            content.append(intro);
            renderQueue();
            if (canWrite) content.append(linkForm(), scopeForm());
        }
        render();
        return { destroy() { root.replaceChildren(); } };
    }
    return Object.freeze({ mount, FIELDS });
}));
