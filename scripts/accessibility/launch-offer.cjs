'use strict';
const assert = require('node:assert/strict');

// Exercise the public visitor's route. Only read local pages; never send an enquiry.
module.exports = async function checkLaunchOffer(browser, base) {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    try {
        const page = await context.newPage();
        await page.route('**/*', route => new URL(route.request().url()).origin === base &&
            route.request().method() === 'GET' ? route.continue() : route.abort());
        // The homepage no longer links to the offer (#951); the pricing page still does.
        await page.goto(base + '/');
        assert.equal(await page.getByRole('link', { name: 'Special Launch Offer' }).count(), 0);
        await page.goto(base + '/pricing.html');
        const link = page.getByRole('link', { name: 'See the offer' });
        await link.focus(); await page.keyboard.press('Enter');
        await page.waitForURL(base + '/offer');
        await page.getByRole('heading', { level: 1 }).waitFor();
        assert.equal(await page.locator('.ad-price').innerText(), 'NZ$30.04 + GST per computer per month');
        assert.ok(await page.getByText(/NZ\$100 per 30 minutes/).isVisible());
        assert.ok(await page.getByText(/no minimum number of computers/).isVisible());
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.reload(); await page.keyboard.press('Tab');
        assert.equal(await page.locator(':focus').innerText(), 'Skip to content');
        await page.keyboard.press('Enter');
        assert.equal(await page.locator(':focus').getAttribute('id'), 'main-content');
        await page.keyboard.press('Tab');
        assert.equal(await page.locator(':focus').getAttribute('href'), '/contact.html');
        await page.keyboard.press('Enter');
        await page.waitForURL(base + '/contact.html');
        await page.getByRole('heading', {level: 1}).waitFor();
        console.log('PASS: pricing page to /offer at 375px; conditional offer pricing, skip link and contact keyboard path.');
    } finally { await context.close(); }
};
