'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');

const nativeTest = process.env.NOFRIES_TEST_DATABASE_URL ? test : test.skip;

nativeTest('restricted obligation queue, proof, profile and requirement-link service entries', async () => {
    const script = path.resolve(__dirname, '../scripts/tests/obligation-queue-postgres.cjs');
    await promisify(execFile)(process.execPath, [script]);
}, 30000);
