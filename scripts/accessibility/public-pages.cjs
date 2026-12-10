'use strict';
// Loopback built pages only. No production requests, submissions or accounts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { chromium } = require('playwright');
const { default: AxeBuilder } = require('@axe-core/playwright');
const root = path.resolve(process.env.NOFRIES_A11Y_ROOT || path.join(__dirname, '../..'));
const dist = path.join(root, 'dist');
const config = JSON.parse(fs.readFileSync(path.join(dist, 'staticwebapp.config.json')));
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const results = [], unexpected = [], failures = [];
const evidence = path.resolve(process.env.NOFRIES_A11Y_RESULTS || '/tmp/nofries-public-accessibility.json');
const sectorPages = ['/for/law-firms', '/for/accountants', '/for/health'];
const adPages = ['/insurance.html', '/supplier-questionnaire.html', '/board.html', '/invoice-scams.html'];
const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') { unexpected.push(req.method + ' ' + url.pathname); res.writeHead(405); return res.end(); }
    if (url.pathname.startsWith('/api/')) {
        res.setHeader('Content-Type', 'application/json');
        if (url.pathname === '/api/organisation-setup/state') {
            res.setHeader('x-nofries-customer-entry', 'legacy');
            return res.end(JSON.stringify({ state: 'start' }));
        }
        // Read-only availability. The form stays off; this is not a submission.
        if (url.pathname === '/api/enquiry') return res.end(JSON.stringify({ available: false, promote: false }));
        if (url.pathname === '/api/pricing/paid') return res.end('{}');
        if (['/api/auth/me', '/api/dashboard/access', '/api/dashboard/session', '/api/customer-auth/session', '/api/external-customer-auth/session'].includes(url.pathname)) {
            res.writeHead(401); return res.end('{}');
        }
        unexpected.push(req.method + ' ' + url.pathname); res.writeHead(404); return res.end('{}');
    }
    // Follow the deployed rewrites (e.g. /try -> /app/try.html) so linked routes are scanned as served.
    const rewrite = config.routes.find(entry => entry.route === url.pathname && typeof entry.rewrite === 'string');
    const relative = rewrite ? rewrite.rewrite.slice(1) : url.pathname === '/' ? 'index.html' : url.pathname === '/login' ? 'login.html' : url.pathname.slice(1);
    const file = path.resolve(dist, relative);
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        unexpected.push(req.method + ' ' + url.pathname); res.writeHead(404); return res.end();
    }
    const route = config.routes.find(entry => entry.route === url.pathname);
    res.setHeader('Content-Security-Policy', route?.headers?.['Content-Security-Policy'] || config.globalHeaders['Content-Security-Policy']);
    res.setHeader('Content-Type', ({ '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' })[path.extname(file)] || 'text/html');
    res.end(fs.readFileSync(file));
});
function contrastInPage(selector) {
    const el = document.querySelector(selector), style = getComputedStyle(el);
    const rgb = s => s.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = a => a.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
    let parent = el, bg;
    while (parent) { bg = getComputedStyle(parent).backgroundColor; if (bg !== 'rgba(0, 0, 0, 0)') break; parent = parent.parentElement; }
    const foreground = lum(rgb(style.color)), background = lum(rgb(bg));
    return { color: style.color, background: bg, ratio: (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) };
}
async function scan(page, selector) {
    const builder = new AxeBuilder({ page }).withTags(tags);
    const r = await (selector ? builder.include(selector) : builder).analyze();
    return { violations: r.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })),
        incomplete: r.incomplete.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })) };
}
async function signupContrast(page) {
    // Probe the real candidate stylesheet, even before #58's error UI lands.
    await page.locator('#create-organisation').evaluate(card => {
        const error = document.createElement('p');
        error.id = 'a11y-signup-error-probe'; error.className = 'signup-field-error';
        error.textContent = 'Enter a valid email address.'; card.append(error);
    });
    const selector = '#a11y-signup-error-probe';
    const candidate = await page.evaluate(contrastInPage, selector);
    const candidateScan = await scan(page, selector);
    // Negative control reproduces #58 error ink + #32 cream. It must be caught;
    // it is never substituted for the unmodified candidate check above.
    await page.locator(selector).evaluate(el => { el.style.color = '#ffb59e'; el.style.backgroundColor = '#f6f2ea'; el.style.fontSize = '14px'; });
    const combined = await page.evaluate(contrastInPage, selector);
    const negative = await scan(page, selector);
    assert.ok(combined.ratio < 4.5 && negative.violations.some(v => v.id === 'color-contrast'), 'Detector must catch the reported combined-palette defect');
    // Positive control: the visual owner's existing dark red token value.
    await page.locator(selector).evaluate(el => { el.style.color = '#a3352a'; });
    const corrected = await page.evaluate(contrastInPage, selector);
    assert.ok(corrected.ratio >= 4.5 && !(await scan(page, selector)).violations.some(v => v.id === 'color-contrast'), 'Detector must accept sufficient contrast');
    await page.locator(selector).evaluate(el => el.remove());
    return { candidate, candidateScan, combined, corrected, negativeDetected: true };
}
async function reportHint(page) {
    const hint = page.locator('#report-description-help');
    if (!await hint.count()) {
        const legacy = await page.locator('#report-description').evaluate(el => {
            const s = getComputedStyle(el, '::placeholder');
            return { color: s.color, background: getComputedStyle(el).backgroundColor, text: el.placeholder };
        });
        return { pass: false, legacy };
    }
    const described = (await page.locator('#report-description').getAttribute('aria-describedby') || '').split(/\s+/);
    const value = await page.evaluate(contrastInPage, '#report-description-help');
    const original = await hint.textContent();
    await page.locator('#report-description').fill('Synthetic example: the page did not finish.');
    const retained = await hint.isVisible() && await hint.textContent() === original;
    await page.locator('#report-description').fill('');
    return { pass: retained && described.includes('report-description-help') && described.includes('report-privacy') && value.ratio >= 4.5,
        retainedWhileTyping: retained, ...value };
}
async function doubleText(page) {
    // Snapshot every computed size first; do not compound inherited sizes.
    const count = await page.evaluate(() => {
        const sizes = [...document.querySelectorAll('body, body *')].map(el => [el, parseFloat(getComputedStyle(el).fontSize)]).filter(([, n]) => Number.isFinite(n));
        sizes.forEach(([el, n]) => { el.style.setProperty('font-size', n * 2 + 'px', 'important'); });
        if (sizes.some(([el, n]) => Math.abs(parseFloat(getComputedStyle(el).fontSize) - n * 2) > .1)) throw new Error('Text did not double');
        return sizes.length;
    });
    assert.ok(count > 20, 'Measured text enlargement, not device scaling');
    return count;
}
async function layout(page) {
    return page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
        overflow: [...document.querySelectorAll('h1,h2,h3,p,label,input,textarea,select,button,a')].filter(el => {
            const r = el.getBoundingClientRect(), s = getComputedStyle(el);
            // Visually hidden status text (1px, clipped) is read by screen readers only, so it is not overflow.
            const visuallyHidden = r.width <= 1 && r.height <= 1 && s.overflow === 'hidden';
            return r.width && r.height && !visuallyHidden && s.visibility !== 'hidden' && !el.matches('.skip-link,.report-skip') &&
                (r.right > innerWidth + 1 || r.left < -1 ||
                    el.scrollWidth > el.clientWidth + 1 && ['hidden', 'clip'].includes(s.overflowX) ||
                    el.scrollHeight > el.clientHeight + 1 && ['hidden', 'clip'].includes(s.overflowY));
        }).map(el => ({ tag: el.tagName, id: el.id, class: el.className, text: el.textContent.trim().slice(0, 55) })) }));
}
async function publicHeader(page, route, width) {
    const header = page.locator('.site-header:has(nav[aria-label="Main navigation"])');
    if (!await header.count()) return null;
    const brand = header.locator('.brand');
    const brandName = await brand.getAttribute('aria-label');
    // The signed-out homepage shows its lockup top left in place of the small brand, at every width.
    const hiddenBrand = route === '/';
    assert.equal(await brand.isVisible(), !hiddenBrand, route + ': header brand visibility');
    assert.equal((await header.ariaSnapshot()).includes(brandName), !hiddenBrand, route + ': accessible header brand');
    const login = header.getByRole('link', { name: 'Log in', exact: true });
    assert.ok(await login.isVisible(), route + ': Log in is visible');
    assert.equal(await login.getAttribute('href'), '/login?intent=login');
    await login.click({ trial: true });
    if (route === '/') {
        assert.ok(await header.locator('.homepage-lockup').isVisible(), 'Homepage lockup is visible in the header');
        assert.ok(await page.locator('.lockup-logo').evaluate(el => el.complete && el.naturalWidth > 0), 'Hero image loaded');
        await page.locator('#dashboardSkipLink').focus();
        await page.keyboard.press('Tab');
        // The small brand is hidden here, so the first header stop is the first visible header link (#670).
        // On phones (700px and narrower) the header keeps Menu and Log in; the page links are in the footer (Joel, 6 Dec 2026).
        // #1519 (Joel, 11 Dec): Menu comes first and jumps to that footer list.
        const phone = width <= 700;
        const menu = header.locator('nav[aria-label="Main navigation"] > a.site-menu');
        assert.equal(await menu.isVisible(), phone, route + ': Menu link shows only on phones at ' + width + 'px');
        if (phone) {
            const box = await menu.boundingBox();
            assert.ok(box.height >= 44 && box.width >= 44, route + ': Menu is a 44px target at ' + width + 'px');
            assert.equal(await menu.getAttribute('href'), '#site-links');
            assert.ok(await page.locator('nav[aria-label="Footer links"]#site-links').count() === 1, route + ': Menu target exists');
        }
        const firstLink = !hiddenBrand ? brand : phone ? menu : header.locator('nav[aria-label="Main navigation"] > a').first();
        if (hiddenBrand) for (const name of ['Home', 'Pricing', 'Managed IT', 'Roadmap', 'Contact']) {
            const link = header.getByRole('link', { name, exact: true });
            if (phone) {
                assert.ok(!await link.isVisible(), route + ': ' + name + ' is hidden from the phone header at ' + width + 'px');
                const footerLink = page.locator('nav[aria-label="Footer links"]').getByRole('link', { name, exact: true }), box = await footerLink.boundingBox();
                assert.ok(await footerLink.isVisible() && box.height >= 44, route + ': ' + name + ' is a visible 44px footer link at ' + width + 'px');
            } else {
                const box = await link.boundingBox();
                assert.ok(await link.isVisible() && box.height >= 44, route + ': ' + name + ' is a visible 44px header link at ' + width + 'px');
            }
        }
        assert.ok(await firstLink.evaluate(el => el === document.activeElement), 'Tab reaches the first visible header link');
        if (hiddenBrand) {
            assert.ok(await brand.evaluate(el => { el.focus(); return el !== document.activeElement; }), 'Hidden brand cannot receive focus');
            const bounds = await login.boundingBox(), headerBounds = await header.boundingBox();
            assert.ok(bounds.width >= 44 && bounds.height >= 44, 'Log in keeps its tap target');
            assert.ok(Math.abs(bounds.x + bounds.width - headerBounds.x - headerBounds.width) < 1, 'Log in remains on the right');
            if (width === 375) {
                await page.locator('#dashboardSkipLink').focus();
                await page.keyboard.press('Enter');
                assert.ok(await page.locator('#main-content').evaluate(el => el === document.activeElement), 'Skip link reaches homepage content');
                await page.keyboard.press('Tab');
                assert.ok(await page.locator('#homepagePrimary').evaluate(el => el === document.activeElement), 'Tab reaches Create account');
                await page.keyboard.press('Tab');
                assert.ok(await page.locator('.homepage-actions a[href="/try"]').evaluate(el => el === document.activeElement), 'Tab reaches Try the demo');
            }
            // The gateway uses the same document for signed-in states, without the public hero.
            await page.locator('#gatewayPublic').evaluate(el => { el.hidden = true; });
            assert.ok(await brand.isVisible(), 'Gateway keeps its home link when the hero is hidden');
            assert.ok((await header.ariaSnapshot()).includes(brandName));
            await brand.focus();
            assert.ok(await brand.evaluate(el => el === document.activeElement));
            await page.locator('#gatewayPublic').evaluate(el => { el.hidden = false; });
        }
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    return { hiddenBrand, loginVisible: true };
}
// Start at the keyboard skip link and reach the primary new pricing journey
// through real Tab events, not element.focus() on the destination itself.
async function pricingKeyboard(page, route) {
    const href = route === '/pricing' ? '/contact.html?service=managed_it_full' : '/pricing#pricing-managed-it';
    await page.locator('a.skip-link').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator(':focus').getAttribute('id'), 'main-content', route + ': keyboard skip link');
    const target = page.locator('main a:visible');
    for (let step = 0; step < await target.count(); step++) {
        await page.keyboard.press('Tab');
        const focusedHref = await page.locator(':focus').getAttribute('href');
        if (!focusedHref) continue;
        const focused = new URL(focusedHref, page.url());
        const path = focused.pathname === '/pricing' ? focused.pathname + focused.hash : focused.pathname + focused.search;
        if (path === href) return true;
    }
    assert.fail(route + ': keyboard could not reach ' + href);
}
async function adLinks(page, base, route) {
    const query = '?utm_source=meta&utm_medium=paid_social&utm_campaign=review&utm_content=phone%20preview&utm_term=NZ%26SMB&fbclid=ignored';
    await page.goto(base + route + query);
    await page.evaluate(() => document.fonts.ready);
    const links = await page.locator('a[href]').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')));
    let checked = 0;
    for (const href of links) {
        if (href.startsWith('#')) { assert.equal(await page.locator(href).count(), 1); continue; }
        const url = new URL(href, base);
        // Primary-source figures link out to the NCSC publication: no campaign tags are forwarded there.
        if (url.origin === 'https://www.ncsc.govt.nz') {
            assert.equal([...url.searchParams.keys()].length, 0, href);
            assert.equal(await page.locator(`a[href="${href}"]`).first().getAttribute('rel'), 'noopener');
            continue;
        }
        for (const [key, value] of new URLSearchParams(query)) if (key.startsWith('utm_')) assert.equal(url.searchParams.get(key), value);
        assert.equal(url.origin, base);
        assert.equal(url.searchParams.has('fbclid'), false);
        if (url.pathname === '/login') assert.ok(['create', 'login'].includes(url.searchParams.get('intent')));
        assert.equal((await page.request.get(url.href)).status(), 200, href);
        checked++;
    }
    const offer = new URL(await page.locator('.ad-contact').getAttribute('href'), base);
    assert.equal(offer.pathname, '/pricing');
    assert.equal(offer.hash, '#pricing-managed-it');
    const primary = new URL(await page.locator('.ad-landing .button').getAttribute('href'), base);
    assert.equal(primary.pathname, '/login');
    assert.equal(primary.searchParams.get('intent'), 'create');
    await page.locator('.ad-landing .button').click({ trial: true });
    assert.deepEqual(await page.context().cookies(), []);
    assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    if (route === '/insurance.html') {
        await page.goto(offer.href);
        const enquiry = page.locator('[aria-labelledby="pricing-managed-it"] a[href="/contact.html?service=managed_it_full"]');
        await enquiry.click();
        await page.waitForFunction(() => document.getElementById('contact-message')?.value.includes('Managed IT Fully managed'));
        assert.equal(await page.evaluate(() => window.enquiryCampaign()), 'meta/paid_social/review');
        await page.evaluate(() => window.clearEnquiryCampaign());
        await page.goto(base + route + query);
    }
    if (process.env.NOFRIES_AD_SCREENSHOTS) {
        fs.mkdirSync(process.env.NOFRIES_AD_SCREENSHOTS, { recursive: true });
        await page.screenshot({ path: path.join(process.env.NOFRIES_AD_SCREENSHOTS, route.slice(1, -5) + '-375.png'), fullPage: true });
    }
    return { checked, utms: true, storageEmpty: true };
}
(async () => {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    let browser;
    try {
        browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
        console.log('Chromium ' + browser.version());
        const routes = ['/', '/login', '/managed-it.html', '/privacy.html', '/terms.html', '/changelog.html', '/roadmap.html', '/pricing', '/sample-result.html', '/fictional-iso-example.html', '/report.html', '/try', ...adPages, ...sectorPages];
        if (fs.existsSync(path.join(dist, 'contact.html'))) routes.push('/contact.html');
        else console.log('Contact form absent: deferred to #42/#43, not a passing contact-form check.');
        routes.push('/fictional-nist-example.html');
        for (const route of routes) for (const width of sectorPages.includes(route) ? [1280, 390, 375] : route === '/' ? [1280, 701, 700, 390, 375, 320] : adPages.includes(route) || ['/pricing', '/managed-it.html'].includes(route) ? [1280, 375, 320] : [1280, 320]) for (const scale of [1, 2]) {
            const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
            try {
                const page = await context.newPage(); page.setDefaultTimeout(5000);
                page.on('pageerror', error => unexpected.push(route + ': ' + error.message));
                await page.route('**/*', r => {
                    if (new URL(r.request().url()).origin === base && r.request().method() === 'GET') return r.continue();
                    unexpected.push(r.request().method() + ' ' + new URL(r.request().url()).pathname); return r.abort();
                });
                await page.goto(base + route);
                await page.locator('h1').first().waitFor();
                if (route === '/login') await page.locator('#organisation-email').waitFor();
                const header = await publicHeader(page, route, width);
                const links = adPages.includes(route) && width === 375 && scale === 1 ? await adLinks(page, base, route) : null;
                const doubled = scale === 2 ? await doubleText(page) : 0;
                const keyboard = width === 375 && (sectorPages.includes(route) || adPages.includes(route) || ['/pricing', '/managed-it.html'].includes(route))
                    ? await pricingKeyboard(page, route) : null;
                const pageState = { axe: await scan(page), layout: await layout(page) };
                const probe = route === '/login' ? await signupContrast(page) : null;
                const hint = route === '/report.html' ? await reportHint(page) : null;
                const entry = { route, width, scale, doubled, page: pageState, header, probe, hint, links, keyboard };
                if (probe && (probe.candidate.ratio < 4.5 || probe.candidateScan.violations.length)) failures.push({ route, width, scale, state: 'signup-error-contrast' });
                if (hint && !hint.pass) failures.push({ route, width, scale, state: 'persistent-report-hint' });
                results.push(entry);
                console.log(JSON.stringify(entry));
                for (const [state, observation] of Object.entries({ page: pageState })) {
                    if (observation.axe.violations.length || observation.layout.scrollWidth > width + 1 || observation.layout.overflow.length) failures.push({ route, width, scale, state });
                }
            } finally { await context.close(); }
        }
        // A direct home visit can reach contact by keyboard before and after availability.
        const contactContext = await browser.newContext({ viewport: { width: 375, height: 900 } });
        try {
            const page = await contactContext.newPage(); page.setDefaultTimeout(5000);
            for (const promoted of [false, true]) {
                await page.route(base + '/api/enquiry', route => route.fulfill({ json: { available: promoted, promote: promoted } }));
                await page.goto(base);
                // "Talk to No Fries" is a plain link to the enquiry form whatever the availability read says.
                const href = '/contact.html';
                const contact = page.getByRole('link', { name: 'Talk to No Fries', exact: true });
                await page.waitForFunction(target => document.querySelector('#homepageEnquiry a').getAttribute('href') === target, href);
                await page.locator('#dashboardSkipLink').focus();
                for (let i = 0; i < 18 && !await contact.evaluate(el => el === document.activeElement); i++) await page.keyboard.press('Tab');
                assert.ok(await contact.evaluate(el => el === document.activeElement), '375px homepage contact is keyboard reachable');
                assert.equal(await contact.getAttribute('href'), href);
                assert.equal((await page.request.get(base + href)).status(), 200);
                await page.unroute(base + '/api/enquiry');
            }
        } finally { await contactContext.close(); }
        await require('./launch-offer.cjs')(browser, base);
        assert.deepEqual(unexpected, [], 'Unexpected network request or page error');
        assert.deepEqual(failures, [], 'Public accessibility failures');
    } finally {
        const summary = { cases: results.length, failures, unexpected };
        fs.writeFileSync(evidence, JSON.stringify({ summary, results }, null, 2));
        console.log(JSON.stringify({ ...summary, evidence }));
        if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '## Public accessibility\n' +
            `${results.length} cases (1280/320 CSS pixels, plus homepage 375/390/700/701px × 100/200% measured text).\n\n` +
            '| Page | Width | Text | Failing state |\n| --- | ---: | ---: | --- |\n' +
            failures.map(f => `| ${f.route} | ${f.width} | ${f.scale * 100}% | ${f.state} |`).join('\n') + '\n');
        if (browser) await browser.close();
        server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
