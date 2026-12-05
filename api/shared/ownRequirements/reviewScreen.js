(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./parseRequirements'));
    else root.NoFriesRequirementsReview = factory(root.NoFriesRequirementsParser);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (parser) {
    'use strict';
    // Local-only component, deliberately not in a dashboard manifest or route.
    let nextReview = 0;
    function mountRequirementsReview(host, { onImport, onCancel } = {}) {
        const doc = host.ownerDocument;
        const editable = typeof onImport === 'function';
        const viewId = ++nextReview;
        const questionInputs = [];
        let form, source, save;
        function element(tag, text, className) {
            const el = doc.createElement(tag);
            if (text !== undefined) el.textContent = text;
            if (className) el.className = className;
            return el;
        }
        const section = element('section', undefined, 'dashboard-panel ncsc-questionnaire');
        const heading = element('h2', 'Review your requirements');
        const help = element('p', 'Paste one requirement per line. Numbered lists and bullets work too. Indent a line to continue the previous item.');
        const label = element('label', 'Requirements to review');
        const input = element('textarea');
        input.rows = 6;
        label.append(input);
        const preview = element('button', 'Preview requirements', 'dashboard-button');
        preview.type = 'button';
        const status = element('p');
        status.setAttribute('role', 'status');
        const list = element('ol');
        list.setAttribute('aria-label', 'Requirements in pasted order');
        const note = element('p', editable
            ? 'Add the reviewed questions to this list only. It clears when you leave or refresh.'
            : 'This preview stays on this page. It does not save anything or change your assessment.', 'dashboard-muted');
        function labelledField(text, field, id) {
            const wrapper = element('div'), label = element('label', text);
            field.id = 'requirements-import-' + viewId + '-' + id;
            label.htmlFor = field.id;
            wrapper.append(label, field);
            return wrapper;
        }
        function clear() {
            list.replaceChildren();
            list.hidden = true;
            questionInputs.length = 0;
            if (save) save.hidden = true;
            if (source) {
                source.parentElement.hidden = true;
                source.disabled = true;
            }
            status.textContent = '';
            input.removeAttribute('aria-invalid');
        }
        function review() {
            clear();
            let rows;
            try { rows = parser.parseRequirements(input.value); }
            catch (error) {
                if (!(error instanceof RangeError)) throw error;
                status.textContent = error.message;
                input.setAttribute('aria-invalid', 'true');
                input.focus();
                return;
            }
            if (!rows.length) {
                status.textContent = 'Paste at least one requirement, then choose Preview requirements.';
                input.setAttribute('aria-invalid', 'true');
                input.focus();
                return;
            }
            const content = doc.createDocumentFragment();
            for (const row of rows) {
                const item = element('li');
                if (editable) {
                    const question = element('textarea');
                    question.value = row.text;
                    question.rows = 2;
                    question.required = true;
                    const title = 'Question ' + row.number + (row.sourceNumber ? ' (source ' + row.sourceNumber + ')' : '');
                    questionInputs.push(question);
                    item.append(labelledField(title, question, row.number));
                } else {
                    if (row.sourceNumber !== null) item.append(element('strong', 'Source ' + row.sourceNumber + ': '));
                    item.append(doc.createTextNode(row.text));
                }
                content.append(item);
            }
            list.append(content);
            list.hidden = false;
            if (editable) {
                save.hidden = false;
                source.parentElement.hidden = false;
                source.disabled = false;
                questionInputs[0].focus();
            }
            status.textContent = rows.length + (rows.length === 1 ? ' requirement' : ' requirements') + ' to review.';
        }
        if (editable) {
            form = element('form', undefined, 'dashboard-profile-form');
            form.autocomplete = 'off';
            source = element('input');
            source.type = 'text';
            source.required = true;
            source.placeholder = 'e.g. Customer contract or insurer';
            save = element('button', 'Add reviewed requirements', 'dashboard-button');
            save.type = 'submit';
            const cancel = element('button', 'Cancel import', 'dashboard-button dashboard-button-secondary');
            cancel.type = 'button';
            cancel.addEventListener('click', onCancel);
            const actions = element('div', undefined, 'dashboard-contact-actions');
            actions.append(save, cancel);
            form.append(list, labelledField('Source for these questions', source, 'source'), actions);
            form.addEventListener('submit', event => {
                event.preventDefault();
                if (!questionInputs.length) return;
                const empty = [...questionInputs, source].find(field => !field.value.trim());
                if (empty) {
                    status.textContent = empty === source ? 'Enter the source.' : 'Fill in every reviewed question.';
                    empty.focus();
                    return;
                }
                const names = questionInputs.map(field => field.value.trim());
                try { parser.validateReviewSize(names); }
                catch (error) { status.textContent = error.message; questionInputs[0].focus(); return; }
                onImport(names, source.value.trim());
            });
        }
        clear();
        input.addEventListener('input', () => {
            const hadPreview = questionInputs.length > 0;
            clear();
            if (hadPreview) status.textContent = 'Preview the updated text before adding it.';
        });
        preview.addEventListener('click', review);
        section.append(heading, help, label, preview, status, editable ? form : list, note);
        host.replaceChildren(section);
        if (editable) input.focus();
    }
    return { mountRequirementsReview };
}));
