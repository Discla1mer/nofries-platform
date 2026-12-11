(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesAiUseCheckContent = factory();
}(globalThis, function () {
    'use strict';

    function question(id, weight, prompt, title, nextStep) {
        return Object.freeze({ id, weight, prompt, title, nextStep });
    }
    const questions = Object.freeze([
        question('inventory', 2, 'Do you know which AI tools your team uses and who approved each one?',
            'Check which tools are in use', 'Ask each team what it uses. Put each tool and its approval decision in the register.'),
        question('policy', 2, 'Do staff have written rules for when they can use AI at work?',
            'Write down the rules', 'Give staff an example of an allowed use, a use to avoid and someone to ask when in doubt.'),
        question('information', 3, 'Do staff know which client, personal or financial details they can put into each tool?',
            'Set limits on what goes in', 'List the information each tool may see. Show staff how to practise with made-up details. Putting personal information into a tool that is not approved for it can be a privacy breach, which you must assess under the Privacy Act 2020.'),
        question('human_review', 3, 'Does someone check AI work for mistakes before it goes to a client?',
            'Check work before sharing it', 'Choose someone to check names, figures and sources against the original material.'),
        question('supplier', 3, 'Have you checked where suppliers keep your data and whether they use it to train their AI?',
            'Check the supplier’s terms', 'Read the terms for your account type. Record the storage location and training settings, or ask the supplier.'),
        question('accounts', 2, 'Do staff use company accounts with a second sign-in step for AI tools?',
            'Review sign-in arrangements', 'Find any personal accounts used for work. Set up company accounts and turn on a second sign-in step where available.'),
        question('add_ons', 3, 'Has someone approved each AI connector, plug-in, browser extension and meeting note-taker, and limited it to the data it needs?',
            'Check AI add-ons', 'List AI connectors and plug-ins that reach company data, AI browser extensions, and meeting bots or note-takers that join calls. Name who approves each one and remove access it does not need.'),
        question('training', 2, 'Have staff practised using AI with examples from their work?',
            'Give staff a practice task', 'Use a made-up example to practise writing a request, spotting a mistake and asking for help.'),
        question('incidents', 2, 'Do staff know where to record an AI mistake or a case where information went to the wrong place?',
            'Give staff a way to report mistakes', 'Choose a reporting contact and show staff how to record what happened and who needs to know. Personal information put into the wrong AI tool can be a privacy breach, which you must assess under the Privacy Act 2020.'),
        question('privacy', 3, 'Do you check the privacy effects before using AI with information about people?',
            'Check how people’s information is handled', 'Do a privacy impact assessment before you use AI with personal information, as the Privacy Commissioner recommends. Trace what you collect, who can see it and when it is deleted. Discuss concerns with your privacy lead.'),
        question('owner', 2, 'Is one person responsible for decisions about AI use?',
            'Name the decision maker', 'Agree who can approve a tool or stop its use, then tell staff how to reach them.'),
        question('review', 1, 'Have you set a date to review your AI tools and rules?',
            'Set the next review date', 'Put a review in the calendar and name the person who will check for changes.'),
        question('purpose', 1, 'Have you chosen a task where AI should save time and a way to check whether it does?',
            'Try AI on one task', 'Measure how long the task takes now. Try the tool and include time spent checking its work.')
    ]);
    const guidance = 'Office of the Privacy Commissioner, Artificial Intelligence and the Information Privacy Principles (Privacy Act 2020). NIST, Artificial Intelligence Risk Management Framework.';
    const distance = Object.freeze({ yes: 0, partly: 0.5, no: 1, not_sure: 1 });

    function score(answers = {}) {
        let answered = 0, total = 0, missing = 0;
        const ranked = [];
        for (const { id, weight, title, nextStep } of questions) {
            const answer = answers?.[id];
            if (!Object.hasOwn(answers || {}, id) || typeof answer !== 'string' || !Object.hasOwn(distance, answer)) continue;
            answered++;
            total += weight;
            const shortfall = weight * distance[answer];
            missing += shortfall;
            if (shortfall) ranked.push({ shortfall, gap: { questionId: id, title, nextStep, weight } });
        }
        // Stable sort keeps the published question order for equal shortfalls.
        ranked.sort((a, b) => b.shortfall - a.shortfall);
        return { score: total ? Math.round(100 * (total - missing) / total) : null,
            answered, gaps: ranked.slice(0, 5).map(row => row.gap) };
    }
    return { questions, score, guidance };
}));
