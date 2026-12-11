'use strict';

// Setup and acceptance can take 10 to 20 seconds. Name the step that is
// running so a long wait reads as progress, not as a page that stopped.
const WORKING = 'Working on it. This can take up to 20 seconds. Please keep this page open.';
const SAVING_DETAILS = 'Saving your details. This can take up to 20 seconds. Please keep this page open.';
const SAVING_ACCEPTANCE = 'Keep this tab open while No Fries checks whether your acceptance was recorded.';

// Unmounted view. The client is supplied by the reviewed same-origin signup
// transport; this component neither stores credentials nor grants access.
function mountSignupJourney(root, client, { customerTransport, signInRecovery, supportReference, chooseAccount = false, entryIntent } = {}) {
    if (customerTransport !== undefined && customerTransport !== 'external') throw new TypeError('signup_view_transport_invalid');
    if (signInRecovery !== undefined && !['retry', 'expired', 'account', 'busy'].includes(signInRecovery)) throw new TypeError('signup_view_recovery_invalid');
    if (supportReference !== undefined && (signInRecovery === undefined || typeof supportReference !== 'string' ||
        !/^NF-[A-Z2-9]{6}$/.test(supportReference))) throw new TypeError('signup_view_reference_invalid');
    if (typeof chooseAccount !== 'boolean' || chooseAccount && !customerTransport) throw new TypeError('signup_view_account_choice_invalid');
    if (entryIntent !== undefined && !['login', 'create'].includes(entryIntent)) throw new TypeError('signup_view_entry_intent_invalid');
    if (!root || !root.ownerDocument || !client ||
        ['load', 'createAccount', 'acceptTerms'].some(k => typeof client[k] !== 'function')) {
        throw new TypeError('signup_view_dependencies_required');
    }
    const doc = root.ownerDocument;
    // True until the first state read succeeds. A failure while opening is a
    // sign-in/access check failure, not a statement that signup is unavailable.
    let disposed = false, busy = false, generation = 0, viewRevision = 0, opening = true;
    let cancelOperation = null, setupDraft = null;
    const element = (tag, text) => {
        const node = doc.createElement(tag);
        if (text !== undefined) node.textContent = text;
        return node;
    };
    // 10 Dec 2026: show the accepted text with its own structure (headings,
    // lists, paragraphs). Only presentation changes: every line is shown
    // verbatim as text, and texts without blank lines keep the old layout.
    const legalText = text => {
        if (!text.includes('\n\n')) { const body = element('p', text); body.className = 'signup-legal-text'; return body; }
        const box = element('div'); box.className = 'signup-legal-text signup-legal-structured';
        const lines = text.split('\n'); let list = null;
        lines.forEach((line, index) => {
            const value = line.trim();
            if (!value) { list = null; return; }
            if (value.startsWith('- ')) {
                if (!list) { list = element('ul'); box.append(list); }
                list.append(element('li', value.slice(2))); return;
            }
            list = null;
            const next = (lines[index + 1] || '').trim();
            const heading = /^\d{1,2}\. [^.]{1,60}$/.test(value) ||
                value.length <= 40 && !/[.:;,]$/.test(value) && (index === 0 || next.startsWith('- '));
            box.append(element(heading ? 'h3' : 'p', value));
        });
        return box;
    };
    // A plain summary quoting the schedule's own offer lines, so people can see
    // the price, period and limits before the full schedule and agreement.
    function scheduleSummary(text) {
        if (typeof text !== 'string') return null;
        const wanted = ['Price:', 'Access:', 'Users:', 'Access period:', 'Allowance:', 'Included:', 'AI, evidence uploads', 'Report downloads:', 'Excluded:'];
        const lines = text.split('\n').filter(line => wanted.some(prefix => line.startsWith(prefix)))
            .map(line => line.replace(/, as recorded in the canonical activation receipt\./, '.')
                .replace(/ at the same UTC time, clamped to the final day of the target month/, ''));
        if (!lines.length) return null;
        const section = element('section'); section.className = 'signup-glance';
        section.setAttribute('aria-label', 'Summary of your schedule');
        const list = element('ul');
        for (const line of lines) list.append(element('li', line));
        section.append(element('h2', 'At a glance'), list);
        if (lines.some(line => line.startsWith('Included:'))) {
            section.append(element('p', 'A module marked “Coming next” in your dashboard is not available yet. It becomes available when it is released.'));
        }
        return section;
    }
    // What testers met on the Microsoft-hosted pages, said before they get there.
    function handoffGuide() {
        const section = element('section'); section.className = 'signup-handoff';
        section.setAttribute('aria-labelledby', 'signup-handoff-title');
        const title = element('h2', 'What happens on the Microsoft pages'); title.setAttribute('id', 'signup-handoff-title');
        // Persona run (6 Dec 2026): the steps come first; problems and fixes wait in a closed list.
        const steps = element('ol');
        for (const line of [
            'Microsoft sends a code to your email first. It comes from “No Fries Customers (via Microsoft)” and can take a few minutes.',
            'Enter the code, then choose a password and add your details. Tap Next once and wait: it can take a few seconds. If a page asks you to type your email or password again, that is normal.',
            'Microsoft may ask “Stay signed in?”. Either answer works. It may also ask to share your name and email with No Fries, and can say the app is “not published by Microsoft”. That is expected: No Fries made the app, and Microsoft runs the sign-in. Accept to continue.'
        ]) steps.append(element('li', line));
        const trouble = element('details'); trouble.className = 'signup-handoff-help';
        const list = element('ul');
        for (const line of [
            'The Microsoft page address starts with nofriescustomers.ciamlogin.com.',
            'No code? Check your junk or spam folder. After 5 minutes, use the resend option on the Microsoft page. Still nothing? Email hello@nofries.nz.',
            'If Microsoft rejects the code and returns to email entry, use the same email. If you already finished creating your account, choose Sign in. If you did not finish and cannot get back to the code box, choose Create one with that same email.',
            'If a Microsoft page shows an error after you chose a password, your account is usually already made. Go to nofries.nz and choose Sign in with the same email and password.'
        ]) list.append(element('li', line));
        trouble.append(element('summary', 'If something goes wrong'), list);
        section.append(title, steps, trouble);
        return section;
    }
    // One tap opens an email that already quotes the reference shown on screen.
    // The reference is display-only and matches a fixed pattern before use.
    function helpLink(label) {
        const link = element('a', label);
        link.href = 'mailto:hello@nofries.nz' + (supportReference
            ? '?subject=' + encodeURIComponent('Sign-in help, reference ' + supportReference) : '');
        return link;
    }
    function button(label, action, timeoutMs = 30000, restoreDraft = false) {
        const node = element('button', label);
        const revision = viewRevision;
        node.type = 'button';
        node.className = 'button';
        node.addEventListener('click', () => {
            if (!node.disabled && revision === viewRevision) run(action, timeoutMs, restoreDraft);
        });
        return node;
    }
    function show(state, diagnosticSource = state, restoreDraft = false) {
        if (disposed) return;
        viewRevision++;
        root.replaceChildren();
        const heading = element('h1');
        heading.tabIndex = -1;
        root.append(heading);
        if (!state || !['create_account', 'setup_details', 'resume_setup', 'setup_read_only', 'signin_required', 'continue_authentication', 'terms', 'resume_acceptance', 'pending_preparation', 'pending_admission', 'continue_to_dashboard', 'unavailable'].includes(state.status) ||
            ['setup_details', 'resume_setup'].includes(state.status) && !validSetup(state) ||
            state.status === 'setup_read_only' && (typeof state !== 'object' || Array.isArray(state) ||
                Object.keys(state).length !== 1 || !Object.hasOwn(state, 'status'))) {
            setupDraft = null;
            state = { status: 'unavailable' };
        }
        if (setupDraft && (state.status === 'setup_details'
            ? !sameSetup(setupDraft.binding, state) : state.status !== 'unavailable')) setupDraft = null;
        if (state.status === 'create_account') {
            heading.textContent = chooseAccount ? 'Choose your account' : signInRecovery === 'account' ? 'Your account needs attention'
                : signInRecovery === 'busy' ? 'New accounts are full for today'
                : signInRecovery ? 'Restart secure sign-in'
                : entryIntent === 'create' ? 'Create your account' : entryIntent === 'login' ? 'Log in to No Fries' : 'Sign up / Sign in';
            if (chooseAccount) {
                root.append(element('p', 'Enter the email and password for the account you want to use. Your other account and saved setup are kept.'));
            } else if (signInRecovery === 'account') {
                // Display-only: the hint can be forged, so it grants nothing and
                // names no account. Server state still owns progress and admission.
                root.append(element('p', 'Your sign-in worked, but No Fries could not open an active account for it. Your account may be paused, or setup may not be finished.'),
                    element('p', 'Email hello@nofries.nz' + (supportReference ? ' and quote reference ' + supportReference : '') +
                        ' so we can restore your access. Your saved work is kept.'));
                const email = helpLink('Email hello@nofries.nz'); email.className = 'text-link signup-secondary-action';
                root.append(email);
            } else if (signInRecovery === 'busy') {
                // Display-only, like the other hints. The server decides admission.
                root.append(element('p', 'Your sign-in worked, but No Fries has reached its limit for new accounts today. Nothing is wrong with your email or password.'),
                    element('p', 'Come back tomorrow and sign in with the same email and password. You do not need to create another account.'),
                    element('p', 'Need it sooner? Email hello@nofries.nz' + (supportReference ? ' and quote reference ' + supportReference : '') + '.'));
                const sooner = helpLink('Email hello@nofries.nz'); sooner.className = 'text-link signup-secondary-action';
                root.append(sooner);
            } else if (signInRecovery) {
                root.append(element('p', signInRecovery === 'expired'
                    ? 'This sign-in attempt has expired or is no longer valid. Start a fresh sign-in to continue.'
                    : 'Sign-in did not finish. Start a fresh sign-in to continue.'),
                element('p', customerTransport
                    ? 'If you finished creating your account, sign in with the same email and password. You do not need to create another account.'
                    : 'Use the same email linked to your account or invitation. Your saved setup and work are kept.'));
                const reset = element('a', 'Reset your password'); reset.href = '/account-help.html#password-reset';
                const help = helpLink('Get sign-in help');
                root.append(reset, element('span', ' · '), help);
                if (supportReference) root.append(element('p', 'If this keeps happening, email hello@nofries.nz and quote reference ' + supportReference + '.'));
            } else {
                root.append(element('p', customerTransport ? entryIntent === 'create' ? 'Create an account with your email. Microsoft sends you a code, then asks you to choose a password.'
                    : entryIntent === 'login' ? 'Sign in with your existing email and password.'
                    : 'Create an account with your email, or sign in to your existing account.' : 'Continue secure sign-in with the email address you verified or that received your invitation.'));
            }
            // Browser cancellation backstop only. The server independently
            // enforces its own one-use authentication transaction deadline.
            const entry = button(chooseAccount ? 'Sign in with another account' : ['account', 'busy'].includes(signInRecovery) ? 'Try signing in again'
                : signInRecovery ? 'Restart secure sign-in'
                : entryIntent === 'create' ? 'Create account' : entryIntent === 'login' ? 'Log in' : 'Sign up or sign in',
                signal => client.createAccount({ signal }), 630000);
            entry.classList.add('signup-entry-action'); root.append(entry);
            const start = element('a', customerTransport ? signInRecovery || chooseAccount ? 'Return to No Fries' : 'Back to home' : 'Start with email verification');
            start.href = customerTransport ? '/' : '/login'; start.className = 'text-link signup-secondary-action'; root.append(start);
            if (customerTransport && signInRecovery && !chooseAccount) {
                const choose = element('a', 'Sign in with another account');
                choose.href = '/api/external-customer-auth/login?account=choose';
                choose.className = 'text-link signup-secondary-action'; root.append(choose);
            }
            // Explanations follow the action, so a small phone still shows the
            // button without scrolling.
            if (customerTransport) root.append(element('p', 'You will continue to Microsoft’s secure sign-in page. Have your inbox ready; you can return here and restart if sign-in does not finish.'));
            if (customerTransport && !chooseAccount && !signInRecovery && entryIntent !== 'login') root.append(handoffGuide());
            if (customerTransport && entryIntent === 'create') root.append(element('p',
                'After signing in, add your business name. You will review the applicable terms during setup.'));
        } else if (state.status === 'setup_details' && customerTransport && typeof client.completeSetup === 'function') {
            heading.textContent = 'Set up your organisation';
            root.append(element('p', 'Signed in as ' + state.email));
            const form = element('form');
            const controls = {}, validateText = [], counters = [];
            for (const [name, title, maximum, required, blankMessage, autocomplete] of [
                ['organisationName', 'Business name', 120, true, 'Enter your business name.', 'organization'],
                ['name', 'Your name', 160, true, 'Enter your name.', 'name'], ['role', 'Your role', 120, true, 'Enter your role.', 'organization-title'],
                ['address', 'Business address', 500, true, 'Enter your business address.', 'street-address'],
                ['registrationId', 'NZBN (optional)', 160, false, 'Enter your NZBN, or leave this field empty.']
            ]) {
                if (state.deferredDetails === true && name !== 'organisationName') continue;
                const label = element('label', title), input = element('input');
                input.name = name; input.type = 'text'; input.maxLength = maximum; input.required = required;
                if (autocomplete) input.setAttribute('autocomplete', autocomplete);
                const validate = () => {
                    if (input.disabled) return;
                    const normalized = input.value.trim().normalize('NFC');
                    input.setCustomValidity(input.value !== '' && !normalized ? blankMessage
                        : /[\u0000-\u001f\u007f-\u009f<>]/u.test(normalized)
                            ? title + ': remove <, > and hidden control characters.' : '');
                };
                input.addEventListener('input', validate); validateText.push(validate);
                label.append(input);
                // The browser cuts text at the limit without saying so. Show a
                // count as the limit gets close, and say plainly when it is hit.
                if (name !== 'registrationId') {
                    const count = element('span'); count.className = 'field-help signup-field-count';
                    count.setAttribute('id', 'signup-' + name + '-count'); count.setAttribute('aria-live', 'polite');
                    const update = () => {
                        const used = String(input.value || '').length;
                        count.hidden = used < maximum - 20;
                        count.textContent = used >= maximum
                            ? used + ' of ' + maximum + ' characters. This is the limit, so anything longer is cut off.'
                            : used + ' of ' + maximum + ' characters.';
                    };
                    input.setAttribute('aria-describedby', 'signup-' + name + '-count');
                    input.addEventListener('input', update); update(); counters.push(update);
                    label.append(count);
                }
                if (name === 'registrationId') {
                    const help = element('span', 'Your New Zealand Business Number, if you have one.');
                    help.className = 'field-help'; help.setAttribute('id', 'signup-nzbn-help');
                    input.setAttribute('aria-label', title); input.setAttribute('aria-describedby', 'signup-nzbn-help');
                    label.append(help);
                }
                form.append(label); controls[name] = input;
            }
            const reservation = state.reservation ? Object.freeze({ accountType: state.reservation.accountType,
                organisationName: state.reservation.organisationName }) : null;
            const binding = setupBinding(state);
            if (reservation) {
                if (reservation.accountType === 'consultant') form.append(element('p', 'Account type: Consultant'));
                controls.organisationName.value = reservation.organisationName; controls.organisationName.disabled = true;
                root.append(element('p', 'Your account type and organisation are already saved. Complete the remaining details for this organisation.'));
            }
            if (restoreDraft && setupDraft) {
                for (const name of Object.keys(controls)) {
                    if (name !== 'organisationName' || !reservation) controls[name].value = setupDraft.text[name];
                }
                setupDraft = null;
            }
            for (const update of counters) update();
            const label = element('label'), authority = element('input');
            label.className = 'organisation-authority-check';
            authority.type = 'checkbox'; authority.required = true; authority.name = 'authorityConfirmed';
            authority.checked = false;
            label.append(authority, element('span', ' I am authorised to set up this account for this organisation.')); form.append(label);
            const submit = element('button', 'Continue'); submit.type = 'submit'; submit.className = 'button'; form.append(submit);
            const revision = viewRevision;
            form.addEventListener('submit', event => {
                event.preventDefault();
                if (busy || revision !== viewRevision) return;
                for (const validate of validateText) validate();
                if (!form.reportValidity()) return;
                // Text is private to this mount; approval and request material
                // are never retained. Only a later deliberate state read may
                // restore it to the same still-editable setup.
                setupDraft = { binding,
                    text: Object.fromEntries(Object.entries(controls).map(([name, control]) => [name, control.value])) };
                const input = { accountType: reservation?.accountType || 'company',
                    organisationName: reservation ? reservation.organisationName : controls.organisationName.value.trim().normalize('NFC'),
                    details: state.deferredDetails === true ? { authorityConfirmed: authority.checked } : { name: controls.name.value, role: controls.role.value, address: controls.address.value,
                        registrationId: controls.registrationId.value, authorityConfirmed: authority.checked } };
                run(signal => client.completeSetup(input, { signal }), undefined, false, SAVING_DETAILS);
            });
            root.append(form);
            setupSignOut();
        } else if (state.status === 'resume_setup' && customerTransport && typeof client.completeSetup === 'function') {
            heading.textContent = 'Resume your organisation setup';
            root.append(element('p', 'Signed in as ' + state.email), element('p', state.organisationName),
                element('p', 'Account type: ' + (state.accountType === 'consultant' ? 'Consultant' : 'Company')),
                element('p', 'Your details are saved, but organisation setup did not finish. Resume using those saved details without entering them again.'),
                button('Resume organisation setup', signal => client.completeSetup({ resume: true }, { signal })));
            // A fresh callback can already have non-provisional assurance
            // after a partial claim published authority. Keep the escape valid
            // for both parents without promising provisional-only logout.
            signInLinks();
        } else if (state.status === 'setup_read_only') {
            heading.textContent = 'Organisation setup saved';
            root.append(element('p', 'Your organisation setup is saved. Further setup steps are unavailable right now.'),
                element('p', 'Check setup status to read any recorded progress. This does not submit details, accept terms or complete setup.'),
                button('Check setup status', signal => client.load({ signal })));
            const home = element('a', 'Back to home'); home.href = '/'; home.className = 'text-link signup-secondary-action'; root.append(home);
        } else if (state.status === 'signin_required' && customerTransport) {
            heading.textContent = 'Sign in again';
            root.append(element('p', 'Continue secure sign-in with the email linked to your account. Your saved setup and work are kept.'));
            signInLinks();
        } else if (state.status === 'continue_authentication' && customerTransport) {
            // Saving setup never upgrades this session; only a fresh callback can.
            // The page normally goes to Microsoft by itself, so say what is
            // happening and offer the link as a fallback, not a second step.
            heading.textContent = 'Finishing your sign-in';
            root.append(element('p', 'Your details are saved. Microsoft now checks your sign-in once more so your new account can open. Usually you will not need to enter anything. If Microsoft asks, sign in with the same email.'));
            const automatic = !signInRecovery && !chooseAccount;
            if (automatic) {
                const progress = element('p', 'Taking you to Microsoft now. This can take up to 30 seconds. Please keep this page open.');
                progress.className = 'signup-progress'; progress.setAttribute('role', 'status');
                root.append(progress, element('p', 'If nothing happens after 30 seconds, choose Continue to Microsoft.'));
            }
            const link = element('a', 'Continue to Microsoft'); link.href = '/api/external-customer-auth/login'; link.className = 'button';
            root.append(link);
            setupSignOut();
        } else if (state.status === 'terms' && validTerms(state)) {
            heading.textContent = 'Review your terms';
            root.append(element('p', 'Your email is verified. Check your schedule and agreement, then tick the box below to accept.'));
            const scheduled = Object.hasOwn(state, 'scheduleId');
            // #735: the summary and the full texts come first, then the accept
            // control. The legal wording in the expanders is unchanged and hashed.
            const glance = scheduled && !state.scheduleText.startsWith('Your No Fries schedule\n') ? scheduleSummary(state.scheduleText) : null;
            if (glance) root.append(glance);
            const label = element('label'), consent = element('input');
            label.className = 'organisation-authority-check signup-consent';
            consent.type = 'checkbox';
            consent.checked = false;
            label.append(consent, element('span', scheduled
                ? ' I have authority to accept this organisation schedule and agreement for this organisation, and I accept them.'
                : ' I have authority to accept these terms for this organisation, and I accept them.'));
            const hint = element('p'); hint.className = 'signup-field-error signup-consent-hint'; hint.hidden = true;
            hint.setAttribute('role', 'alert');
            // Keep the button reachable by keyboard. Without the tick it explains
            // what to do instead of doing nothing.
            const submit = element('button', 'Accept and continue'), revision = viewRevision;
            submit.type = 'button'; submit.className = 'button';
            submit.addEventListener('click', () => {
                if (submit.disabled || busy || revision !== viewRevision) return;
                if (!consent.checked) {
                    hint.textContent = 'Tick the box above first.'; hint.hidden = false;
                    if (typeof consent.focus === 'function') consent.focus();
                    return;
                }
                run(signal => client.acceptTerms({ termsVersion: state.termsVersion, termsDigest: state.termsDigest,
                    ...(scheduled ? { scheduleId: state.scheduleId, scheduleDigest: state.scheduleDigest } : {}),
                    accepted: true }, { signal }), undefined, false, SAVING_ACCEPTANCE);
            });
            consent.addEventListener('change', () => { if (consent.checked) hint.hidden = true; });
            const expander = (title, text, className, ariaLabel) => {
                const details = element('details'), summary = element('summary', title), body = legalText(text);
                details.className = 'signup-legal ' + className; details.setAttribute('aria-label', ariaLabel);
                details.append(summary, body);
                return details;
            };
            if (scheduled) {
                const schedule = expander('Organisation schedule: read the full text', state.scheduleText, 'signup-schedule', 'Organisation schedule');
                // The plain schedule is short: show it open.
                if (state.scheduleText.startsWith('Your No Fries schedule\n')) schedule.open = true;
                root.append(schedule);
            }
            root.append(expander('Dashboard agreement: read the full text', state.termsText, 'signup-agreement', 'Terms'));
            const view = doc.defaultView;
            // Let the representative keep a copy of exactly what they are asked to accept.
            const saveCopy = element('button', 'Save a copy of these terms');
            saveCopy.type = 'button'; saveCopy.className = 'text-link signup-secondary-action';
            saveCopy.addEventListener('click', () => {
                const parts = [scheduled ? 'Organisation schedule\n\n' + state.scheduleText + '\n\n' : '',
                    'Dashboard agreement (' + state.termsVersion + ')\n\n' + state.termsText + '\n'];
                if (!view || typeof view.Blob !== 'function' || !view.URL || typeof view.URL.createObjectURL !== 'function') return;
                const url = view.URL.createObjectURL(new view.Blob(parts, { type: 'text/plain;charset=utf-8' }));
                const link = element('a'); link.href = url; link.download = 'no-fries-terms-' + state.termsVersion + '.txt';
                root.append(link); link.click(); link.remove();
                view.setTimeout(() => view.URL.revokeObjectURL(url), 1000);
            });
            root.append(label, submit, hint, saveCopy);
        } else if (state.status === 'resume_acceptance') {
            heading.textContent = 'Complete account setup';
            root.append(element('p', 'Your acceptance was recorded, but account setup did not finish. Resume the protected setup without accepting again.'),
                button('Resume account setup', signal => client.resumeAcceptance({ signal })));
        } else if (state.status === 'continue_to_dashboard' &&
            (state.accountType === undefined || ['company', 'consultant'].includes(state.accountType))) {
            heading.textContent = 'Account setup complete';
            const consultant = state.accountType === 'consultant';
            const link = element('a', consultant ? 'Open your consultant dashboard' : 'Continue to your dashboard');
            link.className = 'button';
            link.href = consultant ? '/dashboard#organisations' : '/dashboard';
            // The page normally opens the dashboard by itself; say so while it loads.
            const opening = element('p', 'Preparing your dashboard. Please keep this page open.');
            opening.className = 'signup-progress'; opening.setAttribute('role', 'status');
            root.append(opening, link);
        } else if (state.status === 'pending_preparation') {
            heading.textContent = 'Your organisation is being prepared';
            root.append(element('p', 'Your identity is verified. No Fries is preparing your approved organisation before you review its terms. Your terms have not been accepted yet.'),
                button('Check setup status', signal => client.load({ signal })));
        } else if (state.status === 'pending_admission') {
            heading.textContent = 'Account setup received';
            root.append(element('p', 'Your terms have been accepted. Dashboard access for your organisation is pending approval. You do not have dashboard access yet.'),
                button('Check access status', signal => client.load({ signal })));
        } else {
            heading.textContent = 'Signup is unavailable';
            root.append(element('p', customerTransport
                ? 'We could not confirm your account setup. Do not create another account or submit your details again.'
                : 'We could not complete account setup. Your invitation may no longer be available, or setup may need attention. We could not confirm your current access.'));
            if (customerTransport) {
                root.append(element('p', 'Error code: NF-SIGNUP-UNCONFIRMED'));
                showDiagnostic(diagnosticSource);
            }
            else root.append(button('Try again', signal => client.load({ signal }), 30000, true));
            const help = element('p', customerTransport
                ? 'Contact No Fries for help and include this error code.'
                : 'If this continues, contact No Fries for help with your existing signup.');
            const report = element('a', 'Report this problem');
            report.href = reportLink(diagnosticSource);
            report.target = '_blank'; report.rel = 'noopener noreferrer';
            report.setAttribute('aria-label', 'Report this problem (opens in a new tab)');
            help.className = 'field-help signup-status-help'; help.append(element('span', ' '), report); root.append(help);
            if (customerTransport) signInLinks();
        }
        heading.focus();
    }
    function showAccessUnconfirmed(diagnosticSource, retried) {
        if (disposed) return;
        viewRevision++;
        setupDraft = null;
        root.replaceChildren();
        const heading = element('h1', 'We could not open your account');
        heading.tabIndex = -1;
        root.append(heading,
            element('p', 'Your sign-in may have worked, but No Fries could not check your account and organisation access just now. If you already have an account, it and your saved work are kept. You do not need to sign up again.'),
            element('p', retried ? 'We still could not check your access. Choose Sign in again and use the same email and password to reopen your existing setup.' : 'Try again now. If your account still does not open, sign in again with the same email and password.'),
            element('p', 'Error code: NF-SIGNIN-UNCONFIRMED'));
        showDiagnostic(diagnosticSource);
        const retry = button('Try again', signal => client.load({ signal }));
        retry.classList.add('signup-entry-action');
        if (retried) signInLinks();
        root.append(retry);
        if (!retried) signInLinks();
        const help = element('p', 'If this keeps happening, contact No Fries for help and include this error code.');
        const report = element('a', 'Report this problem');
        report.href = reportLink(diagnosticSource);
        report.target = '_blank'; report.rel = 'noopener noreferrer';
        report.setAttribute('aria-label', 'Report this problem (opens in a new tab)');
        help.className = 'field-help signup-status-help'; help.append(element('span', ' '), report); root.append(help);
        heading.focus();
    }
    // #796: a brand-new visitor's first create-account read can fail while No
    // Fries is updating. They have no sign-in to confirm, so don't show the
    // sign-in error; offer a plain retry.
    function showSetupNotReady(diagnosticSource) {
        if (disposed) return;
        viewRevision++;
        setupDraft = null;
        root.replaceChildren();
        const heading = element('h1', 'Account setup is not ready yet');
        heading.tabIndex = -1;
        root.append(heading,
            element('p', 'We could not open account setup just now. This usually clears within a minute or two, for example while No Fries is updating. If you already have an account, it and your saved work are kept.'));
        showDiagnostic(diagnosticSource);
        const retry = button('Try again', signal => client.load({ signal }));
        retry.classList.add('signup-entry-action');
        root.append(retry);
        signInLinks();
        heading.focus();
    }
    // #707: an unmatched setup state alone does not prove an existing account;
    // it is also returned for real setup failures. Show the signed-in choice
    // only when the dashboard session read confirms a signed-in customer.
    async function dashboardSignedIn() {
        if (typeof client.readDashboardSession !== 'function') return false;
        try { return await client.readDashboardSession() === true; } catch (_) { return false; }
    }
    // #707: Create account opened in a browser that already holds a signed-in
    // No Fries dashboard session. No error code.
    function showAlreadySignedIn(confirmed = false) {
        if (disposed) return;
        viewRevision++;
        setupDraft = null;
        root.replaceChildren();
        const heading = element('h1', 'This browser is already signed in');
        heading.tabIndex = -1;
        const dashboard = element('a', 'Continue to your dashboard');
        dashboard.href = '/dashboard'; dashboard.className = 'button signup-entry-action';
        const other = element('a', 'Sign in with another account');
        other.href = '/api/external-customer-auth/login?account=choose'; other.className = 'text-link signup-secondary-action';
        root.append(heading,
            element('p', 'This browser is already signed in to No Fries. A new account was not started. Any account and saved work are kept.'),
            element('p', 'To use the signed-in account, continue to your dashboard. To create a separate account, choose Sign in with another account, then choose “No account? Create one” on the Microsoft page.'),
            dashboard, other);
        if (confirmed) { heading.focus(); return; }
        // Kept small for support, in case this was a setup problem after all.
        const reference = element('p', 'If this is not what you expected, email hello@nofries.nz and quote NF-SIGNUP-UNCONFIRMED.');
        reference.className = 'field-help signup-status-help';
        root.append(reference);
        heading.focus();
    }
    function showDiagnostic(value) {
        let reference, stage, reason;
        try {
            const metadata = typeof client.diagnostic === 'function' ? client.diagnostic(value) : null;
            reference = metadata?.supportReference; stage = metadata?.signupStage; reason = metadata?.signupReason;
        }
        catch (_) { /* Optional diagnostics never change the signup outcome. */ }
        const validReference = typeof reference === 'string' && reference.length === 19 && /^NF-[A-F0-9]{16}$/.test(reference);
        const stages = { workspace_preparation: 'Preparing your organisation.', workspace_details: 'Saving or reading your organisation details.',
            signup_status: 'Checking signup status.', terms_review: 'Preparing your terms.' };
        const reasons = { step_unconfirmed: 'No Fries could not confirm completion of this step.',
            setup_information_unavailable: 'Setup information was unavailable for this step.',
            terms_unavailable: 'The terms could not be prepared for review.' };
        if (validReference && typeof stage === 'string' && Object.hasOwn(stages, stage) &&
            typeof reason === 'string' && Object.hasOwn(reasons, reason) &&
            (stage === 'terms_review' ? ['step_unconfirmed', 'terms_unavailable'].includes(reason)
                : ['step_unconfirmed', 'setup_information_unavailable'].includes(reason))) {
            root.append(element('p', 'Recorded step: ' + stages[stage]), element('p', 'Reason: ' + reasons[reason]));
        } else {
            root.append(element('p', validReference ? 'No further server diagnostic is available for this attempt.'
                : 'No server diagnostic was received for this attempt.'));
        }
        if (validReference) root.append(element('p', 'Support reference: ' + reference));
    }
    function reportLink(value) {
        const params = new URLSearchParams({ kind: 'error', screen: 'signup', code: 'signup_unavailable' });
        try {
            const metadata = typeof client.diagnostic === 'function' ? client.diagnostic(value) : null;
            const reference = metadata?.supportReference;
            if (typeof reference === 'string' && reference.length === 19 && /^NF-[A-F0-9]{16}$/.test(reference)) {
                params.set('reference', reference);
            }
            const sha = metadata?.apiReleaseSha, runId = metadata?.apiReleaseRunId;
            if (typeof sha === 'string' && sha.length === 40 && /^[a-f0-9]{40}$/.test(sha) &&
                typeof runId === 'string' && runId.length <= 20 && /^[1-9][0-9]{0,19}$/.test(runId)) {
                params.set('apiReleaseSha', sha); params.set('apiReleaseRunId', runId);
            }
        } catch (_) { /* Missing diagnostic context never blocks recovery or reporting. */ }
        return '/report.html#' + params.toString();
    }
    function signInLinks() {
        const restart = element('a', 'Sign in again'); restart.href = '/api/external-customer-auth/login'; restart.className = 'button';
        const choose = element('a', 'Sign in with another account'); choose.href = '/api/external-customer-auth/login?account=choose';
        choose.className = 'text-link signup-secondary-action';
        root.append(restart, choose);
    }
    function validSetup(s) {
        const reserved = s.status === 'setup_details' && Object.hasOwn(s, 'reservation');
        const deferred = s.status === 'setup_details' && Object.hasOwn(s, 'deferredDetails');
        if (deferred && s.deferredDetails !== true) return false;
        const keys = ['status', 'email', ...(deferred ? ['deferredDetails'] : []), ...(reserved ? ['reservation'] : []), ...(s.status === 'resume_setup' ? ['accountType', 'organisationName'] : [])];
        if (!customerTransport || Object.keys(s).length !== keys.length || Object.keys(s).some(key => !keys.includes(key)) ||
            typeof s.email !== 'string' || s.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+(?![\s\S])/.test(s.email)) return false;
        const account = s.status === 'resume_setup' ? s : reserved ? s.reservation : null;
        if (!account) return !reserved && s.status !== 'resume_setup';
        if (typeof account !== 'object' || Array.isArray(account) || reserved &&
            Object.keys(account).sort().join(',') !== 'accountType,organisationName') return false;
        return ['company', 'consultant'].includes(account.accountType) && typeof account.organisationName === 'string' &&
            account.organisationName.length > 0 && account.organisationName.length <= 120 &&
            account.organisationName === account.organisationName.trim().normalize('NFC') && !/[\u0000-\u001f\u007f-\u009f<>]/u.test(account.organisationName);
    }
    function setupBinding(state) {
        return { email: state.email, deferredDetails: state.deferredDetails === true, reservation: Object.hasOwn(state, 'reservation')
            ? { accountType: state.reservation.accountType, organisationName: state.reservation.organisationName } : null };
    }
    function sameSetup(binding, state) {
        const next = setupBinding(state);
        return binding.email === next.email && binding.deferredDetails === next.deferredDetails && (binding.reservation === null ? next.reservation === null
            : next.reservation !== null && binding.reservation.accountType === next.reservation.accountType &&
                binding.reservation.organisationName === next.reservation.organisationName);
    }
    function setupSignOut() {
        // Native same-origin POST remains usable before dashboard admission.
        // It ends only the current provisional No Fries session, not the
        // Microsoft, mailbox, staff or other browser sessions.
        const form = element('form');
        form.method = 'post'; form.action = '/api/external-customer-auth/logout';
        const submit = element('button', 'Sign out and change account');
        submit.type = 'submit'; submit.className = 'button secondary';
        // The setup form keeps typed text only in this page; say so before it goes.
        form.append(submit, element('p', root.querySelector('form') ? 'Signing out clears anything you have typed on this page. Your account, saved setup and work are kept.'
            : 'Your account, saved setup and work are kept.'));
        root.append(form);
    }
    function validTerms(s) {
        const scheduled = Object.hasOwn(s, 'scheduleId');
        return typeof s.termsText === 'string' && s.termsText.length > 0 && s.termsText.length <= 32768 &&
            typeof s.termsVersion === 'string' && s.termsVersion.length > 0 && s.termsVersion.length <= 180 &&
            typeof s.termsDigest === 'string' && /^[a-f0-9]{64}$/.test(s.termsDigest) && (!scheduled ||
                (typeof s.scheduleId === 'string' && s.scheduleId.length > 0 && s.scheduleId.length <= 180 &&
                    typeof s.scheduleText === 'string' && s.scheduleText.length > 0 && s.scheduleText.length <= 32768 &&
                    typeof s.scheduleDigest === 'string' && /^[a-f0-9]{64}$/.test(s.scheduleDigest)));
    }
    async function run(action, timeoutMs = 30000, restoreDraft = false, label = WORKING) {
        if (disposed || busy) return;
        busy = true;
        const current = ++generation;
        const controller = new AbortController();
        let timer;
        const cancelled = new Promise((_, reject) => {
            cancelOperation = () => { controller.abort(); reject(new Error('signup_cancelled')); };
            timer = setTimeout(cancelOperation, timeoutMs);
        });
        root.setAttribute('aria-busy', 'true');
        for (const node of [...root.querySelectorAll('button'), ...root.querySelectorAll('input'), ...root.querySelectorAll('select')]) node.disabled = true;
        // Setup and acceptance can take 10 to 20 seconds. Say so straight away,
        // so a disabled button is not mistaken for a page that has stopped.
        const progress = element('p', label);
        progress.className = 'signup-progress'; progress.setAttribute('role', 'status');
        if (label === SAVING_ACCEPTANCE) {
            const heading = element('h1', 'Waiting for confirmation');
            heading.tabIndex = -1;
            const indicator = element('progress');
            indicator.setAttribute('aria-label', 'Waiting for acceptance confirmation');
            const help = element('a', 'Setup help (opens in a new tab)');
            help.href = '/account-help.html#setup-wait'; help.target = '_blank'; help.rel = 'noopener noreferrer';
            help.className = 'text-link';
            const links = element('p'); links.append(help);
            root.replaceChildren(heading, progress, indicator, links);
            heading.focus();
        } else {
            root.append(progress);
        }
        controller.signal.addEventListener('releasewait', () => {
            clearTimeout(timer);
            timer = setTimeout(cancelOperation, 180000);
            progress.textContent = 'We’re updating No Fries, this will take a minute or two';
            progress.classList.add('signup-release-wait');
        }, { once: true });
        try {
            const state = await Promise.race([action(controller.signal), cancelled]);
            if (!disposed && current === generation) {
                if (opening && customerTransport && entryIntent === 'login' && state.status === 'unavailable') {
                    showAccessUnconfirmed(state, current > 1);
                } else if (opening && customerTransport && entryIntent === 'create' && current === 1 && state.status === 'continue_to_dashboard' &&
                    state.accountType !== 'consultant') {
                    // #1566: this browser already holds a finished account.
                    showAlreadySignedIn(true);
                } else if (opening && customerTransport && entryIntent === 'create' && current === 1 && state.status === 'unavailable' &&
                    await dashboardSignedIn()) {
                    if (!disposed && current === generation) showAlreadySignedIn();
                } else {
                    opening = false;
                    show(state, state, restoreDraft);
                }
            }
        } catch (error) {
            // Failure or timeout always ends in a visible state with a way on.
            if (!disposed && current === generation) {
                if (customerTransport && opening && entryIntent === 'create' && current === 1) showSetupNotReady(error);
                else if (customerTransport && opening) showAccessUnconfirmed(error, current > 1);
                else show({ status: 'unavailable' }, error);
            }
        } finally {
            clearTimeout(timer);
            if (!disposed && current === generation) {
                cancelOperation = null;
                busy = false;
                progress.remove();
                root.setAttribute('aria-busy', 'false');
            }
        }
    }
    // Printing shows the full terms even when an expander is closed.
    const printView = doc.defaultView, openForPrint = () => { for (const details of root.querySelectorAll('details')) details.open = true; };
    if (printView && typeof printView.addEventListener === 'function') printView.addEventListener('beforeprint', openForPrint);
    const ready = run(signal => client.load({ signal }), 30000, false,
        customerTransport ? 'Checking your sign-in and organisation access…' : WORKING);
    return Object.freeze({ ready, dispose() {
        disposed = true; generation++;
        setupDraft = null;
        if (printView && typeof printView.removeEventListener === 'function') printView.removeEventListener('beforeprint', openForPrint);
        if (cancelOperation) cancelOperation();
        cancelOperation = null;
        root.replaceChildren();
        root.removeAttribute('aria-busy');
    } });
}

module.exports = { mountSignupJourney };
