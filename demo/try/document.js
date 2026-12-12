'use strict';

// Self-contained fictional demo page (#29). It runs the real dashboard shell,
// questionnaire, results and Overview, scored by the real evaluator, against
// an in-memory assessment store. The CSP forbids every network request,
// form submission, frame and image. server.js serves it only for
// createNoFriesApp({ tryDemo: true }); the static build publishes it at /try.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '../..');
// The same protected assets the signed-in dashboard loads (scripts/build-static.js
// gateway bundle), without the Improvement Plan, which is not enabled in the demo.
const SOURCES = ['api/shared/protectedAssets/dashboardRegistry.js', 'api/shared/protectedAssets/dashboardShell.js',
    'api/shared/protectedAssets/ncscAssessmentClient.js', 'api/shared/reporting/questionnaireAnswerPack.js', 'api/shared/protectedAssets/checkHeadlines.js', 'api/shared/protectedAssets/ncscQuestionnaire.js',
    'api/shared/protectedAssets/assessmentExplanation.js', 'api/shared/protectedAssets/organisationPicture.js',
    // #1084: Evidence and Board Reports show a fictional sample in the demo.
    'api/shared/protectedAssets/evidenceRegister.js', 'api/shared/protectedAssets/boardReports.js',
    // #1082, #1083: the free AI use check and IT review, with sample answers kept in the tab.
    'api/shared/tools/aiUseCheckContent.js', 'api/shared/protectedAssets/aiUseCheck.js', 'api/shared/protectedAssets/aiToolRegister.js',
    'api/shared/tools/itReviewContent.js', 'api/shared/protectedAssets/itReview.js',
    'demo/try/node-shims.js', 'demo/try/try-demo.js'];
// Server modules bundled unchanged so the page scores with the real rules.
const ENGINE_ENTRIES = ['api/shared/assessmentEngine/ncscProfileSet.js', 'api/shared/assessmentEngine/assessmentEvaluatorV2.js',
    'api/shared/ncscQuestionnaireMetadata.js'];
const BUILT_INS = { crypto: 'crypto', 'node:crypto': 'crypto', util: 'util', 'node:util': 'util' };
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const hash = value => "'sha256-" + crypto.createHash('sha256').update(value).digest('base64') + "'";

function engineModules() {
    const modules = new Map();
    function visit(file) {
        if (modules.has(file)) return;
        const source = read(file), requires = {};
        modules.set(file, { source, requires });
        for (const [, request] of source.matchAll(/require\('([^']+)'\)/g)) {
            if (Object.hasOwn(BUILT_INS, request)) { requires[request] = BUILT_INS[request]; continue; }
            if (!request.startsWith('.')) throw new Error('try_demo_engine_dependency');
            const target = path.posix.join(path.posix.dirname(file), request + (request.endsWith('.js') ? '' : '.js'));
            requires[request] = target; visit(target);
        }
    }
    ENGINE_ENTRIES.forEach(visit);
    return modules;
}

function engineBundle() {
    const definitions = [...engineModules()].map(([file, module]) => JSON.stringify(file) + ': [' + JSON.stringify(module.requires) +
        ', function (module, exports, require, Buffer) {\n' + module.source + '\n}]').join(',\n');
    return '(function (root) {\n"use strict";\nconst definitions = {\n' + definitions + '\n};\n' +
        'const shims = root.NoFriesTryNodeShims, cache = {};\n' +
        'function load(file) {\n    if (cache[file]) return cache[file].exports;\n    const module = { exports: {} }; cache[file] = module;\n' +
        '    const entry = definitions[file];\n    entry[1].call(module.exports, module, module.exports, function (request) {\n' +
        '        const target = entry[0][request];\n        return target === "crypto" || target === "util" ? shims[target] : load(target);\n' +
        '    }, shims.Buffer);\n    return module.exports;\n}\n' +
        'root.NoFriesTryEngine = function () {\n    return { evaluator: load(' + JSON.stringify(ENGINE_ENTRIES[0]) + '), core: load(' +
        JSON.stringify(ENGINE_ENTRIES[1]) + '),\n        metadata: load(' + JSON.stringify(ENGINE_ENTRIES[2]) + ').createNcscQuestionnaireMetadataV2(),\n' +
        '        sha256: function (text) { return shims.crypto.createHash("sha256").update(text, "utf8").digest("hex"); } };\n};\n' +
        '}(globalThis));';
}

function buildTryDemoDocument() {
    const script = SOURCES.map(read).concat(engineBundle(), 'NoFriesTryDemo.start(window);').join('\n');
    // #1117: same-origin images only, so the demo shows the site paper texture (owner decision 6 Dec 2026).
    const style = read('app/dashboard.css') + '\n' + read('board-paper.css') + '\n' + read('demo/try/try-demo.css');
    if (/<\/(?:script|style)/i.test(script + style)) throw new Error('try_demo_markup_token');
    const contentSecurityPolicy = ["default-src 'none'", 'script-src ' + hash(script), 'style-src ' + hash(style),
        "style-src-attr 'none'", "img-src 'self'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'"].join('; ');
    const html = '<!doctype html><html lang="en-NZ"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<meta name="robots" content="noindex,nofollow"><title>Try No Fries · Interactive demo (fictional data)</title><style>' + style + '</style></head><body>' +
        // Grok P-038: the first Tab reaches the dashboard skip link, before the banner and story.
        '<a class="dashboard-skip" href="#dashboard-content">Skip to dashboard content</a>' +
        // Grok P-037: the banner comes first and says plainly that demo answers stay here.
        '<section class="try-demo-banner" aria-label="About this demo"><div class="try-demo-copy"><strong>Interactive demo · fictional business</strong>' +
        '<p>No account needed. Demo answers stay in this browser and are not copied to a new account.</p></div>' +
        '<div class="try-demo-controls"><a class="try-demo-cta" href="/login?intent=create">Create your account</a><button type="button" id="try-demo-reset">Reset demo</button>' +
        '<a href="/contact.html">Talk to No Fries</a><a href="/">No Fries home</a></div>' +
        '<p id="try-demo-status" class="try-demo-status" role="status"></p></section>' +
        '<section class="try-demo-example" aria-labelledby="try-demo-example-heading">' +
        '<div><p class="try-demo-example-source">Brightwater Joinery · Fictional July check</p>' +
        '<h2 id="try-demo-example-heading">Restore a job drawing from backup</h2>' +
        '<p>Brightwater sometimes tests its backups but keeps no record. If a drawing goes missing, the workshop needs it back before cutting can start.</p>' +
        '<p>The plan and proof are read-only examples from December.</p>' +
        // Usability review 12 Dec: the worked story is the way in. Each step opens the page that does it.
        '<ol class="try-demo-path" aria-label="Follow this example"><li><a id="try-demo-find" href="#cyber-security">Find the gap</a></li>' +
        '<li><a href="#improvement-plan">See the completed action</a></li><li><a href="#evidence">See the proof</a></li></ol></div>' +
        '<div class="try-demo-example-record"><dl><dt>Example owner</dt><dd>Office manager</dd>' +
        '<dt>Example proof</dt><dd>Test note, 20 October: “Restored the cabinet drawing in eight minutes. The workshop lead opened it and checked the dimensions.”</dd></dl>' +
        '<a href="#board-reports">See a later snapshot in December’s sample board report</a></div></section>' +
        '<div id="try-demo-dashboard"></div><script>' + script + '</script></body></html>';
    return Object.freeze({ html, contentSecurityPolicy });
}

module.exports = { buildTryDemoDocument, SOURCES, ENGINE_ENTRIES, engineModules, engineBundle };
