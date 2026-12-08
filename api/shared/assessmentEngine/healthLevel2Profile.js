'use strict';

const { createHash } = require('node:crypto');
const { publishFrameworkProfile } = require('./frameworkProfileRegistry');
const title = 'Health Level 2 readiness';
const date = '2026-12-08';
const ncsc = 'https://www.ncsc.govt.nz/protect-your-organisation/';
const claim = 'At Level 2, teams plan, repeat and track these practices. Answers describe selected practices across ten NCSC standards. Other Level 2 criteria and the wider HISF require separate review.';
const basis = 'For NZ organisations that access, collect, manage or share personal health information. Include business-critical and internet-facing systems and third-party services. Describe teams and systems only. Keep patient information, account identifiers and raw logs out of this check.';
const alignment = 'The 2 March 2026 sector letter highlights MFA and access controls. Use these findings to review the policies and procedures that protect health information under HISO 10029:2022 Health Information Security Framework.';
const attribution = 'Adapted from NCSC Minimum Cyber Security Standards 2025, © Crown copyright, GCSB on behalf of the Crown, CC BY 4.0. No Fries wrote the questions and evidence prompts.';
// Topic mapping and practical evidence checks adapted from #1239. Keep this paid publication independent of Overview.
const topics = [
    ["MF", "Multi-factor authentication", "multi-factor-authentication"],
    ["LP", "Least privilege", "least-privilege"],
    ["RM", "Risk management", "risk-management"],
    ["SA", "Security awareness", "security-awareness"],
    ["AI", "Asset importance", "assets-and-their-importance"],
    ["SC", "Secure configuration of software", "secure-configuration-of-software"],
    ["PA", "Patching", "patching-minimum-standards"],
    ["DU", "Detect unusual behaviour", "detect-unusual-behaviour"],
    ["DR", "Data recovery", "data-recovery"],
    ["RP", "Response planning", "response-planning"],
];
const items = [
    ["MF", "MF1", "Sign-in to critical and external systems",
        "Do people use MFA to sign in to every business-critical and internet-facing system in scope?",
        "Compare sign-in settings against the list of accounts accessing health information. Record exceptions, who owns them and when they will be reviewed.",
        "A redacted system coverage list with the date checked."],
    ["MF", "MF2", "Third-party service sign-in",
        "Does the team verify MFA on third-party services, including their administrator accounts?",
        "Reconcile the list of third-party services and administrator accounts against MFA settings. Assign an owner to each exception.",
        "A dated coverage summary by service and account type, with identifiers removed."],
    ["MF", "MF3", "Privileged account MFA",
        "Does each privileged account require MFA?",
        "Check privileged roles against enforced MFA settings and follow up on exceptions.",
        "A dated count of covered and exceptional privileged accounts."],
    ["MF", "MF4", "Failed MFA log retention",
        "Are all unsuccessful MFA sign-ins retained for review?",
        "Check retention settings and confirm a failed test sign-in remains available over the agreed period.",
        "A retention setting and test date, without any log entries."],
    ["MF", "MF5", "Failed MFA log review",
        "Does someone regularly review unsuccessful MFA sign-ins?",
        "Assign a reviewer and schedule. Confirm when they last reviewed failures and followed up.",
        "A review date and follow-up status, without any raw logs."],
    ["LP", "LP1", "Access changes",
        "Do teams follow an agreed process to grant, review and remove access?",
        "Pick one person who changed roles. Can you show which access was removed, who checked it and when? Include privileged and external accounts.",
        "A redacted approval or offboarding checklist with a review date."],
    ["LP", "LP2", "Privileged activity reviews",
        "Does someone regularly review the recorded activity of privileged users?",
        "Set a review schedule and verify the most recent review covered administrator activity.",
        "A review date, role responsible and follow-up status, without log entries."],
    ["LP", "LP3", "Everyday and administrator accounts",
        "Do staff use separate accounts for everyday and privileged work where possible?",
        "Check account separation for privileged roles and document exceptions.",
        "A redacted count of roles using separate accounts."],
    ["LP", "LP4", "Workstation administrator rights",
        "Do you restrict local administrator rights on workstations where possible?",
        "Review workstation privileges and record the owner and expiry of each exception.",
        "A dated total of workstations with approved exceptions."],
    ["LP", "LP5", "Systems in scope for least privilege",
        "Have you identified systems and applications where you will limit access to what each role needs?",
        "List in-scope systems and confirm access owners for each one.",
        "A system and owner-role inventory with identifiers removed."],
    ["RM", "RM1", "Risk management",
        "Do teams track risks to health information and review agreed actions?",
        "Find a risk affecting health information. Check that it has an owner, an agreed action and a dated review.",
        "A redacted risk review date and action status."],
    ["SA", "SA1", "Security awareness",
        "Do starters and existing staff receive security guidance relevant to their work?",
        "Check one recent starter and one existing team member received guidance relevant to their role. Record when it will be refreshed.",
        "A training schedule and aggregate completion count."],
    ["AI", "AI1", "Asset importance",
        "Have you identified critical and internet-facing systems that handle health information?",
        "Trace where a health record is held or shared without recording patient details here. Check which systems are critical and who owns each one.",
        "A system inventory using role names and no patient identifiers."],
    ["SC", "SC1", "Secure configuration of software",
        "Do you check critical systems against agreed secure settings?",
        "Compare one critical system with your agreed secure settings and record any exceptions and follow-up.",
        "A dated configuration review summary."],
    ["PA", "PA1", "Patching",
        "Do you track security updates and follow up exceptions for critical and internet-facing systems?",
        "Compare a recent security update with your patching plan. Check dates and exceptions for critical and internet-facing systems.",
        "A patch coverage summary and review date."],
    ["DU", "DU1", "Detect unusual behaviour",
        "Can the team detect and follow up unusual activity on critical systems?",
        "Follow one test alert from a critical system to the person responsible. Record whether the alert reached them.",
        "A synthetic test alert date and follow-up status."],
    ["DR", "DR1", "Data recovery",
        "Does a recent exercise show that important services can be restored?",
        "Find the latest restore exercise. Check that someone opened the restored data and recorded the outcome without copying patient records.",
        "A restore exercise date and pass or fail outcome."],
    ["RP", "RP1", "Response planning",
        "Has the team exercised its incident response plan and tracked follow-up actions?",
        "Find a dated practice run of your incident plan. Check who owned the follow-up actions and whether they were completed.",
        "A tabletop exercise date and action list."],
];
const responseOptions = [
    ['yes', 'Reported in place', 1], ['partial', 'Partly in place', 0.5],
    ['no', 'Not in place', 0], ['unknown', 'Unverified', null]
].map(([id, label, implementationFactor]) => ({ id, label, implementationFactor, applicable: true }));

function createHealthLevel2Profile() {
    const sourceIds = ['ncsc'];
    const controls = [], questions = [];
    items.forEach(([domainId, id, title, prompt, action, example], index) => {
        const guidance = { summary: 'Review locally. Use a redacted summary or review date.', evidenceExamples: [example], startingActions: [action] };
        controls.push({ id, domainId, title, order: index + 1, guidance, sourceIds,
            sourceReferences: [{ sourceId: 'ncsc', referenceId: topics.find(topic => topic[0] === domainId)[2], order: 1 }] });
        questions.push({ id: id + '-Q1', controlId: id, order: 1, prompt, guidance, weight: 1,
            responseOptionIds: responseOptions.map(row => row.id), sourceIds });
    });
    const definition = {
        schemaVersion: 1, status: 'published', publishedAt: date,
        catalogueSha256: "6324393ec0a3e24758f5d390e485f7bafed775479a8a5c5f27b7d82a2c46cd17", sourceCatalogueSha256: createHash('sha256').update(JSON.stringify([topics, items])).digest('hex'),
        framework: { id: 'nz-health-readiness', version: '2026', title, authority: 'No Fries', description: alignment, sourceIds },
        profile: { id: 'nf-health-level-2-readiness', version: '2026-12-08.1', title, effectiveFrom: date, description: basis, sourceIds },
        statements: { claim, basis, attribution, limitations: [alignment, 'MFA and least privilege have separate checks. Each other standard has one sample question. For example, the risk question leaves risk tolerance and threat reviews unassessed.'] },
        sources: [{ id: 'ncsc', title: 'NCSC Cyber Security Capability Maturity Model', url: ncsc + 'capability-maturity-model/',
            authority: 'NCSC', version: '2025', lastVerifiedAt: date, rightsStatus: 'verified', licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/' }],
        domains: topics.map(([id, title], index) => ({ id, title, order: index + 1, sourceIds,
            guidance: { summary: title, startingActions: [], evidenceExamples: [] } })),
        controls, questions, responseOptions
    };
    return publishFrameworkProfile(definition);
}

module.exports = { createHealthLevel2Profile };
