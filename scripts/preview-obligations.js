'use strict';
const http = require('node:http');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const files = new Map([
    ['/', ['text/html', 'docs/obligations/preview.html']],
    ['/preview.css', ['text/css', 'docs/obligations/preview.css']],
    ['/catalogue.js', ['text/javascript', 'docs/obligations/catalogue.js']],
    ['/preview.js', ['text/javascript', 'docs/obligations/preview.js']],
    ['/applicability.js', ['text/javascript', 'api/shared/obligations/applicability.js']]
]);
function startPreview(port = 0) {
    const server = http.createServer((req, res) => {
        const entry = files.get(req.url);
        if (req.method !== 'GET' || !entry) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': entry[0] + '; charset=utf-8', 'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
        res.end(readFileSync(path.resolve(__dirname, '..', entry[1])));
    });
    return server.listen(port, '127.0.0.1');
}
if (require.main === module) {
    const server = startPreview();
    server.once('listening', () => console.log('Open http://127.0.0.1:' + server.address().port + '/'));
}
module.exports = { startPreview };
