#!/usr/bin/env node
'use strict';
// Persona-test helper: read a sign-up or sign-in code from the Mailosaur test inbox,
// so an unattended runner (Fry in Codex Cloud) can finish a real nofries.nz sign-up
// without a person typing the code. Manual tool only: never part of CI or npm test.
//
//   node scripts/persona/mailosaur-code.cjs --new-address persona-1
//       prints a fresh address in the test inbox, e.g. persona-1.20261205t2215@<server>.mailosaur.net
//   node scripts/persona/mailosaur-code.cjs --to <address> --since <ISO time> [--timeout 120] [--digits 8]
//       waits for the newest email to <address> received after --since and prints only its code
//
// Needs MAILOSAUR_API_KEY (a key restricted to the test inbox) and MAILOSAUR_SERVER_ID
// in the environment. The key is never printed. Only addresses in that one test inbox
// are accepted, so the tool cannot read any other mailbox. Behind an HTTPS proxy, run
// with NODE_USE_ENV_PROXY=1 so Node's fetch uses it.

const API = 'https://mailosaur.com/api';

function parseArgs(argv) {
    const args = {};
    for (let index = 0; index < argv.length; index++) {
        const name = argv[index];
        if (!name.startsWith('--')) throw new Error('Unexpected argument: ' + name);
        const value = argv[index + 1];
        if (value === undefined || value.startsWith('--')) throw new Error('Missing value for ' + name);
        args[name.slice(2)] = value; index++;
    }
    return args;
}

function inboxDomain(serverId) {
    if (!/^[a-z0-9]{4,32}$/i.test(String(serverId || ''))) throw new Error('MAILOSAUR_SERVER_ID is missing or malformed');
    return '@' + serverId.toLowerCase() + '.mailosaur.net';
}

function checkAddress(address, serverId) {
    const value = String(address || '').trim().toLowerCase();
    if (!/^[a-z0-9._+-]{1,64}@[a-z0-9.-]+$/.test(value) || !value.endsWith(inboxDomain(serverId))) {
        throw new Error('Only addresses in the Mailosaur test inbox (' + inboxDomain(serverId) + ') are allowed');
    }
    return value;
}

function newAddress(label, serverId, now = new Date()) {
    const safe = String(label || 'persona').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'persona';
    const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15).toLowerCase();
    return safe + '.' + stamp + inboxDomain(serverId);
}

const decode = html => html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));

// Mailosaur lists codes it found in text.codes / html.codes; otherwise look for a
// standalone run of digits, preferring one next to the word "code".
function extractCode(message, digits) {
    const wanted = value => /^\d+$/.test(value) && (!digits || value.length === Number(digits)) && value.length >= 4 && value.length <= 10;
    for (const part of [message && message.text, message && message.html]) {
        for (const entry of (part && part.codes) || []) {
            const value = String(entry && entry.value || '').replace(/\s+/g, '');
            if (wanted(value)) return value;
        }
    }
    const body = [message && message.text && message.text.body, message && message.html && message.html.body && decode(message.html.body)]
        .filter(Boolean).join('\n');
    const size = digits ? '{' + Number(digits) + '}' : '{6,8}';
    const near = body.match(new RegExp('code[^0-9]{0,40}\\b(\\d' + size + ')\\b', 'i'));
    if (near) return near[1];
    const any = body.match(new RegExp('\\b(\\d' + size + ')\\b'));
    return any ? any[1] : null;
}

async function request(path, apiKey, options = {}) {
    const response = await fetch(API + path, {
        ...options,
        headers: { Authorization: 'Basic ' + Buffer.from('api:' + apiKey).toString('base64'), Accept: 'application/json', 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Mailosaur ' + (options.method || 'GET') + ' ' + path.split('?')[0] + ' returned HTTP ' + response.status);
    return response.json();
}

async function waitForCode({ to, since, timeoutSeconds = 120, digits, apiKey, serverId, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), log = () => {} }) {
    const address = checkAddress(to, serverId);
    const after = new Date(since || Date.now() - 5 * 60 * 1000);
    if (Number.isNaN(after.getTime())) throw new Error('--since must be an ISO date and time');
    const deadline = Date.now() + Number(timeoutSeconds) * 1000;
    const query = '/messages/search?server=' + encodeURIComponent(serverId) + '&receivedAfter=' + encodeURIComponent(after.toISOString()) + '&itemsPerPage=10';
    while (true) {
        const found = await request(query, apiKey, { method: 'POST', body: JSON.stringify({ sentTo: address }) });
        const newest = ((found && found.items) || []).slice().sort((a, b) => String(b.received).localeCompare(String(a.received)))[0];
        if (newest) {
            const message = await request('/messages/' + encodeURIComponent(newest.id), apiKey);
            const code = extractCode(message, digits);
            if (code) { log('Code from "' + String(message.subject || '').slice(0, 80) + '" received ' + message.received); return code; }
            log('Newest email has no code yet: "' + String(message.subject || '').slice(0, 80) + '"');
        }
        if (Date.now() >= deadline) throw new Error('No code arrived for ' + address + ' within ' + timeoutSeconds + 's');
        await sleep(3000);
    }
}

async function main(argv = process.argv.slice(2), env = process.env) {
    const args = parseArgs(argv);
    const serverId = env.MAILOSAUR_SERVER_ID;
    if (args['new-address']) { process.stdout.write(newAddress(args['new-address'], serverId) + '\n'); return; }
    if (!env.MAILOSAUR_API_KEY) throw new Error('MAILOSAUR_API_KEY is not set');
    const code = await waitForCode({ to: args.to, since: args.since, timeoutSeconds: args.timeout || 120, digits: args.digits,
        apiKey: env.MAILOSAUR_API_KEY, serverId, log: line => process.stderr.write(line + '\n') });
    process.stdout.write(code + '\n');
}

if (require.main === module) main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });

module.exports = { parseArgs, checkAddress, newAddress, extractCode, waitForCode, main };
