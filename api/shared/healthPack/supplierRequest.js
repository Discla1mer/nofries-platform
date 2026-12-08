'use strict';

// This catalogue entry scopes an optional evidence review, not a legal or procurement decision.
const supplierRule = {
    id: 'nz.health.supplier-proof-review', version: '1', publication: 'published', sourceType: 'guidance',
    title: 'Review security evidence for a health supplier',
    citation: { label: 'Health NZ, HISO 10029.2:2023, HMS04',
        url: 'https://static.info.content.health.nz/docs/HISO/HISO-10029-2-2023-Health-Information-Security-Framework-Guidance-for-Micro-to-Small-Organisations.pdf' },
    effectiveOn: '2026-12-09', reviewOn: '2027-06-09',
    appliesWhen: [{ field: 'sector', value: 'health' }, { field: 'activities', value: 'supplier-management' }],
    exceptions: [],
    requiredProof: ['Review evidence for the supplier service in scope.']
};
const prompts = Object.freeze({
    mfa: 'Which service roles require multi-factor authentication? Summarise exceptions and the last coverage review.',
    access: 'When did you last review privileged and remote access? Describe how a change of role or departure is handled.',
    logging: 'Which access events are logged, who can review them and when was logging last checked? Provide a summary.',
    backups: 'What is backed up for this service, how frequently and how do you check for failed backups?',
    restore: 'When did you last test restoring this service? Summarise the result and any outstanding action.',
    offshore: 'From which countries can staff or subcontractors support this service? Describe the approval process.',
    breach: 'Which role receives breach escalations and what notification process is agreed in the contract?'
});
function makeDraft(decision, topics) {
    if (decision?.id !== supplierRule.id || decision.version !== supplierRule.version || decision.status !== 'applies') {
        throw new Error('health_supplier_scope_unconfirmed');
    }
    if (!Array.isArray(topics) || !topics.length || topics.length > Object.keys(prompts).length ||
        new Set(topics).size !== topics.length || Array.from(topics).some(key => typeof key !== 'string' || !Object.hasOwn(prompts, key))) {
        throw new Error('health_supplier_topics_invalid');
    }
    return {
        instructions: 'Respond for the agreed service only. Use role names and brief summaries. Omit names, patient information, credentials, account lists, raw logs and screenshots.',
        questions: topics.map(key => prompts[key])
    };
}
module.exports = { supplierRule, prompts, makeDraft };
