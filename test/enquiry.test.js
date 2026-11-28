'use strict';

const { createEnquiryService, validateEnquiry, EnquiryError } = require('../api/shared/enquiry');
const { createEnquiryFunction } = require('../api/enquiry');
const { resetAbuseProtectionForTests } = require('../api/shared/abuseProtection');

const VALID = Object.freeze({
    name: 'Aroha Smith',
    email: 'Aroha@Example.co.nz',
    organisation: 'Harbourview Logistics',
    message: 'We need a cyber gap assessment before our insurance renewal.'
});
const ENV = Object.freeze({ RESEND_API_KEY: 'test-key', NOFRIES_ENQUIRY_EMAIL_FROM: 'No Fries <web@example.invalid>' });

function stubFetch(ok = true) {
    const calls = [];
    const fetchImpl = jest.fn(async (url, options) => {
        calls.push({ url, options, body: JSON.parse(options.body) });
        return { ok, status: ok ? 200 : 500 };
    });
    return { calls, fetchImpl };
}

describe('enquiry validation', () => {
    test('normalises a valid enquiry', () => {
        expect(validateEnquiry(VALID)).toEqual({
            name: 'Aroha Smith',
            email: 'aroha@example.co.nz',
            organisation: 'Harbourview Logistics',
            message: VALID.message,
            campaign: null
        });
    });

    test.each([
        ['meta/paid/nov-launch', 'meta / paid / nov-launch'],
        ['META/paid/', 'meta / paid'],
        ['meta//', 'meta']
    ])('keeps a well-formed campaign tag %s', (tag, shown) => {
        expect(validateEnquiry({ ...VALID, campaign: tag }).campaign).toBe(shown);
    });

    test.each(['meta', '/paid/x', 'meta/paid/<script>', 'a/b/c/d', 'x'.repeat(41) + '//', 'meta paid/x/y'])(
        'drops a malformed campaign tag %p instead of rejecting the enquiry', (tag) => {
            expect(validateEnquiry({ ...VALID, campaign: tag }).campaign).toBeNull();
        });

    test.each([
        ['missing name', { name: '' }],
        ['long name', { name: 'x'.repeat(121) }],
        ['bad email', { email: 'not-an-email' }],
        ['header injection in email', { email: 'a@example.com\nBcc: b@example.com' }],
        ['long organisation', { organisation: 'x'.repeat(161) }],
        ['short message', { message: 'hi' }],
        ['long message', { message: 'x'.repeat(4001) }]
    ])('rejects %s', (_label, override) => {
        expect(() => validateEnquiry({ ...VALID, ...override })).toThrow(EnquiryError);
    });

    test('flattens control characters out of single-line fields', () => {
        expect(validateEnquiry({ ...VALID, name: 'Aroha\r\nSubject: spam' }).name).toBe('Aroha Subject: spam');
    });
});

describe('enquiry delivery', () => {
    test('emails the owner as plain text with the sender as reply-to', async () => {
        const { calls, fetchImpl } = stubFetch();
        const service = createEnquiryService({ env: ENV, rateLimiter: { reserve: async () => ({ allowed: true }) }, fetchImpl, now: () => new Date('2026-11-02T00:00:00Z') });
        await expect(service.submitEnquiry(VALID)).resolves.toEqual({ received: true });
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('https://api.resend.com/emails');
        expect(calls[0].options.headers.Authorization).toBe('Bearer test-key');
        expect(calls[0].body).toMatchObject({
            from: ENV.NOFRIES_ENQUIRY_EMAIL_FROM,
            to: ['hello@nofries.nz'],
            reply_to: 'aroha@example.co.nz',
            subject: 'Website enquiry from Aroha Smith'
        });
        expect(calls[0].body.html).toBeUndefined();
        expect(calls[0].body.text).toContain('Organisation: Harbourview Logistics');
        expect(calls[0].body.text).not.toContain('Campaign:');
        expect(calls[0].body.text).toContain(VALID.message);
    });

    test('honours a configured recipient', async () => {
        const { calls, fetchImpl } = stubFetch();
        await createEnquiryService({ env: { ...ENV, NOFRIES_ENQUIRY_TO: 'sales@example.invalid' }, rateLimiter: { reserve: async () => ({ allowed: true }) }, fetchImpl }).submitEnquiry(VALID);
        expect(calls[0].body.to).toEqual(['sales@example.invalid']);
    });

    test('a filled honeypot reports success without sending', async () => {
        const { fetchImpl } = stubFetch();
        const service = createEnquiryService({ env: ENV, rateLimiter: { reserve: async () => ({ allowed: true }) }, fetchImpl });
        await expect(service.submitEnquiry({ ...VALID, website: 'https://spam.example' })).resolves.toEqual({ received: true });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    test('unconfigured delivery is unavailable and sends nothing', async () => {
        const { fetchImpl } = stubFetch();
        const service = createEnquiryService({ env: {}, fetchImpl });
        await expect(service.submitEnquiry(VALID)).rejects.toMatchObject({ code: 'enquiry_unavailable', status: 503 });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    test('a provider failure is reported without detail', async () => {
        const { fetchImpl } = stubFetch(false);
        const service = createEnquiryService({ env: ENV, rateLimiter: { reserve: async () => ({ allowed: true }) }, fetchImpl });
        await expect(service.submitEnquiry(VALID)).rejects.toMatchObject({ code: 'enquiry_send_failed', status: 502 });
    });
});

describe('enquiry function', () => {
    beforeEach(() => resetAbuseProtectionForTests());

    function request(body, headers = {}) {
        return { method: 'POST', headers: { 'sec-fetch-site': 'same-origin', 'x-forwarded-for': '192.0.2.80', ...headers }, body };
    }

    test('accepts a same-origin enquiry', async () => {
        const service = { submitEnquiry: jest.fn(async () => ({ received: true })) };
        const context = { log: { error: jest.fn(), warn: jest.fn() } };
        await createEnquiryFunction(service)(context, request(VALID));
        expect(context.res.status).toBe(200);
        expect(context.res.body).toEqual({ received: true });
        expect(service.submitEnquiry).toHaveBeenCalledWith(VALID);
    });

    test('rejects cross-site posts before sending', async () => {
        const service = { submitEnquiry: jest.fn() };
        const context = {};
        await createEnquiryFunction(service)(context, request(VALID, { 'sec-fetch-site': 'cross-site' }));
        expect(context.res.status).toBe(403);
        expect(service.submitEnquiry).not.toHaveBeenCalled();
    });

    test('rate limits repeated enquiries from one client', async () => {
        const service = { submitEnquiry: jest.fn(async () => ({ received: true })) };
        const handler = createEnquiryFunction(service);
        const statuses = [];
        for (let i = 0; i < 6; i += 1) {
            const context = {};
            await handler(context, request(VALID));
            statuses.push(context.res.status);
        }
        expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
        expect(service.submitEnquiry).toHaveBeenCalledTimes(5);
    });

    test('returns the public message for validation errors', async () => {
        const service = createEnquiryService({ env: ENV, fetchImpl: jest.fn() });
        const context = {};
        await createEnquiryFunction(service)(context, request({ ...VALID, email: 'nope' }));
        expect(context.res.status).toBe(400);
        expect(context.res.body).toEqual({ error: 'Please enter a valid email address.', code: 'invalid_enquiry' });
    });
});

describe('contact form progressive enhancement', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const html = fs.readFileSync(path.join(__dirname, '../contact.html'), 'utf8');
    const script = fs.readFileSync(path.join(__dirname, '../js/contact.js'), 'utf8');

    test('without JavaScript, submission stays disabled and native submission uses POST', () => {
        expect(html).toMatch(/<form\b[^>]*id="contact-form"[^>]*method="post"/);
        expect(html).toMatch(/<button\b[^>]*id="contact-send"[^>]*type="submit"[^>]*\bdisabled/);
        expect(html).toMatch(/<noscript>[\s\S]*mailto:hello@nofries.nz[\s\S]*<\/noscript>/);
        expect((html.match(/class="field-required">\(required\)/g) || []).length).toBe(3);
        expect(html).toMatch(/id="contact-errors"[^>]*role="alert"/);
        expect(html).toMatch(/id="contact-name-error"/);
        expect(html).toMatch(/id="contact-email-error"/);
        expect(html).toMatch(/id="contact-message-error"/);
    });

    test('the website honeypot stays submittable but hidden from assistive tech, keyboard and page text', () => {
        const trap = html.match(/<div class="visually-hidden" aria-hidden="true" inert>\s*(<input\b[^>]*>)\s*<\/div>/);
        expect(trap).not.toBeNull();
        expect(trap[1]).toMatch(/name="website"/);
        expect(trap[1]).toMatch(/tabindex="-1"/);
        expect(trap[1]).toMatch(/autocomplete="off"/);
        expect(trap[1]).not.toMatch(/\bdisabled\b/);
        const visibleText = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ');
        expect(visibleText).not.toMatch(/\bWebsite\b/);
        expect(script).toContain("'website'");
    });

    test('contact home link names the No Fries home page it opens and fields use cream paper', () => {
        expect(html).toMatch(/<a class="brand" href="\/" aria-label="No Fries Dashboard home">/);
        expect(html).toMatch(/<strong>No Fries<\/strong> <span>Dashboard<\/span>/);
        expect(html).not.toMatch(/aria-label="No Fries Managed IT home"/);
        const css = fs.readFileSync(path.join(__dirname, '../style.css'), 'utf8');
        const fields = css.match(/\.contact-form input, \.contact-form textarea \{[^}]+\}/);
        expect(fields).not.toBeNull();
        expect(fields[0]).toContain('color: var(--ink)');
        expect(fields[0]).toContain('background: var(--paper)');
        expect(fields[0]).not.toContain('#0a1312');
    });

    function browser(attachFails = false, response, availability = async () => ({ available: true })) {
        const send = { disabled: true };
        const status = { textContent: '' };
        const notice = { hidden: true };
        const values = { ...VALID, website: '' };
        const fetchImpl = jest.fn(async () => response);
        const plausible = jest.fn();
        let submit;
        const form = {
            reportValidity: jest.fn(() => false),
            reset: jest.fn(() => Object.keys(values).forEach(field => { values[field] = ''; })),
            addEventListener(type, handler) {
                expect(send.disabled).toBe(true);
                if (attachFails) throw new Error('Handler unavailable');
                if (type === 'submit') submit = handler;
            }
        };
        function field(id, valueKey) {
            const input = {
                described: id === 'contact-message' ? 'contact-message-help' : '',
                get value() { return values[valueKey]; },
                set value(next) { values[valueKey] = next; },
                getAttribute: name => name === 'aria-describedby' ? input.described : name === 'aria-invalid' ? input.invalid || null : null,
                setAttribute(name, value) { if (name === 'aria-describedby') input.described = value; if (name === 'aria-invalid') input.invalid = value; },
                removeAttribute(name) { if (name === 'aria-describedby') input.described = ''; if (name === 'aria-invalid') input.invalid = ''; },
                focus() { document.activeElement = input; }
            };
            const error = { textContent: '', hidden: true };
            return { input, error };
        }
        const name = field('contact-name', 'name');
        const email = field('contact-email', 'email');
        const message = field('contact-message', 'message');
        const summary = { hidden: true, children: [], replaceChildren() { summary.children = []; }, append(...nodes) { summary.children.push(...nodes); } };
        const document = {
            activeElement: null,
            body: { dataset: { page: 'contact' } },
            createElement(tag) {
                const node = { tag, textContent: '', children: [], href: '', append(...items) { node.children.push(...items); },
                    addEventListener(type, callback) { node['on' + type] = callback; } };
                return node;
            },
            getElementById: id => ({
                'contact-form': form, 'contact-send': send, 'contact-status': status, 'contact-unavailable': notice,
                'contact-errors': summary, 'contact-name': name.input, 'contact-name-error': name.error,
                'contact-email': email.input, 'contact-email-error': email.error,
                'contact-message': message.input, 'contact-message-error': message.error
            })[id]
        };
        class FormData {
            constructor(target) { expect(target).toBe(form); }
            get(field) { return values[field]; }
        }
        return {
            send, status, notice, form, values, fetchImpl, plausible, document,
            run: () => vm.runInNewContext(script, { document, FormData, fetch: fetchImpl, window: { plausible, enquiryAvailability: availability } }),
            submit: () => submit
        };
    }

    test.each(['unconfigured', 'unreachable', 'missing client'])('keeps the form disabled and offers email when %s', async mode => {
        const availability = mode === 'unconfigured' ? async () => ({ available: false }) :
            mode === 'unreachable' ? async () => { throw Error('unavailable'); } : null;
        const page = browser(false, undefined, availability);
        await page.run();
        expect(page.send.disabled).toBe(true);
        expect(page.status.textContent).toContain('Please email hello@nofries.nz');
        expect(page.notice.hidden).toBe(false);
        const event = { preventDefault: jest.fn() };
        await page.submit()(event);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);
        expect(page.fetchImpl).not.toHaveBeenCalled();
        expect(page.form.reset).not.toHaveBeenCalled();
    });

    test('retries a failed availability read before saying the form is unavailable (#788)', async () => {
        let calls = 0;
        const flaky = jest.fn(async () => { calls += 1; if (calls === 1) throw Error('unavailable'); return { available: true }; });
        const page = browser(false, undefined, flaky);
        await page.run();
        expect(flaky).toHaveBeenCalledTimes(2);
        expect(page.send.disabled).toBe(false);
        expect(page.notice.hidden).toBe(true);
        const down = jest.fn(async () => ({ available: false }));
        const closed = browser(false, undefined, down);
        await closed.run();
        expect(down).toHaveBeenCalledTimes(3);
        expect(closed.send.disabled).toBe(true);
    });

    test('enables submission only after attaching a handler that cancels native navigation', async () => {
        const page = browser();
        await page.run();
        expect(page.notice.hidden).toBe(true);
        expect(page.send.disabled).toBe(false);
        const event = { preventDefault: jest.fn() };
        await page.submit()(event);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);
    });

    test('a second submit while availability is still being checked does not send a second enquiry', async () => {
        let resolveAvailability;
        const pending = new Promise(resolve => { resolveAvailability = resolve; });
        const response = { ok: true, json: async () => ({ received: true }) };
        const page = browser(false, response, () => pending);
        page.form.reportValidity.mockImplementation(() => true);
        const running = page.run();
        expect(page.send.disabled).toBe(false);
        const first = page.submit()({ preventDefault: jest.fn() });
        expect(page.send.disabled).toBe(true);
        const second = page.submit()({ preventDefault: jest.fn() });
        resolveAvailability({ available: true });
        await Promise.all([running, first, second]);
        expect(page.fetchImpl).toHaveBeenCalledTimes(1);
        expect(page.send.disabled).toBe(false);
        expect(page.status.textContent).toContain('your enquiry has been sent');
    });

    test('leaves submission disabled when handler attachment fails', async () => {
        const page = browser(true);
        await expect(page.run()).rejects.toThrow('Handler unavailable');
        expect(page.send.disabled).toBe(true);
    });

    test('cancels native navigation and shows persistent errors before a send', async () => {
        const page = browser();
        const event = { preventDefault: jest.fn() };
        page.values.name = '';
        page.values.email = 'not-an-email';
        page.values.message = 'short';
        await page.run();
        await page.submit()(event);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);
        expect(page.fetchImpl).not.toHaveBeenCalled();
        expect(page.form.reset).not.toHaveBeenCalled();
        expect(page.document.getElementById('contact-name-error').textContent).toBe('Enter your name.');
        expect(page.document.getElementById('contact-email-error').textContent).toBe('Enter a valid email address.');
        expect(page.document.getElementById('contact-message-error').textContent).toContain('at least 10 characters');
        expect(page.document.getElementById('contact-name').getAttribute('aria-invalid')).toBe('true');
        expect(page.document.getElementById('contact-message').getAttribute('aria-describedby')).toContain('contact-message-error');
        expect(page.document.getElementById('contact-errors').hidden).toBe(false);
        expect(page.document.activeElement).toBe(page.document.getElementById('contact-name'));
        const [, list] = page.document.getElementById('contact-errors').children;
        const emailLink = list.children[1].children[0];
        expect(emailLink.href).toBe('#contact-email');
        emailLink.onclick(event);
        expect(event.preventDefault).toHaveBeenCalledTimes(2);
        expect(page.document.activeElement).toBe(page.document.getElementById('contact-email'));
        expect(page.fetchImpl).not.toHaveBeenCalled();
    });

    test('no submit control can override the POST fallback with GET', () => {
        const form = html.match(/<form\b[^>]*id="contact-form"[\s\S]*?<\/form>/)[0];
        expect(form).not.toMatch(/\bformmethod\s*=/i);
        expect(form).not.toMatch(/\bformaction\s*=/i);
    });

    test.each([
        ['HTML instead of JSON', '<!doctype html><title>Contact</title>'],
        ['malformed JSON', '{"received":'],
        ['empty body', ''],
        ['null JSON', 'null'],
        ['missing confirmation', '{}'],
        ['false confirmation', '{"received":false}'],
        ['string confirmation', '{"received":"true"}'],
        ['numeric confirmation', '{"received":1}']
    ])('retains the enquiry and reports uncertainty for HTTP 200 with %s', async (_label, body) => {
        const page = browser(false, new Response(body, { status: 200 }));
        await page.run();
        page.form.reportValidity.mockReturnValue(true);
        await page.submit()({ preventDefault: jest.fn() });
        expect(page.status.textContent).toBe('We could not confirm your enquiry was sent. Please email hello@nofries.nz instead.');
        expect(page.form.reset).not.toHaveBeenCalled();
        expect(page.values).toEqual({ ...VALID, website: '' });
        expect(page.plausible).not.toHaveBeenCalled();
        expect(page.send.disabled).toBe(false);
    });

    test('clears the enquiry and reports success only after the API confirms receipt', async () => {
        const page = browser(false, Response.json({ received: true }));
        await page.run();
        page.form.reportValidity.mockReturnValue(true);
        await page.submit()({ preventDefault: jest.fn() });
        expect(page.fetchImpl).toHaveBeenCalledTimes(1);
        expect(page.fetchImpl).toHaveBeenCalledWith('/api/enquiry', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ ...VALID, website: '' })
        });
        expect(page.form.reset).toHaveBeenCalledTimes(1);
        expect(Object.values(page.values).every(value => value === '')).toBe(true);
        expect(page.status.textContent).toBe('Thanks — your enquiry has been sent. We will reply by email.');
        expect(page.plausible).toHaveBeenCalledTimes(1);
        expect(page.plausible).toHaveBeenCalledWith('Enquiry Sent');
        expect(page.send.disabled).toBe(false);
    });

    test.each([429, 503])('retains the enquiry and shows HTTP %s errors even when the response claims receipt', async (status) => {
        const error = 'The enquiry form is not available right now. Please email hello@nofries.nz.';
        const page = browser(false, Response.json({ received: true, error }, { status }));
        await page.run();
        page.form.reportValidity.mockReturnValue(true);
        await page.submit()({ preventDefault: jest.fn() });
        expect(page.status.textContent).toBe(error);
        expect(page.form.reset).not.toHaveBeenCalled();
        expect(page.values).toEqual({ ...VALID, website: '' });
        expect(page.plausible).not.toHaveBeenCalled();
        expect(page.send.disabled).toBe(false);
    });

    test('retains the enquiry and reports uncertainty after a network failure', async () => {
        const page = browser();
        page.fetchImpl.mockRejectedValue(new Error('Network unavailable'));
        await page.run();
        page.form.reportValidity.mockReturnValue(true);
        await page.submit()({ preventDefault: jest.fn() });
        expect(page.status.textContent).toBe('We could not confirm your enquiry was sent. Please email hello@nofries.nz instead.');
        expect(page.form.reset).not.toHaveBeenCalled();
        expect(page.values).toEqual({ ...VALID, website: '' });
        expect(page.plausible).not.toHaveBeenCalled();
        expect(page.send.disabled).toBe(false);
    });
});

test('includes the campaign line in the email when the enquiry carries a tag', async () => {
    const { calls, fetchImpl } = stubFetch();
    await createEnquiryService({ env: ENV, rateLimiter: { reserve: async () => ({ allowed: true }) }, fetchImpl })
        .submitEnquiry({ ...VALID, campaign: 'meta/paid/nov-launch' });
    expect(calls[0].body.text).toContain('Organisation: Harbourview Logistics\nCampaign: meta / paid / nov-launch\n');
});
