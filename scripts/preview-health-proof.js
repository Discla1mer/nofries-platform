'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const assets = new Map([
    ['/', ['examples/health-proof/index.html', 'text/html']],
    ['/review.js', ['examples/health-proof/review.js', 'text/javascript']],
    ['/api/shared/healthPack/proofPack.js', ['api/shared/healthPack/proofPack.js', 'text/javascript']],
    ['/style.css', ['style.css', 'text/css']],
    ['/home.css', ['home.css', 'text/css']]
]);
const server = http.createServer((req, res) => {
    const asset = assets.get(req.url);
    if (req.method !== 'GET' || !asset) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff' });
    res.end(fs.readFileSync(path.join(root, asset[0])));
});
server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port));
