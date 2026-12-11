'use strict';
const { createDom } = require('./fixtures/dashboardDom');
const { mountSignupJourney } = require('../api/shared/customerSignup/signupJourney');
const { createSignupClient } = require('../api/shared/customerSignup/signupClient');
const reportComposer = require('../js/customer-report');
const TERMS = { status: 'terms', termsText: 'Synthetic terms only. No live pilot agreement.',
    termsVersion: 'pilot-1', termsDigest: 'a'.repeat(64) };
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
function setup(state = { status: 'create_account' }, options, suppliedClient) {
    const dom = createDom(), create = dom.document.createElement;
    dom.document.createElement = tag => Object.assign(create(tag), { style: {} });
    const client = suppliedClient || { load: jest.fn(async () => state), createAccount: jest.fn(async () => TERMS),
        acceptTerms: jest.fn(async () => ({ status: 'pending_admission' })),
        resumeAcceptance: jest.fn(async () => ({ status: 'pending_admission' })),
        completeSetup: jest.fn(async () => ({ status: 'continue_authentication' })) };
    const view = mountSignupJourney(dom.root, client, options);
    return { ...dom, client, view };
}
test.each([
    [{ customerTransport: 'external' }, 'Sign up or sign in'],
    [{ customerTransport: 'external', signInRecovery: 'retry' }, 'Restart secure sign-in'],
    [{ customerTransport: 'external', chooseAccount: true }, 'Sign in with another account']
])('external entry omits the invitation alternative while retaining deliberate normal login: %j', async (options, label) => {
    const f = setup({ status: 'create_account' }, options);
    try {
        await f.view.ready;
        const links = [...f.root.querySelectorAll('a')];
        expect(links.some(link => link.href === '/login?provider=legacy')).toBe(false);
        expect(f.root.textContent).not.toContain('Use an existing invitation account');
        const login = f.root.querySelector('button');
        expect(login.textContent).toBe(label); expect(login.disabled).toBeFalsy();
        expect(f.client.createAccount).not.toHaveBeenCalled();
        login.click(); await flush();
        expect(f.client.createAccount).toHaveBeenCalledTimes(1);
        expect(f.client.createAccount).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
        expect(f.root.textContent).toContain('Review your terms');
        expect(f.root.querySelector('input').checked).toBe(false);
        expect(f.client.acceptTerms).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});

test('#796 a first create-account read that fails shows a plain retry, not the sign-in error', async () => {
    let calls = 0;
    const client = { load: jest.fn(async () => { calls += 1; if (calls === 1) throw Object.assign(new Error('unavailable'), { status: 503 }); return { status: 'create_account' }; }),
        createAccount: jest.fn(), acceptTerms: jest.fn(), resumeAcceptance: jest.fn(), completeSetup: jest.fn() };
    const f = setup(undefined, { customerTransport: 'external', entryIntent: 'create' }, client);
    try {
        await f.view.ready;
        expect(f.root.textContent).toContain('Account setup is not ready yet');
        expect(f.root.textContent).not.toContain('NF-SIGNIN-UNCONFIRMED');
        expect(f.root.getAttribute('aria-busy')).toBe('false');
        const retry = [...f.root.querySelectorAll('button')].find(node => node.textContent === 'Try again');
        retry.click(); await flush();
        expect(f.client.load).toHaveBeenCalledTimes(2);
        expect(f.root.textContent).toContain('Create your account');
        expect(f.root.querySelector('button').textContent).toBe('Continue to Microsoft');
    } finally { f.view.dispose(); }
});

function signedInClient(signedIn) {
    return { load: jest.fn(async () => ({ status: 'unavailable' })), createAccount: jest.fn(), acceptTerms: jest.fn(),
        resumeAcceptance: jest.fn(), completeSetup: jest.fn(), readDashboardSession: jest.fn(signedIn) };
}

test('#707 Create account in a browser that is already signed in offers the dashboard, not NF-SIGNUP-UNCONFIRMED', async () => {
    const f = setup(undefined, { customerTransport: 'external', entryIntent: 'create' }, signedInClient(async () => true));
    try {
        await f.view.ready;
        expect(f.root.querySelector('h1').textContent).toBe('This browser is already signed in');
        expect(f.root.textContent).not.toContain('Error code: NF-SIGNUP-UNCONFIRMED');
        expect(f.root.textContent).toContain('quote NF-SIGNUP-UNCONFIRMED');
        expect(f.root.textContent).not.toContain('Signup is unavailable');
        expect(f.root.textContent).toContain('A new account was not started');
        expect(f.root.textContent).toContain('choose Sign in with another account, then choose “No account? Create one”');
        expect(f.root.querySelectorAll('a').map(link => link.href)).toEqual(
            ['/dashboard', '/api/external-customer-auth/login?account=choose']);
        expect(f.root.getAttribute('aria-busy')).toBe('false');
        expect(f.client.createAccount).not.toHaveBeenCalled();
        expect(f.client.readDashboardSession).toHaveBeenCalledTimes(1);
    } finally { f.view.dispose(); }
});

test('#1566 Create account while signed in to a finished account says so instead of opening the dashboard', async () => {
    const f = setup({ status: 'continue_to_dashboard', accountType: 'company' }, { customerTransport: 'external', entryIntent: 'create' });
    try {
        await f.view.ready;
        expect(f.root.querySelector('h1').textContent).toBe('This browser is already signed in');
        expect(f.root.textContent).toContain('A new account was not started');
        expect(f.root.textContent).not.toContain('NF-SIGNUP-UNCONFIRMED');
        expect(f.root.textContent).not.toContain('Account setup complete');
        expect(f.root.querySelectorAll('a').map(link => link.href)).toEqual(
            ['/dashboard', '/api/external-customer-auth/login?account=choose']);
        expect(f.client.createAccount).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});

test('#1566 a signed-in browser without Create account still sees setup complete', async () => {
    const f = setup({ status: 'continue_to_dashboard', accountType: 'company' }, { customerTransport: 'external' });
    try {
        await f.view.ready;
        expect(f.root.textContent).toContain('Account setup complete');
        expect(f.root.textContent).not.toContain('This browser is already signed in');
    } finally { f.view.dispose(); }
});

test.each([['no dashboard session', async () => false], ['a failed session read', async () => { throw new Error('offline'); }],
    ['no session reader', null]])('#707 an unconfirmed create state with %s keeps the real setup error', async (_name, reader) => {
    const client = signedInClient(reader || undefined);
    if (!reader) delete client.readDashboardSession;
    const f = setup(undefined, { customerTransport: 'external', entryIntent: 'create' }, client);
    try {
        await f.view.ready;
        expect(f.root.textContent).toContain('NF-SIGNUP-UNCONFIRMED');
        expect(f.root.textContent).not.toContain('This browser is already signed in');
    } finally { f.view.dispose(); }
});

test('#707 disposing while the dashboard session read is pending renders nothing', async () => {
    let release;
    const f = setup(undefined, { customerTransport: 'external', entryIntent: 'create' },
        signedInClient(() => new Promise(resolve => { release = resolve; })));
    await flush();
    f.view.dispose();
    release(true); await f.view.ready;
    expect(f.root.textContent).toBe('');
});

test('#707 a later unconfirmed state on the create path keeps the real setup error', async () => {
    let calls = 0;
    const client = { load: jest.fn(async () => { calls += 1; return calls === 1 ? { status: 'create_account' } : { status: 'unavailable' }; }),
        createAccount: jest.fn(async () => ({ status: 'unavailable' })), acceptTerms: jest.fn(), resumeAcceptance: jest.fn(), completeSetup: jest.fn() };
    const f = setup(undefined, { customerTransport: 'external', entryIntent: 'create' }, client);
    try {
        await f.view.ready;
        expect(f.root.textContent).toContain('Create your account');
        f.root.querySelector('button').click(); await flush();
        expect(f.root.textContent).toContain('NF-SIGNUP-UNCONFIRMED');
        expect(f.root.textContent).not.toContain('This browser is already signed in');
    } finally { f.view.dispose(); }
});

test('A-001 D-001 returning sign-in replaces an unconfirmed opening with an actionable retry', async () => {
    const f = setup({ status: 'unavailable' }, { customerTransport: 'external', entryIntent: 'login' });
    try {
        expect(f.root.textContent).toContain('Checking your sign-in and organisation access');
        await f.view.ready;
        expect(f.root.textContent).toContain('NF-SIGNIN-UNCONFIRMED');
        expect(f.root.textContent).not.toContain('NF-SIGNUP-UNCONFIRMED');
        expect(f.root.getAttribute('aria-busy')).toBe('false');
        expect(f.root.querySelector('button').textContent).toBe('Try again');
        f.root.querySelector('button').click(); await flush();
        expect(f.client.load).toHaveBeenCalledTimes(2);
    } finally { f.view.dispose(); }
});

test('P-008 interrupted sign-in offers password reset and human help without identifying the account', async () => {
    const f = setup({ status: 'create_account' }, { customerTransport: 'external', signInRecovery: 'retry' });
    try {
        await f.view.ready;
        expect(f.root.querySelectorAll('a').map(link => link.href)).toEqual(expect.arrayContaining([
            '/account-help.html#password-reset', 'mailto:hello@nofries.nz'
        ]));
        expect(f.root.textContent).toContain('Sign-in did not finish.');
    } finally { f.view.dispose(); }
});

test('renders create-account, unchecked terms and pending-admission in sequence', async () => {
    const f = setup(); await f.view.ready;
    expect(f.root.textContent).toContain('Sign up / Sign in');
    f.root.querySelector('button').click(); await flush();
    const box = f.root.querySelector('input'), submit = f.root.querySelector('button');
    // Round 2: the button stays reachable by Tab and says what to do first.
    expect(box.checked).toBe(false); expect(submit.disabled).toBeFalsy();
    submit.click(); await flush(); expect(f.client.acceptTerms).not.toHaveBeenCalled();
    expect(f.root.textContent).toContain('Tick the box above first.');
    box.checked = true; for (const fn of box.events.change) fn();
    submit.click(); await flush();
    expect(f.client.acceptTerms).toHaveBeenCalledWith({ termsVersion: 'pilot-1', termsDigest: 'a'.repeat(64), accepted: true }, { signal: expect.any(AbortSignal) });
    expect(f.root.textContent).toContain('You do not have dashboard access yet');
    expect(f.document.activeElement.tagName).toBe('H1');
    expect(f.root.getAttribute('aria-busy')).toBe('false');
});
test('renders terms as text, never HTML or a provider-supplied navigation link', async () => {
    const f = setup({ ...TERMS, termsText: '<script>steal()</script><img src=https://evil.invalid>' });
    await f.view.ready;
    expect(f.root.textContent).toContain('<script>steal()</script>');
    expect(f.root.querySelector('script')).toBeNull(); expect(f.root.querySelector('img')).toBeNull();
    expect(f.root.querySelector('a')).toBeNull();
});
test.each([null, { status: 'active', url: 'https://evil.invalid' }, { ...TERMS, termsDigest: 'wrong' },
    { ...TERMS, termsText: '' }, { ...TERMS, termsText: 'x'.repeat(32769) }])('invalid state fails closed', async state => {
    const f = setup(state); await f.view.ready;
    expect(f.root.textContent).toContain('Signup is unavailable');
    expect(f.root.querySelector('input')).toBeNull();
});
test('double click starts only one account operation and stale controls cannot submit', async () => {
    const f = setup(); await f.view.ready;
    let finish; f.client.createAccount.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const old = f.root.querySelector('button'); old.click(); old.click();
    expect(f.client.createAccount).toHaveBeenCalledTimes(1);
    finish(TERMS); await flush(); old.click(); await flush();
    expect(f.client.createAccount).toHaveBeenCalledTimes(1);
});
test('provider failure is retryable and never displays private exception text', async () => {
    const f = setup(); await f.view.ready;
    f.client.createAccount.mockRejectedValueOnce(new Error('private-token-value'));
    f.root.querySelector('button').click(); await flush();
    expect(f.root.textContent).toContain('Signup is unavailable');
    expect(f.root.textContent).not.toContain('private-token-value');
    f.root.querySelector('button').click(); await flush();
    expect(f.root.textContent).toContain('Sign up / Sign in');
});

test('an uncertain invitation refresh does not deny existing access and only reloads state', async () => {
    const f = setup({ status: 'continue_to_dashboard', accountType: 'company' }); await f.view.ready;
    try {
        // A later caller can lose its status read while durable access still
        // exists. Error copy must describe uncertainty rather than revoke it.
        f.view.dispose();
        f.client.load.mockRejectedValueOnce(new Error('synthetic-private-status-error'));
        const view = mountSignupJourney(f.root, f.client);
        try {
            await view.ready;
            expect(f.root.textContent).toContain('We could not confirm your current access');
            expect(f.root.textContent).not.toContain('No access has been granted');
            expect(f.root.textContent).not.toContain('synthetic-private-status-error');
            const report = f.root.querySelector('a');
            expect(report.href).toBe('/report.html#kind=error&screen=signup&code=signup_unavailable');
            expect(report.href).not.toMatch(/step=|synthetic-private-status-error|\?/);
            expect(report.target).toBe('_blank'); expect(report.rel).toBe('noopener noreferrer');
            expect(report.getAttribute('aria-label')).toBe('Report this problem (opens in a new tab)');
            expect(f.root.querySelector('button').textContent).toBe('Try again');
            f.root.querySelector('button').click(); await flush();
            expect(f.root.querySelector('a').href).toBe('/dashboard');
            expect(f.client.createAccount).not.toHaveBeenCalled(); expect(f.client.acceptTerms).not.toHaveBeenCalled();
        } finally { view.dispose(); }
    } finally { f.view.dispose(); }
});
test('dispose prevents late responses from repopulating the page', async () => {
    const f = setup(); await f.view.ready;
    let finish; f.client.createAccount.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    f.root.querySelector('button').click(); f.view.dispose(); finish(TERMS); await flush();
    expect(f.root.children).toHaveLength(0);
});

test('hung client times out, aborts and permits safe status reload; late result is ignored', async () => {
    jest.useFakeTimers();
    try {
        const f = setup(); await f.view.ready;
        let finish, signal;
        f.client.createAccount.mockImplementation(options => { signal = options.signal; return new Promise(resolve => { finish = resolve; }); });
        f.root.querySelector('button').click();
        await jest.advanceTimersByTimeAsync(60000);
        expect(signal.aborted).toBe(false);
        expect(f.root.getAttribute('aria-busy')).toBe('true');
        expect(f.root.textContent).toContain('Working on it. This can take up to 20 seconds.');
        await jest.advanceTimersByTimeAsync(570000);
        expect(signal.aborted).toBe(true);
        expect(f.root.textContent).not.toContain('Working on it.');
        expect(f.root.getAttribute('aria-busy')).toBe('false');
        expect(f.root.textContent).toContain('Signup is unavailable');
        f.root.querySelector('button').click(); await flush();
        finish(TERMS); await flush();
        expect(f.root.textContent).toContain('Sign up / Sign in');
        expect(jest.getTimerCount()).toBe(0);
    } finally { jest.useRealTimers(); }
});

test('dispose settles ready even when client ignores cancellation', async () => {
    const dom = createDom();
    const view = mountSignupJourney(dom.root, { load: () => new Promise(() => {}), createAccount() {}, acceptTerms() {} });
    view.dispose(); await view.ready;
    expect(dom.root.children).toHaveLength(0);
    expect(dom.root.getAttribute('aria-busy')).toBeNull();
});
test('minute-long account flow completes into unchecked terms without the old view timeout', async () => {
    jest.useFakeTimers();
    try {
        const f = setup(); await f.view.ready; let finish;
        f.client.createAccount.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        f.root.querySelector('button').click();
        await jest.advanceTimersByTimeAsync(60000);
        finish(TERMS); await flush();
        expect(f.root.textContent).toContain('Review your terms');
        expect(f.root.querySelector('input').checked).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    } finally { jest.useRealTimers(); }
});
test('ordinary state loading retains the 30-second view backstop', async () => {
    jest.useFakeTimers();
    try {
        const dom = createDom(); let signal;
        const view = mountSignupJourney(dom.root, { load(options) { signal = options.signal; return new Promise(() => {}); },
            createAccount() {}, acceptTerms() {} });
        await jest.advanceTimersByTimeAsync(30000); await view.ready;
        expect(signal.aborted).toBe(true);
        expect(dom.root.textContent).toContain('Signup is unavailable');
        expect(jest.getTimerCount()).toBe(0);
    } finally { jest.useRealTimers(); }
});

test('renders the exact organisation schedule before combined consent', async () => {
    const scheduled = { ...TERMS, scheduleId: 'schedule-v1',
        scheduleText: 'Synthetic organisation schedule.', scheduleDigest: 'b'.repeat(64) };
    const f = setup(scheduled); await f.view.ready;
    expect(f.root.textContent).toContain('Organisation schedule');
    expect(f.root.textContent).toContain(scheduled.scheduleText);
    expect(f.root.textContent).toContain('I have authority to accept this organisation schedule and agreement for this organisation, and I accept them.');
    // #735: summary, then both full texts, then the accept box and button.
    const text = f.root.textContent, at = part => { const index = text.indexOf(part); expect(index).toBeGreaterThan(-1); return index; };
    const order = ['Organisation schedule: read the full text', 'Dashboard agreement: read the full text', 'I have authority to accept', 'Accept and continue'].map(at);
    expect(order).toEqual(order.slice().sort((a, b) => a - b));
    const box = f.root.querySelector('input'); box.checked = true;
    for (const fn of box.events.change) fn();
    f.root.querySelector('button').click(); await flush();
    expect(f.client.acceptTerms).toHaveBeenCalledWith({
        termsVersion: scheduled.termsVersion, termsDigest: scheduled.termsDigest,
        scheduleId: scheduled.scheduleId, scheduleDigest: scheduled.scheduleDigest, accepted: true
    }, { signal: expect.any(AbortSignal) });
});

test('summarises the schedule offer lines at a glance before the full schedule', async () => {
    const scheduleText = ['No Fries complimentary starter dashboard schedule', 'Schedule: s; version: v',
        'Access period: 14 days from account activation, as recorded in the canonical activation receipt.',
        'Included: Overview, manual Cyber Security assessment and Improvement Plan.',
        'Allowance: 5 assessment submissions and 1 user per organisation for this access period.',
        'Price: NZ$0. No payment authority, automatic renewal or conversion to paid access.',
        'Excluded: managed IT, monitoring, incident response, remediation, audit and certification.', ''].join('\n');
    const f = setup({ ...TERMS, scheduleId: 'schedule-v1', scheduleText, scheduleDigest: 'b'.repeat(64) }); await f.view.ready;
    const glance = f.root.querySelector('.signup-glance');
    expect(glance).not.toBeNull();
    const items = glance.querySelectorAll('li').map(item => item.textContent);
    expect(items).toEqual(['Access period: 14 days from account activation.',
        'Included: Overview, manual Cyber Security assessment and Improvement Plan.',
        'Allowance: 5 assessment submissions and 1 user per organisation for this access period.',
        'Price: NZ$0. No payment authority, automatic renewal or conversion to paid access.',
        'Excluded: managed IT, monitoring, incident response, remediation, audit and certification.']);
    expect(f.root.textContent.indexOf('At a glance')).toBeLessThan(f.root.textContent.indexOf('Organisation schedule'));
    expect(glance.textContent).toContain('A module marked “Coming next” in your dashboard is not available yet.');
    expect(f.root.textContent).toContain(scheduleText.trim());
    f.view.dispose();
});

test('#735: shows the summary and the full texts in printable expanders before the accept control', async () => {
    // Round 2: the accept control sat after about 10,000 px (26,000 px on a phone) of legal text.
    const scheduled = { ...TERMS, scheduleId: 'schedule-v1', scheduleText: 'Price: NZ$0.\nSynthetic schedule body.', scheduleDigest: 'b'.repeat(64) };
    const f = setup(scheduled); await f.view.ready;
    const order = node => f.root.children.indexOf(node);
    const glance = f.root.querySelector('.signup-glance'), consent = f.root.querySelector('label'), accept = f.root.querySelector('button');
    const details = f.root.querySelectorAll('details');
    expect(details.map(node => node.querySelector('summary').textContent)).toEqual(['Organisation schedule: read the full text',
        'Dashboard agreement: read the full text']);
    expect(details[0].textContent).toContain(scheduled.scheduleText); expect(details[1].textContent).toContain(scheduled.termsText);
    expect(order(glance)).toBeLessThan(order(consent)); expect(order(consent)).toBeLessThan(order(accept));
    expect(order(glance)).toBeLessThan(order(details[0])); expect(order(details[1])).toBeLessThan(order(consent));
    expect(details.every(node => !node.open)).toBe(true);
    f.window.dispatch('beforeprint');
    expect(details.every(node => node.open === true)).toBe(true);
    f.view.dispose();
});

test('the representative can save a copy of the exact schedule and agreement before accepting', async () => {
    const scheduled = { ...TERMS, scheduleId: 'schedule-v1', scheduleText: 'Synthetic organisation schedule.', scheduleDigest: 'b'.repeat(64) };
    const f = setup(scheduled); await f.view.ready;
    const parts = [], createObjectURL = jest.fn(() => 'blob:copy'), revokeObjectURL = jest.fn();
    Object.assign(f.document.defaultView, { Blob: function (chunks, options) { parts.push(...chunks); this.type = options.type; },
        URL: { createObjectURL, revokeObjectURL }, setTimeout: fn => fn() });
    const save = f.root.querySelectorAll('button').find(node => node.textContent === 'Save a copy of these terms');
    save.click();
    expect(createObjectURL).toHaveBeenCalledTimes(1); expect(revokeObjectURL).toHaveBeenCalledWith('blob:copy');
    expect(parts.join('')).toContain(scheduled.scheduleText); expect(parts.join('')).toContain(scheduled.termsText);
    expect(f.client.acceptTerms).not.toHaveBeenCalled();
    f.view.dispose();
});

test('offers a distinct protected resume action without asking for consent again', async () => {
    const f = setup({ status: 'resume_acceptance' }); await f.view.ready;
    expect(f.root.textContent).toContain('without accepting again');
    expect(f.root.querySelector('input')).toBeNull();
    f.root.querySelector('button').click(); await flush();
    expect(f.client.resumeAcceptance).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
    expect(f.client.acceptTerms).not.toHaveBeenCalled();
    expect(f.root.textContent).toContain('You do not have dashboard access yet');
});


test.each([
    [undefined, '/dashboard'], ['company', '/dashboard'], ['consultant', '/dashboard#organisations']
])('completed account %p uses a fixed local destination', async (accountType, destination) => {
    const f = setup({ status: 'continue_to_dashboard', ...(accountType ? { accountType } : {}), destination: 'https://foreign.invalid' });
    await f.view.ready;
    expect(f.root.querySelector('a').href).toBe(destination);
    expect(f.root.querySelector('h1').textContent).toBe('Account setup complete');
    expect(f.root.textContent).not.toContain('NF-SIGNUP-UNCONFIRMED');
    if (accountType === 'consultant') expect(f.root.textContent).toContain('consultant dashboard');
    f.view.dispose();
});
test('invalid completed account type never exposes a dashboard link', async () => {
    const f = setup({ status: 'continue_to_dashboard', accountType: 'operator' }); await f.view.ready;
    expect(f.root.querySelectorAll('a').map(link => link.href))
        .toEqual(['/report.html#kind=error&screen=signup&code=signup_unavailable']);
    expect(f.root.textContent).toContain('Signup is unavailable');
    f.view.dispose();
});

const externalOptions = { customerTransport: 'external' };
const savedAccount = { accountType: 'consultant', organisationName: 'Synthetic retained workspace' };
const retained = { status: 'resume_setup', email: 'synthetic@example.test', ...savedAccount };

test.each([undefined, { ...savedAccount }])('setup identifies only supported input purposes with reservation %j', async reservation => {
    const f = setup({ status: 'setup_details', email: retained.email,
        ...(reservation ? { reservation } : {}) }, externalOptions);
    await f.view.ready;
    try {
        const form = f.root.querySelector('form');
        const inputs = Object.fromEntries(form.querySelectorAll('input').map(input => [input.name, input]));
        for (const [name, purpose, maximum] of [
            ['organisationName', 'organization', 120], ['name', 'name', 160],
            ['role', 'organization-title', 120], ['address', 'street-address', 500]
        ]) {
            expect(inputs[name].getAttribute('autocomplete')).toBe(purpose);
            expect(inputs[name].type).toBe('text');
            expect(inputs[name].maxLength).toBe(maximum); expect(inputs[name].required).toBe(true);
            expect(!!inputs[name].disabled).toBe(name === 'organisationName' && !!reservation);
        }
        expect(inputs.registrationId.getAttribute('autocomplete')).toBeNull();
        expect(inputs.authorityConfirmed.getAttribute('autocomplete')).toBeNull();
        expect(form.querySelector('select')).toBeNull();
        expect(inputs.authorityConfirmed.checked).toBe(false);
        expect(inputs.email).toBeUndefined();
        expect(f.client.completeSetup).not.toHaveBeenCalled();
        expect(f.client.createAccount).not.toHaveBeenCalled(); expect(f.client.acceptTerms).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});

test.each(['company', 'consultant'])('setup presents the optional NZBN with associated help for %s', async accountType => {
    const f = setup({ status: 'setup_details', email: retained.email,
        reservation: { accountType, organisationName: 'Synthetic NZ workspace' } }, externalOptions);
    await f.view.ready;
    try {
        const form = f.root.querySelector('form');
        const input = form.querySelectorAll('input').find(node => node.name === 'registrationId');
        expect(input.parentElement.tagName).toBe('LABEL');
        expect(input.parentElement.textContent).toMatch(/^NZBN \(optional\)/);
        expect(input.getAttribute('aria-label')).toBe('NZBN (optional)');
        const help = f.root.querySelector('[id="' + input.getAttribute('aria-describedby') + '"]');
        expect(help).not.toBeNull();
        expect(help.textContent).toBe('Your New Zealand Business Number, if you have one.');
        expect(input.type).toBe('text'); expect(input.required).toBe(false); expect(input.maxLength).toBe(160);
        expect(input.getAttribute('pattern')).toBeNull();
        expect(f.root.textContent).not.toContain('Registration number');
        expect(f.client.completeSetup).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});

test('reserved account fields stay locked and submission uses their captured canonical values', async () => {
    const state = { status: 'setup_details', email: retained.email, reservation: { ...savedAccount } };
    const f = setup(state, externalOptions); await f.view.ready;
    try {
        const form = f.root.querySelector('form'), select = form.querySelector('select');
        const inputs = Object.fromEntries(form.querySelectorAll('input').map(input => [input.name, input]));
        expect(select).toBeNull(); expect(form.textContent).toContain('Account type: Consultant');
        expect(inputs.organisationName.value).toBe(savedAccount.organisationName); expect(inputs.organisationName.disabled).toBe(true);
        for (const name of ['name', 'role', 'address', 'registrationId', 'authorityConfirmed']) expect(inputs[name].disabled).toBeFalsy();
        expect(f.client.completeSetup).not.toHaveBeenCalled();
        // Disabled controls are presentation only; even altered DOM/client
        // records cannot replace the canonical account captured by this view.
        inputs.organisationName.value = 'Altered DOM organisation';
        state.reservation.organisationName = 'Altered client record';
        Object.assign(inputs.name, { value: 'Synthetic name' }); Object.assign(inputs.role, { value: 'Owner' });
        Object.assign(inputs.address, { value: 'Synthetic address' }); Object.assign(inputs.registrationId, { value: '9429000000000' });
        inputs.authorityConfirmed.checked = true; form.reportValidity = () => true;
        for (const submit of form.events.submit) submit({ preventDefault() {} });
        await flush();
        expect(f.client.completeSetup).toHaveBeenCalledWith({ ...savedAccount,
            details: { name: 'Synthetic name', role: 'Owner', address: 'Synthetic address', registrationId: '9429000000000', authorityConfirmed: true } },
        { signal: expect.any(AbortSignal) });
        expect(f.root.textContent).toContain('Finishing your sign-in');
    } finally { f.view.dispose(); }
});

test('saved setup is resumed manually once with no edited detail form or automatic authentication', async () => {
    const f = setup(retained, externalOptions); await f.view.ready;
    try {
        expect(f.root.textContent).toContain('Your details are saved'); expect(f.root.textContent).toContain(savedAccount.organisationName);
        expect(f.root.textContent).toContain('Account type: Consultant');
        expect(f.root.querySelector('input')).toBeNull(); expect(f.root.querySelector('select')).toBeNull();
        expect(f.client.completeSetup).not.toHaveBeenCalled(); expect(f.client.createAccount).not.toHaveBeenCalled();
        expect(f.root.querySelector('form')).toBeNull();
        expect(f.root.querySelectorAll('a').map(link => link.href)).toEqual([
            '/api/external-customer-auth/login', '/api/external-customer-auth/login?account=choose']);
        let finish; f.client.completeSetup.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const resume = f.root.querySelector('button'); resume.click(); resume.click();
        expect(f.client.completeSetup).toHaveBeenCalledTimes(1);
        expect(f.client.completeSetup).toHaveBeenCalledWith({ resume: true }, { signal: expect.any(AbortSignal) });
        expect(resume.disabled).toBe(true);
        finish({ status: 'continue_authentication' }); await flush();
        resume.click(); await flush(); expect(f.client.completeSetup).toHaveBeenCalledTimes(1);
    } finally { f.view.dispose(); }
});

test('failed resume offers an unconfirmed code and manual sign-in without repeating setup or claiming sign-out', async () => {
    const f = setup(retained, externalOptions); await f.view.ready; let fresh;
    try {
        f.client.completeSetup.mockRejectedValueOnce(new Error('synthetic-private-error'));
        f.root.querySelector('button').click(); await flush();
        expect(f.root.textContent).toContain('Do not create another account or submit your details again.');
        expect(f.root.textContent).toContain('Error code: NF-SIGNUP-UNCONFIRMED'); expect(f.root.textContent).not.toContain('synthetic-private-error');
        expect(f.root.querySelector('form')).toBeNull(); expect(f.root.textContent).not.toContain('signed out');
        expect(f.root.querySelectorAll('a').map(link => link.href)).toEqual([
            '/report.html#kind=error&screen=signup&code=signup_unavailable',
            '/api/external-customer-auth/login', '/api/external-customer-auth/login?account=choose'
        ]);
        expect(f.client.completeSetup).toHaveBeenCalledTimes(1); expect(f.client.createAccount).not.toHaveBeenCalled();
        expect(f.root.querySelector('button')).toBeNull(); await flush();
        expect(f.client.load).toHaveBeenCalledTimes(1);
        f.view.dispose();
        fresh = mountSignupJourney(f.root, f.client, externalOptions); await fresh.ready;
        expect(f.client.load).toHaveBeenCalledTimes(2); expect(f.client.completeSetup).toHaveBeenCalledTimes(1);
        expect(f.root.textContent).toContain('Resume your organisation setup');
    } finally { fresh?.dispose(); f.view.dispose(); }
});

test('authentication-needed state offers cause-neutral manual sign-in and preserves saved setup without logout', async () => {
    const f = setup({ status: 'signin_required' }, externalOptions); await f.view.ready;
    try {
        expect(f.root.querySelector('h1').textContent).toBe('Sign in again');
        expect(f.root.textContent).toContain('Continue secure sign-in with the email linked to your account.');
        expect(f.root.textContent).toContain('Your saved setup and work are kept.');
        expect(f.root.textContent).not.toMatch(/no longer valid|invalid|expired|password/i);
        expect(f.root.querySelector('button')).toBeNull(); expect(f.root.querySelector('form')).toBeNull();
        expect(f.root.querySelectorAll('a').map(link => link.href)).toEqual([
            '/api/external-customer-auth/login', '/api/external-customer-auth/login?account=choose'
        ]);
        expect(f.client.createAccount).not.toHaveBeenCalled(); expect(f.client.completeSetup).not.toHaveBeenCalled();
        expect(f.client.acceptTerms).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});

test.each([
    { ...retained, organisationName: '' }, { ...retained, accountType: 'operator' }, { ...retained, details: {} },
    { status: 'setup_details', email: retained.email, reservation: null },
    { status: 'setup_details', email: retained.email, reservation: { ...savedAccount, subjectKey: 'forged' } }
])('invalid retained state cannot present an editable/resume form %#', async state => {
    const f = setup(state, externalOptions); await f.view.ready;
    try {
        expect(f.root.textContent).toContain('Signup is unavailable'); expect(f.root.querySelector('form')).toBeNull();
        expect(f.root.querySelector('input')).toBeNull(); expect(f.client.completeSetup).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});

test.each([{ status: 'pending_preparation' }, { status: 'pending_admission' }, { status: 'continue_to_dashboard', accountType: 'company' }])(
    'post-setup states do not offer provisional logout or resumption: %s', async state => {
        const f = setup(state, externalOptions); await f.view.ready;
        try {
            expect(f.root.querySelector('form')).toBeNull(); expect(f.root.textContent).not.toContain('Sign out and change account');
            expect(f.client.completeSetup).not.toHaveBeenCalled(); expect(f.client.createAccount).not.toHaveBeenCalled();
            expect(f.root.textContent).not.toContain('NF-SIGNUP-UNCONFIRMED');
            if (state.status === 'pending_preparation') {
                expect(f.root.querySelector('h1').textContent).toBe('Your organisation is being prepared');
                expect(f.root.querySelector('button').textContent).toBe('Check setup status');
            } else if (state.status === 'pending_admission') {
                expect(f.root.querySelector('h1').textContent).toBe('Account setup received');
                expect(f.root.querySelector('button').textContent).toBe('Check access status');
                expect(f.root.textContent).toContain('You do not have dashboard access yet');
            }
        } finally { f.view.dispose(); }
    });

// Synthetic native HTTP responses exercise the actual client/view/composer
// boundary. They do not establish a deployed header or diagnostic-log lookup.
const supportReference = 'NF-0123456789ABCDEF', apiReleaseSha = 'a'.repeat(40), apiReleaseRunId = '1234567';
function unavailableReport(f) {
    const link = f.root.querySelectorAll('a').find(node => node.textContent === 'Report this problem');
    expect(link).toBeDefined();
    expect(link.target).toBe('_blank'); expect(link.rel).toBe('noopener noreferrer');
    expect(link.getAttribute('aria-label')).toBe('Report this problem (opens in a new tab)');
    const url = new URL(link.href, 'https://synthetic.example.test');
    expect(url.origin).toBe('https://synthetic.example.test'); expect(url.pathname).toBe('/report.html');
    expect(url.search).toBe('');
    const params = new URLSearchParams(url.hash.slice(1));
    expect(params.get('kind')).toBe('error'); expect(params.get('screen')).toBe('signup');
    expect(params.get('code')).toBe('signup_unavailable'); expect(params.has('step')).toBe(false);
    return { link, params };
}

test.each([503, 200])('actual client/view carries only the original %s unavailable response into a report, then clears it on fresh navigation', async status => {
    const forged = { supportReference: 'NF-FFFFFFFFFFFFFFFF', apiReleaseSha: 'b'.repeat(40), token: 'synthetic-private-body' };
    const body = status === 200 ? { state: { status: 'unavailable', ...forged } } : { error: 'synthetic-private-body', ...forged };
    const fetch = jest.fn().mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: {
        'content-type': 'application/json', 'X-NoFries-Support-Reference': supportReference,
        'X-NoFries-Release-Sha': apiReleaseSha, 'X-NoFries-Release-Run-Id': apiReleaseRunId,
        'X-Request-ID': 'synthetic-private-request', 'Set-Cookie': 'synthetic-private-cookie'
    } })).mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
    const createAccount = jest.fn(), client = createSignupClient({ fetch, createAccount, customerTransport: 'external' });
    const f = setup(undefined, externalOptions, client); let fresh, freshClient;
    // A failed opening read (503) is the A-001 sign-in check view with a manual
    // retry; an explicit 'unavailable' state (200) stays the signup message.
    const code = status === 503 ? 'Error code: NF-SIGNIN-UNCONFIRMED' : 'Error code: NF-SIGNUP-UNCONFIRMED';
    const buttons = status === 503 ? ['Try again'] : [];
    try {
        await f.view.ready;
        const first = unavailableReport(f);
        expect(Object.fromEntries(first.params)).toEqual({ kind: 'error', screen: 'signup', code: 'signup_unavailable',
            reference: supportReference, apiReleaseSha, apiReleaseRunId });
        const draft = reportComposer.prepare({ kind: 'error', screen: 'signup', description: 'The status check did not finish.' },
            reportComposer.readContext(first.params.toString()), 'NF-FEDCBA9876543210', '2026-10-13T12:00:00.000Z');
        expect(draft.body).toContain('Support reference: ' + supportReference);
        expect(draft.body).toContain('Report reference: NF-FEDCBA9876543210');
        expect(draft.body).toContain('Original API release SHA: ' + apiReleaseSha);
        expect(draft.body).toContain('Original API release run: ' + apiReleaseRunId);
        expect(draft.body + first.link.href + f.root.textContent).not.toMatch(/synthetic-private|FFFFFFFFFFFFFFFF|bbbbbbbb|Failed step:/);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(f.root.querySelectorAll('button').map(node => node.textContent)).toEqual(buttons);
        expect(f.root.textContent).toContain(code);
        await flush(); expect(fetch).toHaveBeenCalledTimes(1);
        f.view.dispose(); client.dispose();
        freshClient = createSignupClient({ fetch, createAccount, customerTransport: 'external' });
        fresh = setup(undefined, externalOptions, freshClient); await fresh.view.ready;
        expect(Object.fromEntries(unavailableReport(fresh).params)).toEqual({ kind: 'error', screen: 'signup', code: 'signup_unavailable' });
        expect(fetch.mock.calls.map(([path, options]) => [path, options.method])).toEqual([
            ['/api/external-customer-signup/state', 'GET'], ['/api/external-customer-signup/state', 'GET']
        ]);
        expect(createAccount).not.toHaveBeenCalled();
        expect(fresh.root.textContent).toContain(status === 503 ? 'You do not need to sign up again.'
            : 'Do not create another account or submit your details again.');
        expect(fresh.root.textContent).toContain(code);
        expect(fresh.root.querySelectorAll('button').map(node => node.textContent)).toEqual(buttons);
    } finally { fresh?.view.dispose(); freshClient?.dispose(); f.view.dispose(); client.dispose(); }
});

test('provider-forged reference and release fields cannot reach the actual journey report or trigger a refresh', async () => {
    const fetch = jest.fn(async () => new Response(JSON.stringify({ state: { status: 'create_account' } }),
        { headers: { 'content-type': 'application/json' } }));
    const createAccount = jest.fn(async () => { throw Object.assign(new Error('synthetic-private-provider'),
        { supportReference, apiReleaseSha, apiReleaseRunId, token: 'synthetic-private-token' }); });
    const client = createSignupClient({ fetch, createAccount, customerTransport: 'external' });
    const f = setup(undefined, externalOptions, client);
    try {
        await f.view.ready; f.root.querySelector('button').click(); await flush();
        const report = unavailableReport(f);
        expect(Object.fromEntries(report.params)).toEqual({ kind: 'error', screen: 'signup', code: 'signup_unavailable' });
        expect(report.link.href + f.root.textContent).not.toMatch(/synthetic-private|reference=|apiRelease/);
        expect(createAccount).toHaveBeenCalledTimes(1); expect(fetch).toHaveBeenCalledTimes(1);
    } finally { f.view.dispose(); client.dispose(); }
});

test.each([
    ['absent', undefined], ['throwing', () => { throw new Error('synthetic-private-diagnostic'); }],
    ['malformed', () => ({ supportReference: supportReference + '\n', apiReleaseSha, apiReleaseRunId: '01', token: 'synthetic-private-token' })]
])('an %s optional diagnostic port preserves the styled recovery link without trusting state fields', async (_label, diagnostic) => {
    const client = { load: jest.fn(async () => ({ status: 'unavailable', supportReference, apiReleaseSha, apiReleaseRunId })),
        createAccount: jest.fn(), acceptTerms: jest.fn(), diagnostic };
    const f = setup(undefined, externalOptions, client);
    try {
        await f.view.ready;
        const report = unavailableReport(f);
        expect(Object.fromEntries(report.params)).toEqual({ kind: 'error', screen: 'signup', code: 'signup_unavailable' });
        expect(report.link.href + f.root.textContent).not.toMatch(/synthetic-private|reference=|apiRelease/);
        expect(f.root.querySelector('button')).toBeNull();
        expect(f.root.textContent).toContain('Error code: NF-SIGNUP-UNCONFIRMED');
        expect(f.root.getAttribute('aria-busy')).toBe('false'); expect(f.document.activeElement.tagName).toBe('H1');
        expect(client.load).toHaveBeenCalledTimes(1); expect(client.createAccount).not.toHaveBeenCalled();
        expect(client.acceptTerms).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});


test.each([['login', 'Log in to No Fries', 'Log in'], ['create', 'Create your account', 'Continue to Microsoft']])(
    'validated %s intent presents one clear manual fallback without acting at render time', async (entryIntent, heading, label) => {
        const f = setup({ status: 'create_account' }, { customerTransport: 'external', entryIntent });
        try {
            await f.view.ready;
            expect(f.root.textContent).toContain(heading); expect(f.root.querySelector('button').textContent).toBe(label);
            expect(f.client.createAccount).not.toHaveBeenCalled();
            f.root.querySelector('button').click(); await flush();
            expect(f.client.createAccount).toHaveBeenCalledTimes(1);
            expect(f.root.querySelector('input').checked).toBe(false);
            expect(f.client.acceptTerms).not.toHaveBeenCalled();
        } finally { f.view.dispose(); }
    });

// #1551: the create card is short. One status line, one fallback action, one
// line about the Microsoft pages, and no caveats box or second Create account.
test('create intent shows a short loading card with one fallback and no caveats box', async () => {
    const f = setup({ status: 'create_account' }, { customerTransport: 'external', entryIntent: 'create' });
    try {
        await f.view.ready;
        expect(f.root.querySelector('section')).toBeNull();
        expect(f.root.textContent).not.toMatch(/What happens on the Microsoft pages|not published by Microsoft|add your business name/);
        expect(f.root.querySelectorAll('button').map(node => node.textContent)).toEqual(['Continue to Microsoft']);
        const status = f.root.querySelector('[role="status"]');
        expect(status.textContent).toBe('Opening Microsoft to create your account. If nothing happens, choose Continue to Microsoft.');
        expect(f.root.textContent).toContain('Microsoft emails you a code, then you choose a password.');
        expect(f.root.querySelectorAll('a').map(link => link.href)).toEqual(['/']);
    } finally { f.view.dispose(); }
});

test('the combined sign-up or sign-in card keeps one short Microsoft line instead of the caveats box', async () => {
    const f = setup({ status: 'create_account' }, { customerTransport: 'external' });
    try {
        await f.view.ready;
        expect(f.root.querySelector('section')).toBeNull();
        expect(f.root.textContent).toContain('New here? Microsoft emails you a code, then you choose a password.');
        expect(f.root.querySelector('[role="status"]')).toBeNull();
    } finally { f.view.dispose(); }
});

test.each(['register', '', null, ['login']])('invalid entry intent %j is refused by the renderer', entryIntent => {
    expect(() => setup({ status: 'create_account' }, { entryIntent })).toThrow();
});


// A-001: a failed first read is a sign-in/access check failure with a working
// retry; an explicit server 'unavailable' state remains the signup message.
test.each(['network', '503', 'timeout', 'malformed'])(
    'external %s opening failure offers one manual retry without private error reflection', async kind => {
        if (kind === 'timeout') jest.useFakeTimers();
        const canary = 'synthetic-private-provider-or-account-detail';
        let failing = true;
        const fetch = jest.fn(() => {
            if (!failing) return Promise.resolve(new Response(JSON.stringify({ state: { status: 'pending_admission' } }),
                { status: 200, headers: { 'content-type': 'application/json' } }));
            if (kind === 'network') return Promise.reject(new Error(canary));
            if (kind === 'timeout') return new Promise(() => {});
            const body = kind === 'malformed' ? '{invalid-json:' + canary : JSON.stringify({ error: canary });
            return Promise.resolve(new Response(body, { status: kind === '503' ? 503 : 200,
                headers: { 'content-type': 'application/json' } }));
        });
        const createAccount = jest.fn(), client = createSignupClient({ fetch, createAccount, customerTransport: 'external' });
        const f = setup(undefined, externalOptions, client);
        try {
            if (kind === 'timeout') await jest.advanceTimersByTimeAsync(15000);
            await f.view.ready; await flush();
            expect(f.root.querySelector('h1').textContent).toBe('We could not open your account');
            expect(f.root.textContent).toContain('You do not need to sign up again.');
            expect(f.root.textContent).toContain('Error code: NF-SIGNIN-UNCONFIRMED');
            expect(f.root.textContent).not.toContain('Signup is unavailable');
            expect(f.root.textContent).not.toContain('NF-SIGNUP-UNCONFIRMED');
            expect(f.root.textContent).not.toContain(canary);
            expect(f.root.querySelectorAll('button').map(node => node.textContent)).toEqual(['Try again']);
            expect(f.root.querySelector('form')).toBeNull();
            expect(f.root.getAttribute('aria-busy')).toBe('false'); expect(f.document.activeElement.tagName).toBe('H1');
            expect(f.root.querySelectorAll('a').map(link => link.href)).toEqual([
                '/api/external-customer-auth/login', '/api/external-customer-auth/login?account=choose',
                '/report.html#kind=error&screen=signup&code=signup_unavailable'
            ]);
            expect(fetch.mock.calls.map(([url, options]) => [url, options.method])).toEqual([['/api/external-customer-signup/state', 'GET']]);
            failing = false;
            f.root.querySelector('button').click(); await flush();
            expect(f.root.querySelector('h1').textContent).toBe('Account setup received');
            expect(fetch.mock.calls.map(([url, options]) => [url, options.method])).toEqual([
                ['/api/external-customer-signup/state', 'GET'], ['/api/external-customer-signup/state', 'GET']]);
            expect(createAccount).not.toHaveBeenCalled();
        } finally { f.view.dispose(); client.dispose(); if (kind === 'timeout') jest.useRealTimers(); }
    });

test.each(['unavailable'])(
    'external %s observation is unconfirmed without a retry action or private error reflection', async kind => {
        if (kind === 'timeout') jest.useFakeTimers();
        const canary = 'synthetic-private-provider-or-account-detail';
        const fetch = jest.fn(() => {
            if (kind === 'network') return Promise.reject(new Error(canary));
            if (kind === 'timeout') return new Promise(() => {});
            const body = kind === 'malformed' ? '{invalid-json:' + canary
                : JSON.stringify(kind === 'unavailable' ? { state: { status: 'unavailable', reason: canary } } : { error: canary });
            return Promise.resolve(new Response(body, { status: kind === '503' ? 503 : 200,
                headers: { 'content-type': 'application/json' } }));
        });
        const createAccount = jest.fn(), client = createSignupClient({ fetch, createAccount, customerTransport: 'external' });
        const f = setup(undefined, externalOptions, client);
        try {
            if (kind === 'timeout') await jest.advanceTimersByTimeAsync(15000);
            await f.view.ready; await flush();
            expect(f.root.querySelector('h1').textContent).toBe('Signup is unavailable');
            expect(f.root.textContent).toContain('We could not confirm your account setup. Do not create another account or submit your details again.');
            expect(f.root.textContent).toContain('Error code: NF-SIGNUP-UNCONFIRMED');
            expect(f.root.textContent).toContain('Contact No Fries for help and include this error code.');
            expect(f.root.textContent).not.toContain('Check setup status');
            expect(f.root.textContent).not.toContain('This does not resubmit your details');
            expect(f.root.textContent).not.toContain(canary);
            expect(f.root.querySelector('button')).toBeNull(); expect(f.root.querySelector('form')).toBeNull();
            expect(f.root.getAttribute('aria-busy')).toBe('false'); expect(f.document.activeElement.tagName).toBe('H1');
            expect(f.root.querySelectorAll('a').map(link => link.href)).toEqual([
                '/report.html#kind=error&screen=signup&code=signup_unavailable',
                '/api/external-customer-auth/login', '/api/external-customer-auth/login?account=choose'
            ]);
            expect(fetch.mock.calls.map(([url, options]) => [url, options.method])).toEqual([['/api/external-customer-signup/state', 'GET']]);
            expect(createAccount).not.toHaveBeenCalled();
        } finally { f.view.dispose(); client.dispose(); if (kind === 'timeout') jest.useRealTimers(); }
    });
const readOnlySetup = { status: 'setup_read_only' };

test.each([undefined, externalOptions])('saved read-only setup exposes only a status read and fixed home navigation (%j)', async options => {
    const f = setup(readOnlySetup, options); await f.view.ready;
    try {
        expect(f.root.querySelector('h1').textContent).toBe('Organisation setup saved');
        expect(f.root.textContent).toContain('Further setup steps are unavailable right now.');
        expect(f.root.querySelector('form')).toBeNull(); expect(f.root.querySelector('input')).toBeNull();
        expect(f.root.querySelector('select')).toBeNull();
        expect(f.root.querySelectorAll('a').map(link => link.href)).toEqual(['/']);
        const buttons = f.root.querySelectorAll('button'); expect(buttons).toHaveLength(1);
        expect(buttons[0].textContent).toBe('Check setup status');
        expect(f.client.load).toHaveBeenCalledTimes(1);
        buttons[0].click(); await flush();
        expect(f.client.load).toHaveBeenCalledTimes(2);
        expect(f.client.load).toHaveBeenLastCalledWith({ signal: expect.any(AbortSignal) });
        expect(f.root.querySelector('h1').textContent).toBe('Organisation setup saved');
        expect(f.document.activeElement.tagName).toBe('H1'); expect(f.root.getAttribute('aria-busy')).toBe('false');
        for (const name of ['createAccount', 'completeSetup', 'acceptTerms', 'resumeAcceptance']) expect(f.client[name]).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});

test.each([
    { ...readOnlySetup, email: 'synthetic-private@example.test' },
    { ...readOnlySetup, accepted: true }, { ...readOnlySetup, dashboardAccess: true },
    { ...readOnlySetup, action: 'resume' }, Object.assign([], readOnlySetup)
])('read-only setup rejects augmented or non-record states without trusting their authority %#', async state => {
    const f = setup(state, externalOptions); await f.view.ready;
    try {
        expect(f.root.querySelector('h1').textContent).toBe('Signup is unavailable');
        expect(f.root.textContent).not.toContain('synthetic-private');
        expect(f.root.querySelector('form')).toBeNull(); expect(f.root.querySelector('input')).toBeNull();
        expect(f.client.completeSetup).not.toHaveBeenCalled(); expect(f.client.acceptTerms).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});

test('read-only setup clears a cached details draft and stale form before an explicit status read', async () => {
    const editable = { status: 'setup_details', email: retained.email };
    const f = setup(editable, externalOptions); await f.view.ready;
    try {
        const form = f.root.querySelector('form'), inputs = Object.fromEntries(form.querySelectorAll('input').map(node => [node.name, node]));
        for (const name of ['organisationName', 'name', 'role', 'address']) inputs[name].value = 'Synthetic private ' + name;
        inputs.registrationId.value = ''; inputs.authorityConfirmed.checked = true; form.reportValidity = () => true;
        const submitOld = () => { for (const fn of form.events.submit) fn({ preventDefault() {} }); };
        f.client.completeSetup.mockResolvedValueOnce(readOnlySetup);
        submitOld(); await flush();
        expect(f.client.completeSetup).toHaveBeenCalledTimes(1);
        expect(f.root.querySelector('h1').textContent).toBe('Organisation setup saved');
        expect(f.root.querySelector('form')).toBeNull(); expect(f.root.textContent).not.toContain('Synthetic private');
        submitOld(); await flush(); expect(f.client.completeSetup).toHaveBeenCalledTimes(1);
        // A later explicit GET can observe ordinary editable historical state;
        // it must not revive the details cleared by the read-only projection.
        f.client.load.mockResolvedValueOnce(editable);
        f.root.querySelector('button').click(); await flush();
        const restored = Object.fromEntries(f.root.querySelector('form').querySelectorAll('input').map(node => [node.name, node]));
        for (const name of ['organisationName', 'name', 'role', 'address', 'registrationId']) expect(restored[name].value || '').toBe('');
        expect(restored.authorityConfirmed.checked).toBe(false);
        expect(f.client.completeSetup).toHaveBeenCalledTimes(1); expect(f.client.acceptTerms).not.toHaveBeenCalled();
        expect(f.client.resumeAcceptance).not.toHaveBeenCalled(); expect(f.client.createAccount).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});

test('read-only setup replaces cached consent controls and prevents their later reuse', async () => {
    const f = setup(TERMS, externalOptions); await f.view.ready;
    try {
        const consent = f.root.querySelector('input'), accept = f.root.querySelector('button');
        consent.checked = true; for (const fn of consent.events.change) fn();
        f.client.acceptTerms.mockResolvedValueOnce(readOnlySetup); accept.click(); await flush();
        expect(f.root.querySelector('h1').textContent).toBe('Organisation setup saved');
        expect(f.root.querySelector('input')).toBeNull(); expect(f.root.querySelector('form')).toBeNull();
        accept.disabled = false; accept.click(); await flush();
        expect(f.client.acceptTerms).toHaveBeenCalledTimes(1); expect(f.client.resumeAcceptance).not.toHaveBeenCalled();
        expect(f.client.completeSetup).not.toHaveBeenCalled();
    } finally { f.view.dispose(); }
});

test('actual signup transport displays saved read-only setup and rechecks it using GET only', async () => {
    const fetch = jest.fn(async () => new Response(JSON.stringify({ state: readOnlySetup }),
        { headers: { 'content-type': 'application/json' } }));
    const createAccount = jest.fn(), client = createSignupClient({ fetch, createAccount, customerTransport: 'external' });
    const f = setup(undefined, externalOptions, client);
    try {
        await f.view.ready;
        expect(f.root.querySelector('h1').textContent).toBe('Organisation setup saved');
        f.root.querySelector('button').click(); await new Promise(setImmediate); await flush();
        expect(f.root.querySelector('h1').textContent).toBe('Organisation setup saved');
        expect(fetch.mock.calls.map(([path, options]) => [path, options.method])).toEqual([
            ['/api/external-customer-signup/state', 'GET'], ['/api/external-customer-signup/state', 'GET']
        ]);
        expect(f.root.querySelector('form')).toBeNull(); expect(f.root.querySelector('input')).toBeNull();
        expect(createAccount).not.toHaveBeenCalled();
    } finally { f.view.dispose(); client.dispose(); }
});

test('setup text fields show a count near their limit and say when text is cut off', async () => {
    // Round 2: "Your name" silently stopped at 160 characters.
    const f = setup({ status: 'setup_details', email: 'person@example.test' }, { customerTransport: 'external' });
    await f.view.ready;
    try {
        const input = f.root.querySelector('form').querySelectorAll('input').find(node => node.name === 'name');
        const count = f.root.querySelector('[id="' + input.getAttribute('aria-describedby') + '"]');
        expect(count.getAttribute('aria-live')).toBe('polite');
        expect(count.hidden).toBe(true);
        input.value = 'x'.repeat(140); for (const fn of input.events.input) fn();
        expect(count.hidden).toBe(false); expect(count.textContent).toBe('140 of 160 characters.');
        input.value = 'x'.repeat(160); for (const fn of input.events.input) fn();
        expect(count.textContent).toBe('160 of 160 characters. This is the limit, so anything longer is cut off.');
    } finally { f.view.dispose(); }
});

describe('named progress while setup and acceptance run (F1 / D-013)', () => {
    test('saving workspace details says so in a live status while the request runs', async () => {
        const state = { status: 'setup_details', email: retained.email, reservation: { ...savedAccount } };
        const f = setup(state, externalOptions); await f.view.ready;
        let finish; f.client.completeSetup.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        try {
            const form = f.root.querySelector('form');
            const inputs = Object.fromEntries(form.querySelectorAll('input').map(input => [input.name, input]));
            Object.assign(inputs.name, { value: 'Synthetic name' }); Object.assign(inputs.role, { value: 'Owner' });
            Object.assign(inputs.address, { value: 'Synthetic address' }); Object.assign(inputs.registrationId, { value: '' });
            inputs.authorityConfirmed.checked = true; form.reportValidity = () => true;
            for (const submit of form.events.submit) submit({ preventDefault() {} });
            await flush();
            const progress = f.root.querySelector('.signup-progress');
            expect(progress.getAttribute('role')).toBe('status');
            expect(progress.textContent).toBe('Saving your details. This can take up to 20 seconds. Please keep this page open.');
            expect(f.root.getAttribute('aria-busy')).toBe('true');
            finish({ status: 'continue_authentication' }); await flush();
            expect(f.root.textContent).not.toContain('Saving your details.');
        } finally { f.view.dispose(); }
    });

    test('pending acceptance offers help while only the original submission can finish', async () => {
        const f = setup(TERMS); await f.view.ready;
        let finish; f.client.acceptTerms.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const box = f.root.querySelector('input'), submit = f.root.querySelectorAll('button').find(node => node.textContent === 'Accept and continue');
        box.checked = true; for (const fn of box.events.change) fn();
        submit.click(); submit.click(); await flush();
        const progress = f.root.querySelector('.signup-progress');
        expect(progress.getAttribute('role')).toBe('status');
        expect(progress.textContent).toContain('checks whether your acceptance was recorded');
        expect(f.root.querySelector('progress').getAttribute('value')).toBeNull();
        expect(f.document.activeElement.textContent).toBe('Waiting for confirmation');
        expect(f.root.querySelector('a')).toMatchObject({ href: '/account-help.html#setup-wait', target: '_blank', rel: 'noopener noreferrer' });
        expect(f.root.querySelector('button')).toBeNull();
        expect(f.client.acceptTerms).toHaveBeenCalledTimes(1);
        finish({ status: 'continue_to_dashboard', accountType: 'company' }); await flush();
        const opening = f.root.querySelector('.signup-progress');
        expect(opening.getAttribute('role')).toBe('status');
        expect(opening.textContent).toBe('Preparing your dashboard. Please keep this page open.');
        expect(f.root.querySelector('a').getAttribute('href') || f.root.querySelector('a').href).toBe('/dashboard');
        f.view.dispose();
    });

    test('a lost acceptance response asks for help without offering another submission', async () => {
        const f = setup(TERMS, { customerTransport: 'external' });
        try {
            await f.view.ready;
            f.client.acceptTerms.mockRejectedValueOnce(new Error('response lost'));
            f.root.querySelector('input').checked = true;
            const submit = f.root.querySelectorAll('button').find(node => node.textContent === 'Accept and continue');
            submit.click(); await flush();
            expect(f.root.textContent).toContain('We could not confirm your account setup.');
            expect(f.root.textContent).not.toContain('Account setup complete');
            expect(f.root.querySelector('progress')).toBeNull();
            expect(f.root.querySelector('button')).toBeNull();
            submit.click(); await flush();
            expect(f.client.acceptTerms).toHaveBeenCalledTimes(1);
            expect(f.client.resumeAcceptance).not.toHaveBeenCalled();
        } finally { f.view.dispose(); }
    });

    test('other waits keep the general progress message', async () => {
        const f = setup(); await f.view.ready;
        let finish; f.client.createAccount.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        f.root.querySelector('button').click(); await flush();
        expect(f.root.querySelector('.signup-progress').textContent).toBe('Working on it. This can take up to 20 seconds. Please keep this page open.');
        finish(TERMS); await flush(); f.view.dispose();
    });
});

test('10 Dec 2026: the plain schedule shows open, and structured texts render as headings, lists and paragraphs', async () => {
    const scheduleText = 'Your No Fries schedule\n\nOrganisation: Synthetic Ltd\nPrice: free (NZ$0).\n\nFree\n- Cyber security check\n- Report downloads\n';
    const termsText = 'No Fries Dashboard Agreement\nVersion: synthetic\n\n1. The service\nThe dashboard helps you.\n';
    const f = setup({ ...TERMS, termsText, scheduleId: 'schedule-v1', scheduleText, scheduleDigest: 'b'.repeat(64) }); await f.view.ready;
    expect(f.root.querySelector('.signup-glance')).toBeNull();
    const details = f.root.querySelectorAll('details');
    expect(details[0].open).toBe(true); expect(details[1].open).not.toBe(true);
    expect(details[0].querySelectorAll('h3').map(node => node.textContent)).toEqual(['Your No Fries schedule', 'Free']);
    expect(details[0].querySelectorAll('li').map(node => node.textContent)).toEqual(['Cyber security check', 'Report downloads']);
    expect(details[1].querySelectorAll('h3').map(node => node.textContent)).toEqual(['No Fries Dashboard Agreement', '1. The service']);
    expect(details[1].querySelectorAll('p').map(node => node.textContent)).toEqual(['Version: synthetic', 'The dashboard helps you.']);
    f.view.dispose();
});
