window.mountEnquiryForm = async function (root, prefill) {
    const field = id => root.getElementById ? root.getElementById(id) : root.querySelector('#' + id);
    const current = () => !prefill || prefill.current();

    const form = field('contact-form');
    const status = field('contact-status');
    const send = field('contact-send');
    const summary = field('contact-errors');
    const FALLBACK = 'Please email hello@nofries.nz instead.';
    const checks = {
        'contact-name': function (value) { return value.trim() ? '' : 'Enter your name.'; },
        'contact-email': function (value) {
            const email = value.trim();
            return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? '' : 'Enter a valid email address.';
        },
        'contact-message': function (value) {
            return value.trim().length >= 10 ? '' : 'Tell us how we can help, in at least 10 characters.';
        }
    };

    function describedBy(input, errorId, invalid) {
        const help = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (value) {
            return value && value !== errorId;
        });
        if (invalid) help.unshift(errorId);
        if (help.length) input.setAttribute('aria-describedby', help.join(' '));
        else input.removeAttribute('aria-describedby');
    }

    function showFieldError(id, message) {
        const input = field(id);
        const error = field(id + '-error');
        if (!input || !error) return;
        error.textContent = message || '';
        error.hidden = !message;
        if (message) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
        describedBy(input, id + '-error', !!message);
    }

    function validateFields() {
        const problems = [];
        Object.keys(checks).forEach(function (id) {
            const input = field(id);
            const message = input ? checks[id](input.value || '') : 'Check this field.';
            showFieldError(id, message);
            if (message) problems.push({ id: id, message: message });
        });
        if (!summary) return problems;
        summary.replaceChildren();
        summary.hidden = problems.length === 0;
        if (!problems.length) return problems;
        const title = document.createElement('p');
        title.textContent = 'Please check these details:';
        const list = document.createElement('ul');
        problems.forEach(function (problem) {
            const item = document.createElement('li');
            const link = document.createElement('a');
            link.href = '#' + problem.id;
            link.textContent = problem.message;
            link.addEventListener('click', function (event) {
                event.preventDefault();
                const input = field(problem.id);
                if (input) input.focus();
            });
            item.append(link);
            list.append(item);
        });
        summary.append(title, list);
        return problems;
    }

    if (!prefill && typeof window.enquiryCampaign === 'function' && window.enquiryCampaign()) {
        field('contact-heading').textContent = 'Managed IT';
        field('contact-intro').textContent = 'Tell us what you’d like help with below.';
        const pricingLink = field('contact-service-pricing');
        if (pricingLink) pricingLink.hidden = false;
    }

    // Arriving from a dashboard service card: start the message with that service.
    // The visitor can edit or clear it, and nothing is sent until they send the form.
    const topic = !prefill && typeof window.enquiryTopic === 'function' ? window.enquiryTopic() : '';
    const messageField = field('contact-message');
    if (prefill && current()) {
        if (!messageField.value) messageField.value = 'I would like to ask about ' + prefill.framework + '.';
        const organisation = field('contact-organisation');
        if (!organisation.value) organisation.value = prefill.organisation;
    } else if (topic && messageField && !messageField.value) {
        messageField.value = 'I would like to talk about this service: ' + topic + '.\n\n';
    }

    let available = false;
    let checking;
    let submitting = false;

    form.addEventListener('submit', async function (event) {
        event.preventDefault();
        // Take the guard before any await so a second click cannot send a second enquiry.
        if (submitting || !current()) {
            return;
        }
        submitting = true;
        send.disabled = true;
        try {
            if (checking) {
                status.textContent = 'One moment…';
                await checking;
            }
            if (!current()) return;
            if (!available) {
                status.textContent = 'The enquiry form is not available right now. ' + FALLBACK;
                return;
            }
            const problems = validateFields();
            if (problems.length) {
                status.textContent = '';
                const first = field(problems[0].id);
                if (first) first.focus();
                return;
            }
            const data = new FormData(form);
            const body = {};
            ['name', 'email', 'organisation', 'message', 'website'].forEach(function (field) {
                body[field] = String(data.get(field) || '');
            });
            const campaign = !prefill && typeof window.enquiryCampaign === 'function' ? window.enquiryCampaign() : '';
            if (campaign) body.campaign = campaign;

            status.textContent = 'Sending…';
            try {
                const response = await fetch('/api/enquiry', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                    body: JSON.stringify(body)
                });
                const payload = await response.json().catch(function () { return {}; });
                if (!response.ok) {
                    status.textContent = (payload && payload.error) || ('Your enquiry could not be sent. ' + FALLBACK);
                    return;
                }
                if (!payload || payload.received !== true) {
                    status.textContent = 'We could not confirm your enquiry was sent. ' + FALLBACK;
                    return;
                }
                form.reset();
                if (!prefill && typeof window.clearEnquiryCampaign === 'function') window.clearEnquiryCampaign();
                const paidAccess = prefill?.framework || (topic && new URLSearchParams(window.location.search).get('service') === 'framework_readiness');
                status.textContent = paidAccess
                    ? "Thanks. We'll confirm your request by email. If you go ahead, we'll send an invoice and switch access on after payment is confirmed."
                    : 'Thanks — your enquiry has been sent. We will reply by email.';
                if (!prefill && window.plausible) {
                    window.plausible('Enquiry Sent');
                }
            } catch (error) {
                status.textContent = 'We could not confirm your enquiry was sent. ' + FALLBACK;
            }
        } finally {
            submitting = false;
            send.disabled = !available;
        }
    });
    // The handler is attached, so the button can be used while availability is checked.
    send.disabled = false;
    checking = (async function () {
        // #788: one slow or failed read (a deploy, a flaky phone connection) should
        // not mark the channel as broken. Check up to three times, about 1.5 s apart.
        const pause = function () {
            return new Promise(function (resolve) {
                if (typeof window.setTimeout === 'function') window.setTimeout(resolve, 1500); else resolve();
            });
        };
        for (let attempt = 0; attempt < 3 && !available; attempt += 1) {
            if (attempt) await pause();
            try {
                available = (await window.enquiryAvailability()).available === true;
            } catch (_) { /* Missing client script also fails closed. */ }
        }
    }());
    await checking;
    checking = null;
    if (!submitting) send.disabled = !available;
    if (!available && !submitting) {
        status.textContent = 'The enquiry form is not available right now. ' + FALLBACK;
        // Say so above the fields too, so nobody writes a message they cannot send.
        const notice = field('contact-unavailable');
        if (notice) notice.hidden = false;
    }
};
if (document.body && document.body.dataset.page === 'contact') window.mountEnquiryForm(document);
