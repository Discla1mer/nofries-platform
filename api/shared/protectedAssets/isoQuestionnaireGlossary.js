// Appended to the shared questionnaire in the pinned ISO asset only.
(function (root) {
    'use strict';

    const terms = new Map([
        ['C4.1-Q1', [
            ['Information risk', 'Something that could go wrong with information you rely on. For example, losing access to your order records could stop you making deliveries.'],
            ['Climate change', 'Since the 2024 amendment, ISO 27001 asks you to decide whether climate change is a relevant issue for your organisation. For example, a flood could close the site your systems depend on. Record what you decided and why.']
        ]],
        ['C4.3-Q1', [
            ['Scope', 'The boundary you draw around the work you are assessing. Name the teams, sites and services inside it, and the outside services they rely on.'],
            ['ISMS', 'An information security management system is the way your organisation looks after information. It includes who makes decisions, how you handle risks and how you check that the work gets done.']
        ]],
        ['C5.3-Q1', [
            ['Risk owner', 'The person with authority to decide what to do about a risk. For example, a service owner might accept a short outage and fund changes to prevent a longer one.']
        ]],
        ['C6.1.2-Q1', [
            ['Likelihood', 'Your judgement of how likely something is to happen. Use the same scale across the business so two teams can compare their risks.']
        ]],
        ['C6.1.3-Q1', [
            ['Annex A', 'The part of ISO 27001 that lists possible controls to compare against. It is not a complete checklist. Compare the list with your own risks to see whether you have missed a useful safeguard.'],
            ['Risk treatment', 'What you decide to do about a risk. For example, you might practise restoring a backup to shorten an outage, then decide whether you can live with the remaining downtime.'],
            ['Statement of Applicability', 'Your record of all 93 Annex A controls. For each one, say whether it applies, why, and whether it is in place. Add any extra controls your own risks need.'],
            ['Risk treatment plan', 'The plan for putting your chosen safeguards in place. Give each action an owner and a due date. Risk owners approve the plan and accept the risk that remains.']
        ]],
        ['C9.2-Q1', [
            ['Internal audit', 'A planned programme of checks by someone who does not audit their own work. They compare what your organisation agreed to do with what actually happens, and report the results to management.']
        ]],
        ['C9.3-Q1', [
            ['Management review', 'When leaders look at results, changes and problems together and decide what needs attention. Record the decisions, who owns each action and when to follow up.']
        ]],
        ['C10.2-Q1', [
            ['Corrective action', 'A change that addresses why a problem happened. For example, after closing a former employee’s account, fix the leaving process and check it works for the next person.']
        ]],
        // The same specifics the free check asks about, as hints on the matching Annex A controls.
        ['A.8.2-Q1', [
            ['Admin account', 'A separate account used only for admin tasks. Keep it out of email and web browsing, so a phishing message or a bad website cannot reach admin access.']
        ]],
        ['A.8.5-Q1', [
            ['Phishing-resistant MFA', 'Use multi-factor authentication on every account. For admin and email accounts, use a phishing-resistant method such as a passkey or a security key, because a fake sign-in page cannot capture it.']
        ]],
        ['A.8.8-Q1', [
            ['Patching timeframes', 'Patch critical issues on internet-facing systems within 2 days. Patch other issues within 2 weeks. Keep a record of when each update went on.']
        ]],
        ['A.8.13-Q1', [
            ['Offline or immutable backup', 'Keep at least one backup copy offline or immutable, so nobody can change or delete it for a set time. Protect it with separate admin credentials, and test that you can restore from it.']
        ]],
        ['A.8.15-Q1', [
            ['Log retention', 'Keep security logs for at least 12 months. An attack is often found weeks after it started, and older logs show how it began.']
        ]],
        ['A.8.16-Q1', [
            ['Acting on alerts', 'Someone should review security alerts and act on them the same day. Logs and alerts help only when a named person looks at them and follows up.']
        ]]
    ]);

    function appendQuestionHelp(question, id) {
        for (const [term, definition] of terms.get(id) || []) {
            const doc = question.ownerDocument;
            const details = doc.createElement('details');
            details.className = 'ncsc-question-help';
            const summary = doc.createElement('summary');
            summary.textContent = term + ' explained';
            const meaning = doc.createElement('p');
            meaning.textContent = definition;
            details.append(summary, meaning);
            details.onkeydown = event => {
                if (event.key === 'Escape' && details.open) {
                    event.preventDefault();
                    event.stopPropagation();
                    details.open = false;
                    summary.focus();
                }
            };
            question.append(details);
        }
    }

    const shared = root.NoFriesPaidQuestionnaire;
    root.NoFriesPaidQuestionnaire = {
        mount(container, options) {
            const { framework, profile } = options.publication;
            const iso = framework.id === 'iso-iec-27001' && framework.version === '2022' &&
                profile.id === 'nf-iso-27001-2022-readiness' && profile.version === '2026-11-19.1';
            return shared.mount(container, options, iso ? appendQuestionHelp : undefined);
        }
    };
}(globalThis));
