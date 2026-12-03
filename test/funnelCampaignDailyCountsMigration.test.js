'use strict';

// Source checks for migration 0039 (#784). The native checks are in
// test/integration/funnelCampaignDailyCountsPostgres.js.
const fs = require('node:fs');
const path = require('node:path');

const MIGRATION = '0039_funnel_campaign_daily_counts.sql';
const TABLE = 'nofries.funnel_campaign_daily_counts';

test('0039 stores aggregate counts only, with no identifying, tenant or click-id columns', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../database/migrations', MIGRATION), 'utf8');
    const table = sql.slice(sql.indexOf('CREATE TABLE ' + TABLE), sql.indexOf(');', sql.indexOf('CREATE TABLE')));
    expect(table).toContain('PRIMARY KEY (day, campaign, event)');
    expect(table).not.toMatch(/tenant|account|organisation|subject|\bip\b|address|user_agent|referr|cookie|session|click|fbclid|gclid/i);
    expect(sql).not.toMatch(/GRANT[^;]*\b(DELETE|TRUNCATE|ALL)\b[^;]*TO nofries_runtime/i);
    expect(sql).not.toMatch(/FOR (ALL|DELETE) TO nofries_runtime/i);
    expect(sql).not.toMatch(/SECURITY DEFINER/i);
});

test('the stored label pattern is the one the enquiry form already accepts', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../database/migrations', MIGRATION), 'utf8');
    const enquiry = fs.readFileSync(path.join(__dirname, '../api/shared/enquiry.js'), 'utf8');
    const stored = /campaign ~ '([^']+)'/.exec(sql)[1];
    expect(enquiry).toContain('const CAMPAIGN_PATTERN = /' + stored.replaceAll('/', '\\/') + '/;');
});
