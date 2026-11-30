'use strict';
// #734 (A): Settings > Security routes on the external customer sign-in realm.
const request = require('supertest');
const { customerProductionHarness, uid } = require('./helpers/customerProductionHarness');
const { resetAbuseProtectionForTests } = require('../api/shared/abuseProtection');

const BASE = '/api/external-customer-auth';
beforeEach(() => resetAbuseProtectionForTests());

test('#734: sign out of other sessions ends the earlier session, keeps this one, and refuses cross-site calls', async () => {
    const h = customerProductionHarness({ starter: true, external: true, now: Date.now(), customerClientId: uid(105) });
    const first = await h.loginExternal(); expect(first.response.status).toBe(303);
    const second = await h.loginExternal(); expect(second.response.status).toBe(303);
    const status = await request(h.app).get(BASE + '/security').set('Cookie', second.cookie);
    expect(status.status).toBe(200); expect(status.headers['cache-control']).toBe('no-store');
    expect(status.body).toMatchObject({ signedOutOthersAt: null, sessionHours: 4, signOutOthersAvailable: true });
    expect(typeof status.body.previousSignInAt).toBe('string');
    // Cross-site and unsigned calls change nothing.
    const crossSite = await request(h.app).post(BASE + '/sign-out-others').set('Cookie', second.cookie)
        .set('Origin', 'https://attacker.example').set('Sec-Fetch-Site', 'cross-site');
    expect(crossSite.status).toBe(403);
    expect((await h.sameOrigin(request(h.app).post(BASE + '/sign-out-others'))).status).toBe(401);
    expect((await request(h.app).get(BASE + '/security').set('Cookie', first.cookie)).status).toBe(200);
    expect((await request(h.app).get('/api/external-customer-signup/state').set('Cookie', first.cookie)).status).toBe(200);
    const dashboardBefore = await request(h.app).get('/api/dashboard/session').set('Cookie', first.cookie);
    expect(dashboardBefore.status).not.toBe(401);
    const done = await h.sameOrigin(request(h.app).post(BASE + '/sign-out-others')).set('Cookie', second.cookie);
    expect(done.status).toBe(200); expect(done.body).toMatchObject({ signedOutOthers: true });
    expect((await request(h.app).get(BASE + '/security').set('Cookie', second.cookie)).status).toBe(200);
    // Signup and setup read sessions through their own store wrapper too (review finding 1).
    const signup = await request(h.app).get('/api/external-customer-signup/state').set('Cookie', first.cookie);
    expect(signup.status).toBe(401); expect(JSON.stringify(signup.body)).not.toContain('csrfToken');
    // The dashboard API reads sessions through its own store wrapper and refuses the ended session first.
    expect((await request(h.app).get('/api/dashboard/session').set('Cookie', first.cookie)).status).toBe(401);
    expect((await request(h.app).get('/api/dashboard/session').set('Cookie', second.cookie)).status).toBe(dashboardBefore.status);
    const ended = await request(h.app).get(BASE + '/security').set('Cookie', first.cookie);
    expect(ended.status).toBe(401); expect(ended.body).toEqual({ code: 'signin_required' });
});
