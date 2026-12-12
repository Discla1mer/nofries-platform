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
            return { id: control.id, title: control.title, status: publication.responseOptions.find(option => option.id === id).label,
                gap: id !== 'yes', action: question.guidance.startingActions[0], evidence: question.guidance.evidenceExamples[0] };
        });
    }
    // Page numbers are PDF positions, including covers. Keep these references outside
    // the published questionnaire so existing submissions retain their original digests.
    const docs = 'https://static.info.content.health.nz/docs/';
    const guidance = (part, audience) => docs + 'HISO/HISO-10029-' + part +
        '-2023-Health-Information-Security-Framework-Guidance-for-' + audience + '.pdf';
    const ncsc = 'https://www.ncsc.govt.nz/assets/guidance/Documents/NCSC-Minimum-cyber-security-standards-2025-v3.pdf';
    const profiles = [
        ['HHSP', 'HISO 10029.1:2023', 'Hospitals', guidance(1, 'Hospitals'), 4],
        ['HMS', 'HISO 10029.2:2023', 'Check scope on PDF p. 4', guidance(2, 'Micro-to-Small-Organisations'), 4],
        ['HML', 'HISO 10029.3:2023', 'Check scope on PDF p. 5', guidance(3, 'Medium-to-Large-Organisations'), 5],
        ['HSUP', 'HISO 10029.4:2025 helper (July 2026)', 'Suppliers', docs + 'health-pros/topics/cyber-security/Helper-Document-HISO-10029.4.2025-HISF-Guidance-for-Suppliers.pdf', 2]
    ];
    // NCSC Level 2 table and scope of overlap, then Health NZ control/page by
    // profile. A null represents a deliberate gap, never a match by topic alone.
    const mfa = ['Multi-factor authentication', 29], least = ['Least privilege', 37];
    const mapping = {
        MF1: [mfa, 'MFA on critical and external systems. HHSP and HML cover internet-facing systems here.',
            [39, 53], null, [39, 48], null],
        MF2: [mfa, 'MFA on third-party services. HHSP and HML address cloud policy. HMS covers software selection.',
            [15, 83], [14, 27], [15, 76], null],
        MF3: [mfa, 'MFA for privileged accounts.', [41, 55], [7, 17], [41, 50], null],
        MF4: [mfa, 'Retain logs of failed MFA attempts. HISF covers event logs more broadly.',
            [70, 123], [18, 31], [70, 111], [61, 31]],
        MF5: [mfa, 'Review failed MFA attempts. HISF covers log analysis more broadly.',
            [70, 122], [18, 32], [70, 111], [61, 31]],
        LP1: [least, 'Grant, review and remove access.', [40, 54], [7, 16], [40, 49], [35, 21]],
        LP2: [least, 'Review privileged activity. The supplier guidance covers general log analysis.',
            [41, 55], [18, 31], [41, 50], [61, 31]],
        LP3: [least, 'Separate everyday and privileged work.', [41, 55], null, [41, 50], null],
        LP4: [least, 'Limit local administrator rights where possible. No workstation-specific match verified.',
            null, null, null, null],
        LP5: [least, 'Identify systems for least privilege. HISF covers access rules.',
            [10, 49], [7, 16], [10, 45], [9, 8]],
        RM1: [['Risk management', 7], 'Identify risks and track treatments. Risk tolerance needs a separate check.',
            [32, 103], [5, 14], [32, 94], [28, 17]],
        SA1: [['Security awareness', 11], 'Induction training. Check the topics and programme reviews separately.',
            [22, 22], [1, 7], [22, 21], [20, 14]],
        AI1: [['Assets and their importance', 16], 'Identify critical systems. The full asset inventory still needs review.',
            [34, 28], [3, 9], [34, 27], [5, 7]],
        SC1: [['Secure configuration of software', 21], 'Baseline settings. Check new systems and updates separately. HMS covers devices.',
            [60, 116], [12, 23], [60, 106], [52, 27]],
        PA1: [['Patching', 25], 'Track relevant updates. Check priorities, approvals and rollback separately.',
            [59, 115], [8, 18], [59, 105], [51, 27]],
        DU1: [['Detect unusual behaviour', 33], 'Follow up alerts. Also check central logs and detection rules.',
            [70, 123], [19, 33], [70, 112], [61, 31]],
        DR1: [['Data recovery', 41], 'Test restores. Check backup coverage and recovery targets separately.',
            [57, 108], [11, 22], [57, 99], [49, 26]],
        RP1: [['Response planning', 45], 'Unmapped at Level 2. Exercises do not establish how teams update plans or assign roles.',
            [7, 31], [20, 35], [7, 30], [7, 8]]
    };
    const standard = 'NCSC Minimum Cyber Security Standards 2025 (v3 PDF), CS-CMM Level 2';
    function mappingBlock(row) {
        const [[topic, page], note, ...refs] = mapping[row.id];
        const citations = profiles.map(([prefix, version, , url], i) => {
            const ref = refs[i];
            if (!ref) return [prefix + ' unmapped', version];
            const [control, position] = ref;
            return [prefix + String(control).padStart(2, '0'), version + ', PDF p. ' + position, url + '#page=' + position];
        });
        const source = [topic + ' p. ' + page, standard, ncsc + '#page=' + page];
        const title = row.title + ' — ' + row.status;
        const text = [title, standard + ' · ' + source[0], note,
            ...citations.map(([label, detail]) => label + ' · ' + detail)].join('\n');
        return ['article', text, { title, source, note, citations }];
    }
    const publications = [
        [standard, ncsc],
        ...profiles.map(([prefix, version, scope, url, page]) => [prefix + ' · ' + version + ' · ' + scope, url + '#page=' + page])
    ];
    function report(record, publication) {
        const items = rows(record, publication), gaps = items.filter(row => row.gap);
        const a = record.assessment;
        return [['h2', 'Health Level 2 readiness report'], ['p', 'Answers as at ' + new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeZone: 'Pacific/Auckland' }).format(new Date(a.submission.submittedAt))],
            ['p', 'Scope: ' + a.scopePopulation.description], ['p', publication.statements.claim],
            ...publication.statements.limitations.map(text => ['p', text]),
            ['p', 'Keep patient details out of the report.'],
            ['h3', 'Improvement plan'], ['p', gaps.length ? 'Start with access and sign-in. Assign an owner and review date for each action. Keep evidence locally.' : 'All sampled practices were reported in place. Review the remaining official criteria.'],
            ...gaps.flatMap(row => [['h4', row.title + ' — ' + row.status], ['p', row.action], ['p', 'Evidence to check: ' + row.evidence]]),
            ['h3', 'Health NZ HISF mapping'],
            ['p', 'No Fries maps partial coverage only. Unmapped means we could not verify a match. Answers give no maturity rating or assurance.'],
            ['p', 'Check which Health NZ profiles apply to your work. Review each role separately.'],
            ...publications.map(([label, url]) => ['a', label, url]),
            ...items.map(mappingBlock), ['p', publication.statements.attribution],
            ['p', 'HISF references adapted from Health New Zealand | Te Whatu Ora.'],
            ['a', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/']];
    }
    function mount(container, { record, publication, isCurrent, reread }) {
        const doc = container.ownerDocument, win = doc.defaultView;
        const section = doc.createElement('section');
        section.className = 'paid-results health-readiness';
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
        function link(label, url, detail) {
            const el = node('a', label);
            el.href = url;
            el.referrerPolicy = 'no-referrer';
            if (detail) {
                el.title = detail;
                el.setAttribute('aria-label', label + ' · ' + detail);
            }
            return el;
        }
        for (const [tag, text, data] of blocks.slice(1)) {
            if (tag === 'a') {
                const line = node('p', '');
                line.append(link(text, data));
                section.append(line);
            } else if (tag === 'article') {
                const article = node(tag, ''), refs = node('p', '');
                const [label, detail, url] = data.source;
                article.append(node('h4', data.title), link(label, url, detail), node('p', data.note));
                data.citations.forEach(([control, version, href], i) => {
                    if (i) refs.append(' · ');
                    refs.append(href ? link(control, href, version) : control);
                });
                article.append(refs);
                section.append(article);
            } else section.append(node(tag, text));
        }
        button.onclick = async () => {
            if (!live() || button.disabled) return;
            button.disabled = true;
            try {
                const current = await reread();
                if (!live() || current.assessment.assessmentId !== record.assessment.assessmentId ||
                    current.assessment.submission?.responseSetSha256 !== record.assessment.submission.responseSetSha256) throw new Error();
                const text = report(current, publication).map(([tag, value, url]) =>
                    tag === 'a' ? value + ' — ' + url : value).join('\n\n');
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
