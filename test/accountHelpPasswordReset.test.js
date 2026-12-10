'use strict';

// #919: the password help page says exactly which Microsoft link starts a reset,
// and its button says where it goes rather than reading as the reset itself.
const fs = require('node:fs');
const path = require('node:path');

const page = fs.readFileSync(path.join(__dirname, '..', 'account-help.html'), 'utf8');
const section = page.slice(page.indexOf('id="password-reset"'), page.indexOf('<h2>Still stuck?</h2>'));

test('the reset section lists the steps, naming Microsoft\'s Forgot password? link', () => {
    const steps = section.match(/<ol class="help-steps">([\s\S]*?)<\/ol>/);
    expect(steps).not.toBeNull();
    expect((steps[1].match(/<li>/g) || []).length).toBe(3);
    expect(steps[1]).toContain('<strong>Forgot password?</strong>');
    expect(section).not.toContain('if it is offered');
});

test('the only button names where it goes and goes to sign-in', () => {
    const buttons = [...section.matchAll(/<a class="button" href="([^"]+)">([^<]+)<\/a>/g)];
    expect(buttons).toHaveLength(1);
    expect(buttons[0][1]).toBe('/login?intent=login');
    // #1528: the button lands on No Fries sign-in, so it says so.
    expect(buttons[0][2]).toBe('Go to sign in');
    expect(section).not.toContain('>Continue to sign in<');
    expect(section).toContain('Choose <strong>Go to sign in</strong> below, then <strong>Sign in to your account</strong>.');
});
