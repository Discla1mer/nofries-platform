(function (root, build) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = build();
    else root.NoFriesRequirementsReviewReport = build();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const statuses = { not_started: 'Not started', in_progress: 'In progress', met: 'Met' };
    const kinds = {
        self_reported: 'Self-reported', document_reviewed: 'Document reviewed', system_observed: 'System observed'
    };
    const title = 'Independent review of security requirements';
    const limitations = 'This is a documentary review of the organisation’s records. It is not a SOC 2 report, ' +
        'audit opinion or certification. It does not test operating effectiveness except where evidence is marked “System observed”.';
    const independence = 'The named reviewer is responsible for declaring any relationship or interest that could affect their judgement.';
    const text = value => typeof value === 'string' ? value.trim() : '';
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
        'October', 'November', 'December'];
    // #1453: print a calendar date as "9 December 2026"; anything else the reviewer typed stays as typed.
    function longDate(value) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
        if (!match) return value;
        const [year, month, day] = match.slice(1).map(Number);
        const date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return value;
        return day + ' ' + months[month - 1] + ' ' + year;
    }

    // The caller supplies the review context, notes and evidence alongside the register rows.
    function buildReviewReport(input = {}) {
        const counts = { not_started: 0, in_progress: 0, met: 0 };
        const requirements = (input.requirements || []).map(row => {
            if (!Object.hasOwn(statuses, row.status)) throw new RangeError('Unrecognised requirement status');
            const evidence = (row.evidence || []).map(item => {
                if (!Object.hasOwn(kinds, item.kind)) throw new RangeError('Unrecognised evidence kind');
                return { kind: item.kind, label: text(item.label), reviewedOn: text(item.reviewedOn) };
            });
            const corroborated = evidence.some(item => item.label &&
                (item.kind === 'document_reviewed' || item.kind === 'system_observed'));
            counts[row.status] += 1;
            return {
                requirementId: row.requirementId, displayOrder: row.displayOrder, name: text(row.name),
                source: text(row.source), owner: text(row.owner), status: row.status, evidence,
                statusLabel: row.status === 'met' && !corroborated ? 'Met (self-reported)' : statuses[row.status],
                reviewerNote: Array.from(text(row.reviewerNote)).slice(0, 2000).join('')
            };
        }).sort((a, b) => a.displayOrder - b.displayOrder);
        return {
            title, limitations, independence, organisationName: text(input.organisationName),
            preparedFor: text(input.preparedFor), reviewedOn: text(input.reviewedOn),
            reviewer: { name: text(input.reviewer?.name), organisation: text(input.reviewer?.organisation) },
            scope: text(input.scope), method: text(input.method), counts, requirements
        };
    }

    // Return a detached article so the caller can choose the screen or print host.
    function renderReviewReport(doc, report) {
        function el(tag, value) {
            const node = doc.createElement(tag);
            if (value !== undefined) node.textContent = value;
            return node;
        }

        const paper = el('article');
        paper.className = 'board-paper customer-review-report';
        const cover = el('header');
        const details = el('dl');
        for (const [label, value] of [
            ['Organisation', report.organisationName], ['Prepared for', report.preparedFor],
            ['Reviewer', [report.reviewer.name, report.reviewer.organisation].filter(Boolean).join(', ')],
            ['Review date', longDate(report.reviewedOn)]
        ]) details.append(el('dt', label), el('dd', value || 'Not recorded'));
        cover.append(el('h1', report.title), details);
        paper.append(cover);
        for (const [heading, value] of [
            ['Scope', report.scope], ['Method', report.method], ['Independence', report.independence],
            ['Limitations', limitations]
        ]) paper.append(el('h2', heading), el('p', value || 'Not recorded'));

        const summary = Object.entries(statuses).map(([key, label]) => label + ': ' + report.counts[key]);
        paper.append(el('h2', 'Status summary'), el('p', summary.join(' · ')), el('h2', 'Requirements'));
        if (!report.requirements.length) {
            paper.append(el('p', 'No requirements to review.'));
            return paper;
        }

        const table = el('table');
        table.setAttribute('aria-label', 'Requirements');
        const head = el('thead'), headings = el('tr');
        for (const label of ['Requirement and source', 'Status and owner', 'Evidence and reviewer note']) {
            const th = el('th', label);
            th.setAttribute('scope', 'col');
            headings.append(th);
        }
        head.append(headings);
        const body = el('tbody');
        for (const row of report.requirements) {
            const tr = el('tr');
            const identity = el('th');
            identity.setAttribute('scope', 'row');
            identity.append(el('strong', row.name), el('div', 'Source: ' + (row.source || 'Not recorded')));
            const status = el('td');
            status.append(el('strong', row.statusLabel), el('div', 'Owner: ' + (row.owner || 'Unassigned')));
            const review = el('td');
            if (row.evidence.length) {
                const list = el('ul');
                for (const item of row.evidence) {
                    list.append(el('li', [item.label, kinds[item.kind], longDate(item.reviewedOn)].filter(Boolean).join(' · ')));
                }
                review.append(list);
            } else review.append(el('p', 'No evidence reviewed'));
            if (row.reviewerNote) review.append(el('p', 'Reviewer note: ' + row.reviewerNote));
            tr.append(identity, status, review);
            body.append(tr);
        }
        table.append(head, body);
        paper.append(table);
        return paper;
    }
    return { buildReviewReport, renderReviewReport };
}));
