'use strict';

// Plain-text, versioned lifecycle email templates (#151). They greet nobody by
// name and carry a sign-in link only: never gap titles, answers or scores. The
// only placeholders are the sign-in and unsubscribe links the sender supplies.
const { TEMPLATE_VERSIONS: V } = require('./templateVersions');

const PLACEHOLDERS = Object.freeze(['signInUrl', 'unsubscribeUrl']);
const FOOTER = ['', '--', 'No Fries, nofries.nz',
    'You are getting this because you have a No Fries account. To stop this kind of email, unsubscribe: {{unsubscribeUrl}}'];
const template = (subject, ...body) => Object.freeze({ subject, lines: Object.freeze(['Kia ora,', '', ...body]) });
const TEMPLATES = Object.freeze({
    welcome: Object.freeze({ [V.welcome]: template('Welcome to No Fries',
        'Your No Fries account is ready. Sign in to start your cyber security self-assessment:', '{{signInUrl}}') }),
    result_summary: Object.freeze({ 'result-summary-v1': template('Your No Fries results are ready',
        'Your assessment results are ready. Sign in to see them and your improvement plan:', '{{signInUrl}}', '',
        'For your security, we do not include any results in this email.'),
        [V.result_summary]: template('Your No Fries results are ready',
            'Sign in to view your assessment results and improvement plan:', '{{signInUrl}}', '',
            'In your results, open “Copy or print a summary” to get the summary for your board or insurer.', '',
            'For your security, we do not include any results in this email.') }),
    // v2: activation queues the nudge for every new account, so the wording
    // must hold whether or not an assessment was started. Only activation (#151
    // E3) queues this type, so no v1 row was ever written.
    nudge_unfinished: Object.freeze({ [V.nudge_unfinished]: template('Your No Fries assessment is waiting',
        'Your cyber security self-assessment is ready when you are. Sign in to start it, or to carry on where you left off:', '{{signInUrl}}') }),
    // v2 (#948): answers stay editable, so the reminder asks whether anything
    // has changed rather than asking for a new assessment. v1 stays for rows
    // already queued.
    reassess_reminder: Object.freeze({ 'reassess-reminder-v1': template('Time to check your cyber security again',
        'It has been a while since your last assessment, and things change. Sign in to start a new one:', '{{signInUrl}}'),
        [V.reassess_reminder]: template('Anything changed in your cyber security?',
            'It has been three months since your answers last changed. Sign in to check they still hold, and update anything you have fixed or changed:',
            '{{signInUrl}}') }),
    // v1 (#151 reminders): moved from the reminderContent preview. Carries no
    // status at all, so it holds for every activated account in any month.
    monthly_status: Object.freeze({ [V.monthly_status]: template('Your monthly No Fries check-in',
        'Sign in to review your cyber security and decide what to work on next:', '{{signInUrl}}', '',
        'Your assessment details stay in the dashboard.') })
});

class TemplateError extends Error { constructor(code) { super(code); this.code = code; } }

function link(value) {
    const url = new URL(String(value));
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1') throw new TemplateError('template_link_invalid');
    return url.toString();
}

function renderTemplate(type, version, links) {
    const template = Object.hasOwn(TEMPLATES, type) && Object.hasOwn(TEMPLATES[type], version) ? TEMPLATES[type][version] : null;
    if (!template) throw new TemplateError('template_unknown');
    const values = { signInUrl: link(links.signInUrl), unsubscribeUrl: link(links.unsubscribeUrl) };
    const text = [...template.lines, ...FOOTER].join('\n').replace(/\{\{([A-Za-z]+)\}\}/g, (_, name) => {
        if (!PLACEHOLDERS.includes(name)) throw new TemplateError('template_placeholder_invalid');
        return values[name];
    });
    return Object.freeze({ subject: template.subject, text });
}

module.exports = { TEMPLATES, PLACEHOLDERS, FOOTER, renderTemplate, TemplateError };
