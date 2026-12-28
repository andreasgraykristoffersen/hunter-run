'use strict';
// Small file server for trying the app on this PC. GitHub Pages does this job online.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const DIR = path.join(__dirname, '../docs');
const PORT = Number(process.env.PORT) || 3000;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2' };
http.createServer((req, res) => {
  let url;
  try { url = decodeURIComponent(req.url.split('?')[0]); } catch { url = '/bad'; }
  const file = path.join(DIR, url.endsWith('/') ? `${url}index.html` : url);
  if (!file.startsWith(DIR + path.sep)) { res.writeHead(404).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'text/plain', 'Cache-Control': 'no-cache' }).end(data);
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Hunter Run is on http://localhost:${PORT}`));
