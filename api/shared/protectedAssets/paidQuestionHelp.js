// Compose inside the selected questionnaire asset with its exact-publication lookup.
// This view only reads the current question. Its caller owns access and the form.
function createPaidQuestionHelp(doc, publication, question, lookup) {
    'use strict';
    const iso = publication.framework.id === 'iso-iec-27001';
    const node = (tag, text, className) => {
        const element = doc.createElement(tag);
        if (text) element.textContent = text;
        if (className) element.className = className;
        return element;
    };
    function disclosure(title, className) {
        const details = node('details', '', className);
        const summary = node('summary', title);
        details.append(summary);
        details.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !details.open) return;
            event.preventDefault();
            event.stopPropagation();
            details.open = false;
            summary.focus();
        });
        return details;
    }
    // HTML keeps the decision sequence readable in order when cards reflow or CSS is off.
    function trail(steps) {
        const list = node('ol', '', 'paid-help-trail');
        list.setAttribute('role', 'list');
        for (const { label, text } of steps) {
            const card = node('li');
            card.append(node('strong', label), node('span', text));
            list.append(card);
        }
        return list;
    }
    function notes(title, text) {
        const p = node('p', '', 'paid-help-note');
        p.append(node('strong', title), node('span', text));
        return p;
    }
    function published(parent) {
        const guidance = question.guidance;
        if (guidance.summary) parent.append(node('p', guidance.summary));
        if (guidance.evidenceExamples?.length) {
            const list = node('ul');
            for (const example of guidance.evidenceExamples) list.append(node('li', example));
            parent.append(node('h3', 'Evidence to consider'), list);
        }
        for (const action of guidance.startingActions || []) parent.append(node('p', action));
    }
    function nist(parent, entry) {
        const profile = entry.serviceProfile;
        if (profile) {
            parent.append(node('h3', profile.service), trail([
                { label: 'Current practice', text: profile.current },
                { label: 'Chosen target', text: profile.target },
                { label: 'Proof to keep', text: entry.proof }
            ]));
        } else {
            parent.append(trail([
                { label: 'First step', text: entry.nextStep },
                { label: 'Proof to keep', text: entry.proof },
                { label: 'Time to review', text: entry.review }
            ]));
        }
        const choices = disclosure('Compare answer examples', 'paid-help-extra');
        const list = node('dl', '', 'paid-help-answers');
        for (const option of publication.responseOptions) {
            if (question.responseOptionIds.includes(option.id) && Object.hasOwn(entry.examples, option.id)) {
                list.append(node('dt', option.label), node('dd', entry.examples[option.id]));
            }
        }
        choices.append(list);
        parent.append(choices);
        if (profile) {
            const apply = disclosure('Apply this to your business', 'paid-help-extra');
            apply.append(node('p', profile.prompt), notes('First step', entry.nextStep),
                notes('Review', entry.review), notes('Scope of this example', entry.scopeNote));
            parent.append(apply);
        } else parent.append(notes('Scope of this example', entry.scopeNote));
    }
    const help = disclosure(iso ? 'Help with scope and evidence' : 'Help with practice and proof',
        'ncsc-question-help paid-question-help ' + (iso ? 'paid-help-iso' : 'paid-help-nist'));
    function populate() {
        if (!help.open) return;
        help.removeEventListener('toggle', populate);
        const entry = lookup?.get(publication, question.id);
        if (!entry) {
            if (question.guidance) published(help);
            return;
        }
        if (iso) {
            help.append(node('p', entry.firstAction), trail(entry.steps), notes('Scope of this example', entry.limit));
        } else nist(help, entry);
        if (question.guidance) {
            const extra = disclosure('General question guidance', 'paid-help-extra');
            published(extra);
            help.append(extra);
        }
    }
    help.addEventListener('toggle', populate);
    return help;
}

if (typeof module === 'object' && module.exports) module.exports = { createPaidQuestionHelp };
