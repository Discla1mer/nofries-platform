'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createMonthlyStatusSweep, startMonthlyStatusSweep, sweepEnabled, monthKey, ENQUEUE_SQL, ROLE_PROBE, FIRST_RUN_DELAY_MS,
    INTERVAL_MS } = require('../api/shared/lifecycleEmail/monthlyStatusSweep');

const ON = { NOFRIES_LIFECYCLE_REMINDERS_ENABLED: 'true', NOFRIES_LIFECYCLE_EMAIL_ENQUEUE_ENABLED: 'true' };

function fakePool({ allowed = true, inherited = false, counts = [], failAt = null } = {}) {
    const statements = [], inserts = [], released = [];
    return {
        statements, inserts, released,
        async query(sql) { statements.push(sql); return { rows: [{ can_set: allowed, inherited }] }; },
        async connect() {
            return {
                async query(sql, params) {
                    statements.push(sql);
                    if (sql !== ENQUEUE_SQL) return { rows: [] };
                    inserts.push(params);
                    if (failAt === inserts.length - 1) throw new Error('row detail');
                    return { rowCount: counts[inserts.length - 1] ?? 0 };
                },
                release(discard) { released.push(discard); }
            };
        }
    };
}

describe('monthly status sweep', () => {
    test('is on only when both the reminders and the enqueue flags are exactly true', () => {
        expect(sweepEnabled(ON)).toBe(true);
        expect(sweepEnabled({})).toBe(false);
        expect(sweepEnabled({ NOFRIES_LIFECYCLE_REMINDERS_ENABLED: 'true' })).toBe(false);
        expect(sweepEnabled({ NOFRIES_LIFECYCLE_EMAIL_ENQUEUE_ENABLED: 'true' })).toBe(false);
        for (const value of ['TRUE', '1', 'yes', ' true']) expect(sweepEnabled({ ...ON, NOFRIES_LIFECYCLE_REMINDERS_ENABLED: value })).toBe(false);
        expect(startMonthlyStatusSweep({ env: { NOFRIES_LIFECYCLE_EMAIL_ENQUEUE_ENABLED: 'true' } })).toBeNull();
    });

    test('keys rows by the New Zealand calendar month', () => {
        expect(monthKey(new Date('2026-12-31T10:59:59Z'))).toBe('monthly-2026-12');
        expect(monthKey(new Date('2026-12-31T11:00:00Z'))).toBe('monthly-2027-01');
        expect(monthKey(new Date('2026-06-30T12:30:00Z'))).toBe('monthly-2026-07');
    });

    test('the enqueue reads only own activated scopes and skips unsubscribed, new and already queued accounts', () => {
        expect(ENQUEUE_SQL).toMatch(/s\.ordinal = 0 AND a\.activated_at IS NOT NULL/);
        expect(ENQUEUE_SQL).toMatch(/activated_at < clock_timestamp\(\) - interval '14 days'/);
        expect(ENQUEUE_SQL).toMatch(/p\.email_type = 'monthly_status' AND p\.unsubscribed_at IS NOT NULL/);
        expect(ENQUEUE_SQL).toMatch(/o\.email_type = 'monthly_status' AND o\.dedupe_key = \$1/);
        expect(ENQUEUE_SQL).toMatch(/LIMIT \$3\s+ON CONFLICT DO NOTHING$/);
    });

    test('skips with a code when the login cannot SET the role or inherits it', async () => {
        for (const [options, code] of [[{ allowed: false }, 'monthly_role_unavailable'], [{ inherited: true }, 'monthly_role_inherited']]) {
            const log = jest.fn(), pool = fakePool(options);
            await expect(createMonthlyStatusSweep({ pool, log }).runOnce()).resolves.toEqual({ code, queued: 0 });
            expect(pool.statements).toEqual([ROLE_PROBE]);
            expect(log).toHaveBeenCalledWith({ code, queued: 0 });
        }
    });

    test('queues in bounded batches under the reminders role until a short batch', async () => {
        const pool = fakePool({ counts: [2, 2, 1] }), log = jest.fn();
        const sweep = createMonthlyStatusSweep({ pool, log, batchSize: 2, now: () => new Date('2027-02-01T00:00:00Z') });
        await expect(sweep.runOnce()).resolves.toEqual({ code: 'monthly_completed', queued: 5 });
        expect(pool.inserts).toEqual([['monthly-2027-02', 'monthly-status-v1', 2], ['monthly-2027-02', 'monthly-status-v1', 2],
            ['monthly-2027-02', 'monthly-status-v1', 2]]);
        expect(pool.statements.filter(sql => sql === 'SET LOCAL ROLE nofries_email_reminders')).toHaveLength(3);
        expect(pool.released).toEqual([false, false, false]);
        const capped = fakePool({ counts: [2, 2, 2] });
        await expect(createMonthlyStatusSweep({ pool: capped, log, batchSize: 2, maxBatches: 2 }).runOnce())
            .resolves.toEqual({ code: 'monthly_batch_limit', queued: 4 });
    });

    test('a failed batch rolls back, logs a fixed code and never throws', async () => {
        const pool = fakePool({ counts: [2], failAt: 1 }), log = jest.fn();
        await expect(createMonthlyStatusSweep({ pool, log, batchSize: 2 }).runOnce()).resolves.toEqual({ code: 'monthly_failed', queued: 2 });
        expect(pool.statements).toContain('ROLLBACK');
        expect(JSON.stringify(log.mock.calls)).not.toContain('row detail');
    });

    test('starts daily timers that do not hold the process, and a setup failure leaves the host running', async () => {
        const calls = { timeout: [], interval: [] }, unref = jest.fn();
        const handle = startMonthlyStatusSweep({ env: ON, log: () => {},
            dependencies: { createPostgresPool: () => fakePool({ allowed: false }), ManagedIdentityCredential: class {} },
            setTimeoutImpl: (fn, ms) => { calls.timeout.push(ms); return { unref }; },
            setIntervalImpl: (fn, ms) => { calls.interval.push(ms); return { unref }; } });
        try {
            expect(calls).toEqual({ timeout: [FIRST_RUN_DELAY_MS], interval: [INTERVAL_MS] });
            expect(unref).toHaveBeenCalledTimes(2);
            await expect(handle.tick()).resolves.toEqual({ code: 'monthly_role_unavailable', queued: 0 });
        } finally { handle.stop(); }
        const log = jest.fn();
        expect(startMonthlyStatusSweep({ env: ON, log, dependencies: { createPostgresPool: () => { throw new Error('x'); },
            ManagedIdentityCredential: class {} } })).toBeNull();
        expect(log).toHaveBeenCalledWith({ code: 'monthly_start_failed', queued: 0 });
    });

    test('the App Service host starts the sweep', () => {
        const host = fs.readFileSync(path.join(__dirname, '..', 'app-service.js'), 'utf8');
        expect(host).toMatch(/startMonthlyStatusSweep\(\);/);
    });
});
