(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesPaidResults = factory();
}(globalThis, function () {
    'use strict';
    function rows(record, publication) {
        const a = record.assessment, ref = a.profileRef;
        if (record.schemaVersion !== 1 || a.moduleId !== 'cyber_security' || a.status !== 'submitted' ||
            !a.submission || a.submission.revision !== a.revision || ref.profileId !== 'nf-health-level-2-readiness' ||
            ref.profileVersion !== '2026-12-08.1' || ref.profileId !== publication.profile.id ||
            ref.profileVersion !== publication.profile.version || ref.catalogueSha256 !== publication.catalogueSha256 ||
            ref.sourceCatalogueSha256 !== publication.sourceCatalogueSha256) throw new Error('health_results_unavailable');
        const answers = new Map(a.responses.map(row => [row.itemId, row.optionId]));
        if (answers.size !== a.responses.length || answers.size !== publication.questions.length) throw new Error('health_answers_invalid');
        return publication.controls.slice().sort((a, b) => a.order - b.order).map(control => {
            const question = publication.questions.find(q => q.controlId === control.id);
            const id = answers.get(question.id);
            if (!question.responseOptionIds.includes(id)) throw new Error('health_answer_invalid');
            return { title: control.title, status: publication.responseOptions.find(option => option.id === id).label,
                gap: id !== 'yes', action: question.guidance.startingActions[0], evidence: question.guidance.evidenceExamples[0] };
        });
    }
    const sources = [
        ['Health sector letter, 2 March 2026', 'https://www.health.govt.nz/system/files/2026-05/4-letter-upholding-information-security-standards.pdf'],
        ['HISO 10029:2022 Health Information Security Framework', 'https://www.healthnz.govt.nz/health-professionals/guidance-standards/topic/digital-technologies/cyber-security-hub/health-security-frameworks'],
        ['NCSC maturity model', 'https://www.ncsc.govt.nz/protect-your-organisation/capability-maturity-model/'],
        ['NCSC multi-factor authentication', 'https://www.ncsc.govt.nz/protect-your-organisation/multi-factor-authentication/'],
        ['NCSC least privilege', 'https://www.ncsc.govt.nz/protect-your-organisation/least-privilege/'],
        ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/']
    ];
    function report(record, publication) {
        const items = rows(record, publication), gaps = items.filter(row => row.gap);
        const a = record.assessment;
        return [['h2', 'Health Level 2 readiness report'], ['p', 'Answers as at ' + new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeZone: 'Pacific/Auckland' }).format(new Date(a.submission.submittedAt))],
            ['p', 'Scope: ' + a.scopePopulation.description], ['p', publication.statements.claim],
            ...publication.statements.limitations.map(text => ['p', text]),
            ['h3', 'Improvement plan'], ['p', gaps.length ? 'Start with access and sign-in. Assign an owner and review date for each action. Keep evidence locally.' : 'All sampled practices were reported in place. Review the remaining official criteria.'],
            ...gaps.flatMap(row => [['h4', row.title + ' — ' + row.status], ['p', row.action], ['p', 'Evidence to check: ' + row.evidence]]),
            ['h3', 'Reported practices'], ...items.map(row => ['p', row.title + ' — ' + row.status]),
            ['p', publication.statements.attribution]];
    }
    function mount(container, { record, publication, isCurrent, reread }) {
        const doc = container.ownerDocument, win = doc.defaultView;
        const section = doc.createElement('section');
        section.className = 'paid-results';
        container.replaceChildren(section);
        const live = () => container.contains(section) && isCurrent();
        function node(tag, text) { const el = doc.createElement(tag); el.textContent = text; return el; }
        const handle = { destroy() { section.remove(); } };
        if (!live()) return handle;
        let blocks;
        try { blocks = report(record, publication); } catch { section.textContent = 'These saved results are unavailable.'; return handle; }
        const button = node('button', 'Download readiness report');
        button.type = 'button'; button.className = 'dashboard-button';
        const notice = node('p', ''); notice.setAttribute('role', 'status');
        section.append(node(...blocks[0]), button, notice);
        for (const block of blocks.slice(1)) section.append(node(...block));
        for (const [title, url] of sources) {
            const line = node('p', ''), link = node('a', title);
            link.href = url; line.append(link); section.append(line);
        }
        button.onclick = async () => {
            if (!live() || button.disabled) return;
            button.disabled = true;
            try {
                const current = await reread();
                if (!live() || current.assessment.assessmentId !== record.assessment.assessmentId ||
                    current.assessment.submission?.responseSetSha256 !== record.assessment.submission.responseSetSha256) throw new Error();
                const text = [...report(current, publication).map(block => block[1]), ...sources.map(pair => pair.join(' — '))].join('\n\n');
                const url = win.URL.createObjectURL(new win.Blob([text], { type: 'text/plain;charset=utf-8' }));
                const link = doc.createElement('a'); link.download = 'health-level-2-readiness.txt'; link.href = url;
                section.append(link); link.click(); link.remove(); win.setTimeout(() => win.URL.revokeObjectURL(url), 60000);
            } catch { if (live()) notice.textContent = 'The report is unavailable. Reopen your assessment to try again.'; }
            finally { button.disabled = false; }
        };
        return handle;
    }
    return { mount, report, groups: (record, publication) => rows(record, publication).map(row => ({ title: row.title, readiness: row.status })) };
}));
