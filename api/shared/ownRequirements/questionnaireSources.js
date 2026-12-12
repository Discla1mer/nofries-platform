(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('../protectedAssets/ncscQuestionnaire'), require('../protectedAssets/evidenceRegister'));
    } else root.NoFriesQuestionnaireSources = factory(root.NoFriesNcscQuestionnaire, root.NoFriesEvidenceRegister);
}(globalThis, function (check, evidence) {
    'use strict';
    const date = new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', dateStyle: 'medium' });
    const day = value => date.format(new Date(value));

    const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
    const text = (value, max) => typeof value === 'string' && value.trim() && value.length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u.test(value);
    const statuses = new Set(['in_place', 'reported_method', 'not_in_place', 'partly', 'not_confirmed', 'check_applicability']);

    // B3 can return a previous check's wording. Bind the envelope to the live
    // check and keep the original assessment and reuse dates distinct.
    function priorDraft(library, detail, item, current) {
        if (library?.schemaVersion !== 1 || library.assessmentId !== detail.assessmentId ||
            library.revisionSha256 !== detail.revisionSha256 || !Array.isArray(library.answers)) return null;
        const matches = library.answers.filter(row => row?.id === item.id);
        const row = matches[0];
        if (matches.length !== 1 || row.question !== item.question || row.sourceQuestionId !== item.sourceQuestionId ||
            !text(row.sourceAssessmentId, 180) || typeof row.sourceRevisionSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sourceRevisionSha256) ||
            !Number.isSafeInteger(row.version) || row.version < 1 || !text(row.answer, 1000) || row.answer.trim() !== row.answer ||
            !text(row.originalAnswer, 500) || !statuses.has(row.status) || !(row.followUp === null || text(row.followUp, 500)) ||
            !instant(row.submittedAt) || !instant(row.reviewedAt) || row.reviewedAt < row.submittedAt) return null;
        const same = row.sourceAssessmentId === detail.assessmentId;
        if (same && (row.sourceRevisionSha256 !== detail.revisionSha256 || row.submittedAt !== detail.submission.submittedAt ||
            row.originalAnswer !== item.answer || row.status !== item.status || row.followUp !== item.followUp)) return null;
        const history = ['Saved draft reviewed ' + day(row.reviewedAt)];
        if (!same) history.push('Earlier check · ' + day(row.submittedAt) + ' · ' + row.originalAnswer, row.followUp);
        if (row.wordingVersion !== null) {
            if (!Number.isSafeInteger(row.wordingVersion) || row.wordingVersion < 1 || row.wordingVersion >= row.version ||
                !instant(row.wordingSubmittedAt) || !instant(row.wordingReviewedAt) ||
                row.wordingSubmittedAt > row.wordingReviewedAt || row.wordingReviewedAt > row.reviewedAt) return null;
            history.push('Wording from ' + day(row.wordingSubmittedAt) + ' · reviewed ' + day(row.wordingReviewedAt));
        } else if (row.wordingReviewedAt !== null || row.wordingSubmittedAt !== null) return null;
        history.push('Current check · ' + item.answer);
        return { ...current, saved: true, answer: row.answer, history: history.filter(Boolean),
            revision: JSON.stringify([current.revision, row.version, row.sourceAssessmentId, row.sourceRevisionSha256,
                row.submittedAt, row.reviewedAt, row.status, row.wordingVersion, row.wordingSubmittedAt, row.wordingReviewedAt]) };
    }

    // Only the applicable plan reader supplies actions. A recorded reference
    // says where proof is kept. It never changes the submitted answer.
    function fromCheck(detail, metadata, organisationId, actions, now = new Date(), library = null) {
        if (!metadata || !check.resultModel(detail, metadata, organisationId)) throw new Error('unavailable');
        const pack = check.submittedAnswerPack(detail, metadata);
        if (!pack) return [];
        const review = evidence.reviewWindow(now);
        const when = day(detail.submission.submittedAt);
        return pack.items.filter(item => item.sourceQuestion).flatMap(item => {
            const records = actions.filter(action => action.itemId === item.sourceQuestionId &&
                action.status === 'completed' && action.evidence.completionVerification === 'not_verified' &&
                action.evidence.completionReference?.trim());
            const notes = records.map(({ completion }) => {
                const next = completion.nextReviewDate;
                return 'Unverified evidence reference recorded ' + day(completion.at) + '.' +
                    (completion.lastReviewedAt ? ' Last reviewed ' + day(completion.lastReviewedAt) + '.' : '') +
                    (next ? (review(next).overdue ? ' Review overdue since ' : ' Review due ') + day(next + 'T00:00:00Z') + '.' : ' No review scheduled.');
            });
            const label = 'NCSC self-assessment · ' + when;
            const source = label + ' · ' + detail.profileRef.profileVersion + ' · ' + item.sourceQuestionId;
            const current = {
                // For rechecking only. No free text from the plan or uploaded files.
                revision: JSON.stringify([detail.assessmentId, detail.revisionSha256, item.id,
                    records.map(action => [action.actionId, action.history.at(-1)?.revision])]),
                source, label, scope: detail.scopePopulation.description, prompt: item.sourceQuestion, question: item.question, answer: item.answer,
                followUp: item.followUp, notes, attribution: pack.attribution + ' ' + pack.licenceUrl
            };
            const saved = priorDraft(library, detail, item, current);
            return saved ? [current, saved] : [current];
        });
    }

    // Use an exact match first. Related wording can suggest a reference, never
    // a bare Yes or No. Don't strip negatives, numbers or deadlines for equality.
    const normal = text => text.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ');
    const topics = [
        [/\bmfa\b|multi[- ]?factor|extra (login|sign-in) step/, 'mfa'],
        [/\bback[- ]?ups?\b/, 'backups'], [/\brestor(e|es|ed|ing|ation)\b/, 'restores'],
        [/\bpatch(es|ing)?\b|security updates?/, 'patching'], [/\bphishing\b/, 'phishing'],
        [/\bincident(s)?\b/, 'incident'], [/\bpassword manager\b/, 'passwords']
    ];
    function terms(text) {
        const value = normal(text);
        const values = value.match(/\p{L}{4,}/gu) || [];
        const omitted = /^(what|when|where|your|does|that|with|this|have|from|which|about|they|there|their|than|only|also|them|each|every|most|other|important|often|people|organisation)$/;
        const words = new Set(values.filter(value => !omitted.test(value)));
        for (const [pattern, name] of topics) if (pattern.test(value)) words.add('#' + name);
        return words;
    }
    function suggest(question, candidates, saved = false) {
        if (saved) return candidates.filter(item => item.saved && item.question === question)
            .map(item => ({ ...item, draft: item.answer, exact: true }));
        candidates = candidates.filter(item => !item.saved);
        const same = candidates.find(item => normal(question) === normal(item.question));
        if (same) return [{ ...same, draft: [same.answer, ...same.notes].join('\n'), exact: true }];
        const words = terms(question);
        const related = [];
        for (const item of candidates) {
            const overlap = [...terms(item.question)].filter(term => words.has(term));
            const score = overlap.reduce((sum, term) => sum + (term.startsWith('#') ? 3 : 1), 0);
            if (score >= 3) related.push({ ...item, score, exact: false,
                draft: ['Our self-assessment asked “' + item.question + '” We recorded “' + item.answer + '”', ...item.notes].join('\n') });
        }
        return related.sort((a, b) => b.score - a.score).slice(0, 3);
    }
    function basis(item) {
        return [item.source, 'Check question · ' + item.prompt, (item.exact ? 'Matching question' : 'Related question only') + ' · ' + item.question,
            item.saved ? '' : 'Original draft · ' + item.answer,
            ...(item.history || []), item.followUp, ...item.notes, item.attribution].filter(Boolean).join('\n');
    }
    function stillCurrent(selected, question, candidates) {
        return suggest(question, candidates, selected.saved).some(item => item.revision === selected.revision && item.answer === selected.answer && item.scope === selected.scope && basis(item) === basis(selected));
    }
    return { fromCheck, suggest, basis, stillCurrent };
}));
