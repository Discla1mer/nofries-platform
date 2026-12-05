'use strict';

const fs = require('node:fs');
const path = require('node:path');

const notice = fs.readFileSync(path.join(__dirname, '../privacy.html'), 'utf8');

describe('starter signup privacy disclosure', () => {
    test('names the account details signup collects and why', () => {
        const account = notice.match(/<li><strong>Your account\.<\/strong>([\s\S]*?)<\/li>/)[1];
        for (const field of ['name, role and email', 'business address', 'optional NZBN', 'act for the organisation', 'accepted the terms']) {
            expect(account).toContain(field);
        }
    });
    test('does not claim expiry deletes saved work', () => {
        expect(notice).toContain('Ending access does not delete your saved work');
        expect(notice).toContain('mailto:hello@nofries.nz');
    });
});
