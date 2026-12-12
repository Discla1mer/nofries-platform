(function (root, factory) {
    'use strict';
    // #948 L13: the packaged results asset carries the live category grid and the
    // related NIST outcomes ahead of this renderer; they are handed over here and
    // kept off the page's globals.
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./paidCategoryGrid'), require('./paidRelatedOutcomes'));
    else {
        root.NoFriesPaidResults = factory(root.NoFriesPaidCategoryGrid, root.NoFriesRelatedOutcomes);
        delete root.NoFriesPaidCategoryGrid;
        delete root.NoFriesRelatedOutcomes;
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (categoryGrid, relatedOutcomes) {
    'use strict';
    const mounts = new WeakMap();
    const sha256 = /^[a-f0-9]{64}$/;
    const profiles = new Map([
        ['nf-nist-csf-2-0-core', ['2026-09-08.1', 'nist-cybersecurity-framework', '2.0', 'NIST CSF 2.0']],
        ['nf-iso-27001-2022-readiness', ['2026-11-19.1', 'iso-iec-27001', '2022', 'ISO 27001 readiness self-assessment']]
    ]);
    // Board prompts are editorial guidance. The registered publication supplies the
    // outcomes, response factors, function order and attribution.
    const functionPurpose = {
        GV: 'Set direction and accountability', ID: 'Understand assets and risks', PR: 'Safeguard services and data',
        DE: 'Spot signs of an incident', RS: 'Manage an incident', RC: 'Restore services'
    };
    const nistTopics = {
        'GV.OC': { topic: 'business needs', action: 'Pick a critical service and ask who relies on it and which commitments are at stake.' },
        'GV.RM': { topic: 'risk decisions', action: 'Ask the risk owner to show how a recent cyber risk decision was made.' },
        'GV.RR': { topic: 'roles and responsibilities', action: 'Name the person accountable for this outcome and check they have the authority to act.' },
        'GV.PO': { topic: 'security policy', action: 'Ask the policy owner to show where staff find the current policy and how changes reach them.' },
        'GV.OV': { topic: 'oversight', action: 'Agree which evidence the board will review and when it will check progress.' },
        'GV.SC': { topic: 'supplier risk', action: 'Choose a critical supplier and ask its owner to show how this outcome is checked.' },
        'ID.AM': { topic: 'assets and dependencies', action: 'Trace one critical service and check its assets and dependencies against the inventory.' },
        'ID.RA': { topic: 'assessing risk', action: 'Ask the risk owner to walk through a recent assessment and its evidence.' },
        'ID.IM': { topic: 'learning from experience', action: 'Choose a lesson from a recent review and check who will act on it.' },
        'PR.AA': { topic: 'identity and access', action: 'Ask the system owner to demonstrate this access safeguard on a critical service.' },
        'PR.AT': { topic: 'staff training', action: 'Ask someone in the affected role to demonstrate what they would do in a realistic situation.' },
        'PR.DS': { topic: 'protecting data', action: 'Choose a sensitive record and check how it is protected throughout its use.' },
        'PR.PS': { topic: 'platform security', action: 'Ask the platform owner to show the safeguard working on a system in scope.' },
        'PR.IR': { topic: 'keeping services running', action: 'Rehearse a disruption with the service owner and record how the service would keep running.' },
        'DE.CM': { topic: 'security monitoring', action: 'Ask the monitoring team to show what it can see for one critical service and where coverage stops.' },
        'DE.AE': { topic: 'investigating unusual activity', action: 'Walk through a recent alert and check what information helped staff decide what to do.' },
        'RS.MA': { topic: 'managing incidents', action: 'Rehearse an incident handover and check who can make the next decision.' },
        'RS.AN': { topic: 'incident analysis', action: 'Ask an investigator to show how they established what happened in a sample incident.' },
        'RS.CO': { topic: 'incident communications', action: 'Practise one incident update and check who must send it and who needs to receive it.' },
        'RS.MI': { topic: 'limiting incident damage', action: 'Ask responders to demonstrate how they would contain a realistic incident.' },
        'RC.RP': { topic: 'restoring services', action: 'Ask the recovery lead to exercise this outcome and show what needs to change.' },
        'RC.CO': { topic: 'recovery communications', action: 'Practise a recovery update and check that affected people receive the information they need.' }
    };
    const inOrder = rows => [...rows].sort((a, b) => a.order - b.order);
    function requireValue(condition) {
        if (!condition) throw new Error('paid_results_unavailable');
    }

    // Only consume the selected server read and its authorised, registered publication.
    // Server-side sealing, scope and access checks belong to the loader's read.
    function project(record, publication) {
        const a = record.assessment, ref = a.profileRef, expected = profiles.get(ref.profileId);
        requireValue(record.schemaVersion === 1 && a.moduleId === 'cyber_security' && expected &&
            ref.profileVersion === expected[0] && ref.frameworkId === expected[1] && ref.frameworkVersion === expected[2] &&
            publication.framework.id === ref.frameworkId && publication.framework.version === ref.frameworkVersion &&
            publication.profile.id === ref.profileId && publication.profile.version === ref.profileVersion &&
            ['catalogueSha256', 'sourceCatalogueSha256'].every(key => sha256.test(ref[key]) && ref[key] === publication[key]));
        requireValue(a.status === 'submitted' && a.submission && sha256.test(a.submission.responseSetSha256) &&
            typeof a.assessmentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(a.assessmentId) &&
            Number.isSafeInteger(a.revision) && a.revision > 0 && a.submission.revision === a.revision &&
            typeof a.submission.submittedAt === 'string' && new Date(a.submission.submittedAt).toISOString() === a.submission.submittedAt);
        const iso = ref.frameworkId === 'iso-iec-27001';
        const answers = new Map(a.responses.map(row => [row.itemId, row]));
        requireValue(a.responses.length === answers.size && answers.size === publication.questions.length);
        const options = new Map(publication.responseOptions.map(option => [option.id, option]));
        const domains = inOrder(publication.domains).map(domain => ({ ...domain, rows: [] }));
        const groups = new Map(domains.map(domain => [domain.id, domain]));
        const questions = new Map();
        for (const question of inOrder(publication.questions)) {
            if (!questions.has(question.controlId)) questions.set(question.controlId, []);
            questions.get(question.controlId).push(question);
        }
        const statement = [], gaps = [];
        for (const control of inOrder(publication.controls)) {
            for (const question of questions.get(control.id)) {
                const answer = answers.get(question.id), option = options.get(answer?.optionId);
                requireValue(option && question.responseOptionIds.includes(option.id));
                const annex = iso && /^A\.[5-8]\.\d+$/.test(control.id);
                const reason = answer.rationale?.text;
                requireValue(option.applicable ? answer.rationale === null :
                    (!iso || annex) && typeof reason === 'string' && reason.trim().length > 0);
                const row = { id: control.id, domainId: control.domainId, title: control.title, status: option.label, reason, applies: option.applicable,
                    factor: option.implementationFactor, weight: question.weight, action: question.guidance.startingActions[0] };
                // Clauses 4 to 10 also get an evidenced figure: In place without evidence counts as half there.
                // On screen only. The published factors, saved answers and issued outputs are unchanged.
                if (iso && !annex) row.evidenceFactor = option.id === 'in_place' ? 0.5 : option.implementationFactor;
                groups.get(control.domainId).rows.push(row);
                if (annex) statement.push(row);
                if ((row.applies || !iso) && row.factor !== 1) gaps.push(row);
            }
        }
        // Known gaps first, then uncertain answers. A tie stays in publication order.
        const rank = row => row.factor === null ? 2 : row.factor;
        gaps.sort((a, b) => rank(a) - rank(b));
        // The identity line stays in issued ISO exports; the page itself shows only the NZ date.
        return { title: expected[3], iso, answeredAt: a.submission.submittedAt, identity: 'Assessment ' + a.assessmentId + ' · Revision ' + a.revision + ' · Submitted ' + a.submission.submittedAt.slice(0, 10) + ' UTC',
            boardBrief: iso ? null : nistBoardBrief(gaps, answers.size, groups),
            groups: domains.map(domain => groupSummary(domain, iso)), statement, gaps: gaps.slice(0, 3) };
    }

    function nistBoardBrief(gaps, total, groups) {
        if (!gaps.length) return 'The team marked all ' + total + ' outcomes Yes. At the next board meeting, ask a service owner to show recent evidence that these practices are working.';
        const first = gaps[0], functionName = groups.get(first.domainId).title;
        const toConfirm = gaps.filter(row => row.factor === null).length;
        const known = gaps.length - toConfirm;
        const counts = 'The team reported gaps in ' + known + ' of ' + total + ' outcomes. ' +
            (toConfirm ? toConfirm + (toConfirm === 1 ? ' answer needs' : ' answers need') + ' confirmation.' : 'None were marked Unknown or Not applicable.');
        const priority = nistTopic(first).topic + ' (' + functionName + ', ' + first.id + ')';
        const decision = known
            ? 'Start with ' + priority + '. Agree who owns the next step, when it is due and what evidence the board will see.'
            : 'Ask management to check the answer about ' + priority + ' and bring supporting evidence to the next meeting.';
        return counts + ' ' + decision;
    }

    function nistTopic(row) {
        return nistTopics[row.id.split('-')[0]] || { topic: row.title, action: row.action };
    }

    function nistGapAction(gap) {
        if (gap.factor !== null) return nistTopic(gap).action;
        return gap.applies ? 'Find the person who can answer this question and ask for a dated example.'
            : 'Check the recorded reason against the scope and confirm whether this outcome applies.';
    }

    function groupSummary(domain, iso) {
        let weight = 0, credit = 0, unknown = 0, excluded = 0, evidenced = 0;
        const clause = iso && domain.rows.length > 0 && domain.rows.every(row => row.evidenceFactor !== undefined);
        for (const row of domain.rows) {
            if (!row.applies) {
                excluded++;
                if (iso) continue;
            }
            weight += row.weight;
            if (row.factor === null) unknown += row.weight;
            else credit += row.weight * row.factor;
            if (clause) evidenced += row.weight * row.evidenceFactor;
        }
        const percent = value => (iso ? Math.round(100 * value / weight) : (100 * value / weight).toFixed(1)) + '%';
        let readiness = 'No applicable controls';
        if (weight) readiness = unknown ? percent(credit) + '–' + percent(credit + unknown) : percent(credit);
        const applicable = domain.rows.length - excluded;
        const summary = { title: domain.id + ' · ' + domain.title, readiness,
            detail: iso ? applicable + ' applicable · ' + excluded + ' marked not applicable' :
                functionPurpose[domain.id] + ' · ' + domain.rows.length + ' outcomes · ' +
                    domain.rows.filter(row => row.applies && row.factor === null).length + ' unknown · ' + excluded + ' marked not applicable' };
        if (clause && weight) summary.evidenced = percent(evidenced);
        return summary;
    }

    const evidenceNote = 'For clauses 4 to 10, Working counts In place in full. Evidenced counts it as half, and only In place with evidence in full. ' +
        'A certification auditor will ask to see evidence for each clause. An answer without evidence won’t pass an audit.';
    const annexNote = 'Annex A is a list of possible controls to compare against, not a complete checklist. ' +
        'Your own Statement of Applicability covers all 93 Annex A controls and any extra controls your risks require.';
    const boardKind = 'iso_board_summary', statementKind = 'iso_statement_of_applicability';
    const reportIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
    const gapLabel = gap => gap.id + ' · ' + gap.title + ' — ' + gap.status;
    const rowDetail = row => 'Applicability: ' + (row.applies ? 'Applicable' : 'Marked not applicable') +
        '\nReason: ' + (row.reason || 'No reason recorded') + '\nStatus: ' + row.status;
    // #1200: on screen, only an excluded control has a reason to show. The form asks for no reason
    // on applicable controls. Issued Copy and Print output keeps rowDetail, so format 1 is unchanged.
    const rowScreenDetail = row => row.applies ? 'Applicable\nStatus: ' + row.status
        : 'Marked not applicable\nReason: ' + (row.reason || 'No reason given');

    function boardCopy(model, publication) {
        return {
            groupHeading: 'Readiness by ' + (model.iso ? 'clause group and theme' : 'function'),
            explanation: model.iso
                ? 'Figures use the answers in this submission. Partly in place counts as half. Items marked not applicable are excluded.'
                : 'Yes counts in full and Partial counts as half. A range starts at the reported readiness and ends at the result if every Unknown or Not applicable outcome were in place.',
            gapNote: !model.gaps.length ? 'No gaps were identified in the applicable answers.' : model.iso
                ? 'Lower reported readiness comes first. Ties follow publication order.'
                : 'Outcomes marked No come first, followed by those marked Partial. Unknown and Not applicable answers are items to check. Ties follow questionnaire order.',
            limit: model.iso ? 'This is a readiness self-assessment, not certification. For accredited certification, use an accredited certification body.' :
                'This summary reflects your own answers about the functions in scope. ' + publication.statements.attribution
        };
    }

    // The issuer freezes and hashes the UTF-8 bytes of this string. Format 1 uses
    // ordered JSON fields and an ordered list of [element, plain text] blocks.
    function isoContent(model, publication, outputKind) {
        requireValue(model.iso && (outputKind === boardKind || outputKind === statementKind));
        const blocks = [['h1', outputKind === boardKind ? 'Board summary' : 'Statement of Applicability'],
            ['p', model.title], ['p', model.identity]];
        if (outputKind === boardKind) {
            const copy = boardCopy(model, publication);
            blocks.push(['h2', copy.groupHeading]);
            for (const group of model.groups) blocks.push(['p', group.title + ' — ' + group.readiness + ' (' + group.detail + ')']);
            blocks.push(['p', copy.explanation], ['h2', 'Top gaps'], ['p', copy.gapNote]);
            for (const gap of model.gaps) blocks.push(['p', gap.action ? gapLabel(gap) + '\n' + gap.action : gapLabel(gap)]);
            blocks.push(['p', copy.limit]);
        } else {
            for (const row of model.statement) blocks.push(['p', row.id + ' · ' + row.title + '\n' + rowDetail(row)]);
        }
        return JSON.stringify({ formatVersion: 1, outputKind, blocks });
    }

    function projectIsoOutput(record, publication, outputKind) {
        return isoContent(project(record, publication), publication, outputKind);
    }

    function mount(container, { record, publication, isCurrent, issuedExports }) {
        mounts.get(container)?.destroy();
        const doc = container.ownerDocument, win = doc.defaultView;
        function node(tag, text, className) {
            const el = doc.createElement(tag);
            if (text !== undefined) el.textContent = text;
            if (className) el.className = className;
            return el;
        }
        const panel = node('section', undefined, 'paid-results');
        let paper;
        const handle = { destroy() {
            if (mounts.get(container) !== handle) return;
            paper?.remove();
            panel.remove();
            mounts.delete(container);
        } };
        const live = () => mounts.get(container) === handle && container.contains(panel) && isCurrent() === true;
        mounts.set(container, handle);
        container.replaceChildren(panel);
        let model;
        try {
            requireValue(live());
            model = project(record, publication);
        } catch {
            panel.textContent = 'These saved results are unavailable.';
            return handle;
        }
        const heading = node('h2', model.title);
        panel.append(heading, node('p', 'Answers as at ' + new Intl.DateTimeFormat('en-NZ',
            { dateStyle: 'medium', timeZone: 'Pacific/Auckland' }).format(new Date(model.answeredAt))));
        const board = node('section');
        const { groupHeading, explanation, gapNote, limit } = boardCopy(model, publication);
        board.append(node('h3', 'Board summary'));
        if (model.boardBrief) board.append(node('p', model.boardBrief));
        const groupTitle = node('h4', groupHeading);
        board.append(groupTitle);
        const list = node('ul', undefined, 'paid-readiness-groups');
        for (const group of model.groups) {
            const item = node('li');
            item.append(node('strong', group.title),
                node('span', group.evidenced ? 'Working ' + group.readiness + ' · Evidenced ' + group.evidenced : group.readiness),
                node('small', group.detail));
            list.append(item);
        }
        if (model.iso) board.append(list, node('p', explanation), node('p', evidenceNote));
        else board.append(node('p', explanation), list);
        // ISO: the live category grid above already lists the same groups, so they are not shown twice.
        handle.groupsShownAbove = () => { if (model.iso) groupTitle.hidden = list.hidden = true; };
        board.append(node('h4', 'Top gaps'));
        const gapList = node('ol');
        for (const gap of model.gaps) {
            const label = gapLabel(gap);
            const item = node('li'); item.append(node('strong', label));
            const action = model.iso ? gap.action : nistGapAction(gap);
            if (action) item.append(node('p', action));
            gapList.append(item);
        }
        board.append(node('p', gapNote), gapList);
        board.append(node('p', limit));
        panel.append(board);

        function exportControls(section, name, outputKind) {
            const issuedReportId = issuedExports?.reportIds?.[outputKind];
            if (!model.iso || typeof issuedExports?.read !== 'function' ||
                typeof issuedReportId !== 'string' || !reportIdPattern.test(issuedReportId)) return;
            const content = isoContent(model, publication, outputKind);
            const { assessmentId, revision: expectedRevision, submission: { responseSetSha256 } } = record.assessment;
            const notice = node('p'); notice.setAttribute('role', 'status');
            const controls = node('div', undefined, 'paid-results-controls');
            let pending = false;
            for (const verb of ['Copy', 'Print']) {
                const button = node('button', verb + ' ' + name.toLowerCase(), 'dashboard-button dashboard-button-secondary');
                button.type = 'button';
                // Retain the intent after a lost acknowledgement or local delivery failure.
                let intent;
                button.addEventListener('click', async function () {
                    if (pending || !live()) return;
                    pending = true;
                    try {
                        intent ??= Object.freeze({ outputKind, action: verb.toLowerCase(), issuedReportId, assessmentId,
                            expectedRevision, responseSetSha256, idempotencyKey: win.crypto.randomUUID() });
                        const { content: issuedContent, outputSha256, intent: receipt } = await issuedExports.read(intent);
                        requireValue(live() && issuedContent === content && typeof outputSha256 === 'string' && sha256.test(outputSha256) &&
                            Object.keys(intent).every(key => receipt?.[key] === intent[key]));
                        const hash = await win.crypto.subtle.digest('SHA-256', new TextEncoder().encode(issuedContent));
                        const hex = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
                        requireValue(hex === outputSha256 && live());
                        const { blocks } = JSON.parse(issuedContent);
                        if (verb === 'Copy') {
                            await win.navigator.clipboard.writeText(blocks.map(block => block[1]).join('\n\n'));
                            if (live()) notice.textContent = name + ' copied.';
                        } else {
                            paper = node('article', undefined, 'paid-results-paper');
                            for (const [tag, text] of blocks) paper.append(node(tag, text));
                            doc.body.append(paper);
                            try { win.print(); } finally { paper.remove(); }
                        }
                        intent = undefined;
                    } catch {
                        if (live()) notice.textContent = verb + ' is unavailable for this assessment.';
                    } finally { pending = false; }
                });
                controls.append(button);
            }
            section.append(controls, notice);
        }
        exportControls(board, 'Board summary', boardKind);
        if (model.iso) {
            const section = node('section'), title = 'Statement of Applicability';
            section.append(node('h3', title), node('p', annexNote));
            exportControls(section, title, statementKind);
            for (const row of model.statement) {
                const label = row.id + ' · ' + row.title;
                const item = node('article');
                item.append(node('h4', label), node('p', rowScreenDetail(row)));
                section.append(item);
            }
            panel.append(section);
        }
        return handle;
    }
    return Object.freeze({ mount, projectIsoOutput, groups: (record, publication) => project(record, publication).groups,
        categoryGrid: categoryGrid && typeof categoryGrid.mount === 'function' ? Object.freeze({ ...categoryGrid, mount(slot, input) {
            // The grid sits in the same container as these results; once it is up, tell them.
            const grid = categoryGrid.mount(slot, input);
            if (grid) mounts.get(slot.parentElement)?.groupsShownAbove?.();
            return grid;
        } }) : null,
        relatedOutcomes: relatedOutcomes && typeof relatedOutcomes.mount === 'function' ? relatedOutcomes : null });
}));
