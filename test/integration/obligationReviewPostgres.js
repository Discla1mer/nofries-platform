'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');

const { fixtureUrl } = require('../../scripts/tests/obligation-queue-postgres.cjs');

module.exports = function registerObligationReviewTests() {
    test.each([
        'https://127.0.0.1/nofries_ci', 'postgres://database.invalid/nofries_ci',
        'postgres://127.0.0.1/another_database', 'postgres://127.0.0.1/nofries_ci?application_name=test',
        'postgres://127.0.0.1/nofries_ci#unused'
    ])('rejects unsupported fixture URL before opening a connection: %s', value => {
        expect(() => fixtureUrl(value)).toThrow(/disposable loopback/);
    });

    const nativeTest = process.env.NOFRIES_TEST_DATABASE_URL ? test : test.skip;

    nativeTest('restricted obligation queue, proof, profile and requirement-link service entries', async () => {
        const script = path.resolve(__dirname, '../../scripts/tests/obligation-queue-postgres.cjs');
        await promisify(execFile)(process.execPath, [script]);
    }, 30000);
};
