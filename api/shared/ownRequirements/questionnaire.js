(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./parseRequirements'), require('./questionnaireWorkbook'), require('./questionnaireSources'));
    else root.NoFriesCustomerQuestionnaire = factory(root.NoFriesRequirementsParser, root.NoFriesQuestionnaireWorkbook, root.NoFriesQuestionnaireSources);
}(globalThis, function (requirements, spreadsheets, sources) {
    'use strict';

    // Keep spreadsheet row numbers, repeated questions and line breaks. A question
    // can start with a numbered clause which the pasted-list parser would remove.
    function readCsv(text) {
        const malformed = () => new RangeError('Check the quotes and commas in the CSV, then choose it again.');
        if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) throw malformed();
        const rows = [];
        let cells = [], cell = '', quoted = false, closed = false, number = 1;
        for (let i = 0; i <= text.length; i++) {
            const c = text[i];
            if (quoted) {
                if (c === undefined) throw malformed();
                if (c !== '"') cell += c;
                else if (text[i + 1] === '"') { cell += c; i++; }
                else { quoted = false; closed = true; }
            } else if (c === ',' || c === '\r' || c === '\n' || c === undefined) {
                if (cells.length >= 64) throw new RangeError('Use up to 64 columns.');
                cells.push(cell);
                cell = '';
                closed = false;
                if (c === ',') continue;
                if (c === '\r' && text[i + 1] === '\n') i++;
                if (cells.some(value => value.trim())) {
                    if (rows.length && rows[0].cells.length !== cells.length) throw malformed();
                    rows.push({ number, cells });
                }
                if (rows.length > 201) throw new RangeError('Use up to 200 questions at a time.');
                cells = [];
                number++;
            } else if (closed) throw malformed();
            else if (c === '"' && !cell) quoted = true;
            else if (c === '"') throw malformed();
            else cell += c;
        }
        if (!rows.length) throw new RangeError('Choose a file with at least one question.');
        return rows;
    }

    function questions(rows, column, headings, sheet) {
        const selected = rows.slice(headings ? 1 : 0).map(({ number, cells }) => {
            const question = cells[column];
            if (question === null) throw new RangeError('Use plain text for the question in row ' + number + '.');
            if (!question?.trim()) throw new RangeError('Row ' + number + ' has no question in that column.');
            if (question.length > 2000) throw new RangeError('The question in row ' + number + ' exceeds 2,000 characters.');
            return { source: (sheet ? sheet + ' · ' : '') + 'Row ' + number, question };
        });
        if (!selected.length || selected.length > 200) throw new RangeError('Choose between 1 and 200 questions.');
        requirements.validateReviewSize(selected.map(row => row.question));
        return selected;
    }

    function reviewedCsv(rows) {
        if (!rows.length || rows.some(row => row.reviewed !== true || row.stale || !row.answer.trim())) throw new Error('review_required');
        function cell(text) {
            // A spreadsheet must display user text literally, even after whitespace.
            const prefix = /^[\s\u200b]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(text) ? "'" : '';
            return '"' + prefix + text.replaceAll('"', '""') + '"';
        }
        const sourced = rows.some(row => row.selected);
        const header = ['Source', 'Question', 'Answer', 'Status'];
        if (sourced) header.push('Draft source and qualifications');
        const data = rows.map(row => {
            const values = [row.source, row.question, row.answer, 'Reviewed'];
            if (sourced) values.push(row.selected ? sources.basis(row.selected) : '');
            return values;
        });
        return [header, ...data].map(line => line.map(cell).join(',')).join('\r\n');
    }

    // One mounted register owns the entire draft. The host receives no file,
    // question or answer, even when it rechecks access before the download.
    function mount(host, saved, port, leave) {
        const doc = host.ownerDocument, win = doc.defaultView;
        const node = (tag, text = '', className = '') => Object.assign(doc.createElement(tag), { textContent: text, className });
        const panel = node('div', '', 'picture-print-hide');
        host.replaceChildren(panel);
        const live = el => host.contains(panel) && panel.contains(el) && port.isCurrent();
        function button(title, run, primary = false) {
            const control = node('button', title, 'dashboard-button' + (primary ? '' : ' dashboard-button-secondary'));
            control.type = 'button';
            control.addEventListener('click', () => { if (!control.disabled && live(control)) run(); });
            return control;
        }
        function page(title) {
            const heading = node('h2', title);
            heading.tabIndex = -1;
            panel.replaceChildren(heading);
            heading.focus();
        }
        function field(title, input) {
            const label = node('label', title, 'dashboard-field');
            label.append(input);
            panel.append(label);
        }
        const error = node('p', '', 'dashboard-error');
        error.setAttribute('role', 'alert');
        function choose() {
            page('Answer a questionnaire');
            panel.append(node('p', 'Your file and answers stay in this tab. Leaving this page clears them.'));
            const file = node('input');
            file.autocomplete = 'off';
            file.type = 'file';
            file.accept = '.csv,.xlsx';
            field('Customer or insurer CSV or XLSX', file);
            error.textContent = '';
            panel.append(error);
            file.addEventListener('change', async () => {
                const selected = file.files[0];
                if (!selected || !live(file)) return;
                file.disabled = true;
                try {
                    if (!/\.(csv|xlsx)$/i.test(selected.name) || selected.size > 1024 * 1024) throw new RangeError('Choose a CSV or XLSX up to 1 MB.');
                    const bytes = await selected.arrayBuffer();
                    if (!live(file)) return;
                    if (/\.csv$/i.test(selected.name)) columns(readCsv(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
                    else {
                        const book = await spreadsheets.workbook(bytes);
                        if (live(file)) worksheets(book);
                    }
                } catch (cause) {
                    if (!live(file)) return;
                    file.value = '';
                    file.disabled = false;
                    error.textContent = /\.xlsx$/i.test(selected.name) ? 'Choose an unprotected XLSX workbook or save the questions as CSV.' :
                        cause instanceof RangeError ? cause.message : 'Save the file as UTF-8 CSV and try again.';
                }
            });
            const choices = node('div', '', 'dashboard-contact-actions');
            if (saved.length) panel.append(node('h3', 'Or use saved requirements'), choices);
            for (const source of new Set(saved.map(row => row.source))) {
                const group = saved.filter(row => row.source === source);
                choices.append(button(source + ' (' + group.length + ')', () =>
                    start(group.map(row => ({ source, question: row.name, requirementId: row.requirementId })))));
            }
            const actions = node('div', '', 'dashboard-contact-actions');
            actions.append(button('Cancel', leave));
            panel.append(actions);
        }
        function worksheets(book) {
            page('Choose a worksheet');
            const choices = node('div', '', 'dashboard-contact-actions');
            error.textContent = '';
            panel.append(choices, error, button('Choose another file', choose));
            for (const sheet of book) {
                const select = button(sheet.name, async () => {
                    for (const option of choices.children) option.disabled = true;
                    try {
                        const rows = await sheet.read();
                        if (live(select)) columns(rows, sheet.name);
                    } catch (cause) {
                        if (!live(select)) return;
                        for (const option of choices.children) option.disabled = false;
                        error.textContent = cause instanceof RangeError ? cause.message : 'Choose another sheet or save the questions as CSV.';
                    }
                });
                choices.append(select);
            }
        }
        function columns(rows, sheet) {
            page('Choose the question column');
            const headings = node('input');
            headings.type = 'checkbox';
            headings.checked = rows[0].cells.some(value => /^(question|question text|requirement)s?$/i.test(value?.trim()));
            const label = node('label', ' First row contains headings');
            label.prepend(headings);
            const choices = node('div', '', 'dashboard-contact-actions');
            error.textContent = '';
            panel.append(label, choices, error, button('Choose another file', choose));
            const width = Math.max(...rows.map(row => row.cells.length));
            for (let column = 0; column < width; column++) {
                const sample = rows[0].cells[column] || '';
                choices.append(button('Column ' + (column + 1) + (sample ? ' · ' + sample.slice(0, 60) : ''), () => {
                    try { start(questions(rows, column, headings.checked, sheet)); }
                    catch (cause) { if (!(cause instanceof RangeError)) throw cause; error.textContent = cause.message; }
                }));
            }
        }

        function start(items) {
            const rows = items.map(row => ({ ...row, answer: '', reviewed: false }));
            function sourceBlock(item, original) {
                const block = node('div');
                if (original) {
                    if (!item.exact) block.append(node('p', 'Related question only · ' + item.question));
                    block.append(node('p', 'Original draft · ' + item.answer));
                }
                if (item.saved) for (const line of item.history) block.append(node('p', line, 'ncsc-preserve-text'));
                if (item.followUp) block.append(node('p', item.followUp));
                if (original || item.saved) for (const note of item.notes) block.append(node('p', note));
                block.append(node('h4', item.label), node('p', item.prompt), node('p', 'Scope · ' + item.scope, 'ncsc-preserve-text'));
                return block;
            }
            function suggestion(row, index, answer, box, credit) {
                if (row.selected) {
                    if (row.stale) box.append(node('p', 'This source has changed. Start this answer again.', 'dashboard-error'));
                    credit.textContent = row.selected.attribution;
                    box.append(sourceBlock(row.selected, true), button('Start this answer again', () => {
                        if (win.confirm('Clear this answer and its source?')) {
                            Object.assign(row, { answer: '', selected: null, reviewed: false, stale: false });
                            edit(index);
                        }
                    }));
                    return;
                }
                if (!port.sources || row.answer) return;
                const label = node('p');
                label.setAttribute('role', 'status');
                const choices = node('div', '', 'dashboard-contact-actions');
                const find = button('Find a draft from my check', () => load(false));
                const previous = button('Find a saved draft', () => load(true));
                choices.append(find);
                if (port.savedSources) choices.append(previous);
                async function load(saved) {
                    find.disabled = previous.disabled = true;
                    label.textContent = saved ? 'Looking for saved wording…' : 'Checking your submitted answers…';
                    try {
                        const candidates = saved ? await port.savedSources() : await port.sources();
                        if (!live(find) || answer.value) return;
                        const matches = sources.suggest(row.question, candidates, saved);
                        if (!matches.length) {
                            label.textContent = saved ? 'No saved wording for this exact question. Try your check or write an answer.' :
                                'No matching draft. Write your own answer below.';
                            return;
                        }
                        function present(i) {
                            const item = matches[i];
                            const title = node('h4', item.saved ? 'Previous wording' : item.exact ? 'Matching question' : 'Related question ' + (i + 1) + ' of ' + matches.length);
                            title.tabIndex = -1;
                            const controls = node('div', '', 'dashboard-contact-actions');
                            const confirm = node('input');
                            confirm.type = 'checkbox';
                            const use = button(item.saved ? 'Use saved wording' : 'Use this draft', () => {
                                if (answer.value || item.saved && !confirm.checked) return;
                                Object.assign(row, { selected: item, answer: item.draft, reviewed: false });
                                edit(index);
                                panel.querySelector('textarea').focus();
                            });
                            controls.append(use);
                            if (matches.length > 1) controls.append(button('Next suggestion', () => present((i + 1) % matches.length)));
                            controls.append(button('Write my own', () => { box.replaceChildren(); credit.textContent = ''; answer.focus(); }));
                            credit.textContent = item.attribution;
                            box.replaceChildren(title, node('p', item.draft, 'ncsc-preserve-text'), sourceBlock(item, false));
                            if (item.saved) {
                                const review = node('label');
                                review.append(confirm, node('span', ' I checked this wording against our current settings.'));
                                use.disabled = true;
                                confirm.addEventListener('change', () => { use.disabled = !confirm.checked; });
                                box.append(review);
                            }
                            box.append(controls);
                            title.focus();
                        }
                        present(0);
                    } catch {
                        if (live(find)) label.textContent = saved ? 'Saved drafts are unavailable. Try your check or write an answer.' :
                            'Your check could not load. Try again or write your own answer.';
                    } finally { find.disabled = previous.disabled = false; }
                }
                box.append(choices, label);
            }
            function edit(index) {
                const row = rows[index];
                page('Question ' + (index + 1) + ' of ' + rows.length);
                const status = node('p');
                const showStatus = () => { status.textContent = row.source + (row.reviewed ? ' · Reviewed' : ' · Draft'); };
                status.setAttribute('role', 'status');
                showStatus();
                panel.append(status, node('h3', row.question, 'ncsc-preserve-text'));
                const answer = node('textarea');
                answer.rows = 4;
                answer.value = row.answer;
                answer.autocomplete = 'off';
                answer.spellcheck = false;
                const box = node('div'), credit = node('footer');
                if (!row.selected) panel.append(box);
                suggestion(row, index, answer, box, credit);
                answer.readOnly = row.stale === true;
                field('Your answer', answer);
                if (row.selected) panel.append(box);
                error.textContent = '';
                answer.addEventListener('input', () => {
                    if (!live(answer)) return;
                    if (row.stale) return;
                    row.answer = answer.value;
                    row.reviewed = false;
                    if (!row.selected) {
                        box.replaceChildren();
                        credit.textContent = '';
                        if (!row.answer) suggestion(row, index, answer, box, credit);
                    }
                    error.textContent = '';
                    showStatus();
                });
                const actions = node('div', '', 'dashboard-contact-actions');
                if (!row.stale) actions.append(button('Mark as reviewed', () => {
                    if (!answer.value.trim()) { error.textContent = 'Write an answer before marking it as reviewed.'; answer.focus(); return; }
                    if (answer.value.length > 4000) { error.textContent = 'Keep your answer to 4,000 characters.'; answer.focus(); return; }
                    row.answer = answer.value;
                    row.reviewed = true;
                    const next = rows.findIndex((other, i) => i > index && !other.reviewed);
                    if (next === -1) summary();
                    else edit(next);
                }, true));
                if (index > 0) actions.append(button('Previous', () => edit(index - 1)));
                if (index + 1 < rows.length) actions.append(button('Next', () => edit(index + 1)));
                actions.append(button('All answers', summary));
                panel.append(error, actions, credit);
            }
            function summary() {
                const count = rows.filter(row => row.reviewed).length;
                page(count + ' of ' + rows.length + ' reviewed');
                error.textContent = '';
                const actions = node('div', '', 'dashboard-contact-actions');
                panel.append(actions, error);
                if (count === rows.length) {
                    actions.append(port.gate(() => {
                        const download = button('Download reviewed CSV', async () => {
                            download.disabled = true;
                            try {
                                const used = rows.filter(row => row.selected);
                                const candidates = used.some(row => row.selected.saved) ? await port.savedSources() :
                                    used.length ? await port.sources() : [];
                                if (!live(download)) return;
                                const fresh = await port.check();
                                if (!live(download)) return;
                                const group = fresh.requirements.filter(item => item.source === rows[0].source);
                                if (fresh.canWrite !== true || rows[0].requirementId && (group.length !== rows.length || rows.some((row, i) =>
                                    group[i].requirementId !== row.requirementId || group[i].name !== row.question))) {
                                    error.textContent = 'Access or a requirement has changed. Start again from Your requirements.';
                                    return;
                                }
                                const changed = used.filter(row => !sources.stillCurrent(row.selected, row.question, candidates));
                                if (changed.length) {
                                    changed.forEach(row => { row.stale = true; row.reviewed = false; });
                                    summary();
                                    error.textContent = changed.some(row => row.selected.saved) ?
                                        'A saved draft or its source has changed. Start the affected answers again.' :
                                        'Your check or evidence has changed. Start the affected answers again.';
                                    return;
                                }
                                const link = node('a');
                                const url = win.URL.createObjectURL(new win.Blob([reviewedCsv(rows)], { type: 'text/csv;charset=utf-8' }));
                                link.href = url;
                                link.download = 'reviewed-answers.csv';
                                panel.append(link);
                                try { link.click(); }
                                finally { link.remove(); win.setTimeout(() => win.URL.revokeObjectURL(url), 0); }
                            } catch {
                                if (live(download)) error.textContent = 'Could not confirm this download. Check your connection and try again.';
                            } finally { download.disabled = false; }
                        }, true);
                        return download;
                    }));
                } else actions.append(button('Review next draft', () => edit(rows.findIndex(row => !row.reviewed)), true));
                actions.append(button('Close questionnaire', () => {
                    if (!rows.some(row => row.answer) || win.confirm('Clear the answers from this page?')) leave();
                }));
                const cited = rows.find(row => row.selected);
                if (cited) panel.append(node('p', 'The CSV includes your final answers, check questions, qualifications and dates. Scope and private notes stay here.'));
                const list = node('ol', '', 'dashboard-attention-list');
                rows.forEach((row, index) => {
                    const item = node('li', '', 'dashboard-attention-item');
                    item.append(node('p', row.source + (row.reviewed ? ' · Reviewed' : ' · Draft')),
                        node('h3', row.question, 'ncsc-preserve-text'), node('p', row.answer || 'No answer yet', 'ncsc-preserve-text'));
                    if (row.selected) item.append(sourceBlock(row.selected, true));
                    item.append(button('Edit answer ' + (index + 1), () => edit(index)));
                    list.append(item);
                });
                panel.append(list);
                if (cited) panel.append(node('footer', cited.selected.attribution));
            }
            edit(0);
        }
        choose();
    }
    return { readCsv, questions, reviewedCsv, mount };
}));
