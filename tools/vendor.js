'use strict';
// Copies the libraries the app needs into docs/vendor, because GitHub Pages only serves files in the project.
const fs = require('node:fs');
const path = require('node:path');
const from = (p) => path.join(__dirname, '../node_modules', p);
const to = (p) => path.join(__dirname, '../docs/vendor', p);
const files = {
  'leaflet/dist/leaflet.js': 'leaflet.js',
  'leaflet/dist/leaflet.css': 'leaflet.css',
  'leaflet/LICENSE': 'leaflet.LICENSE.txt',
  'mqtt/dist/mqtt.min.js': 'mqtt.min.js',
  'mqtt/LICENSE.md': 'mqtt.LICENSE.txt',
  '@fontsource/barlow/files/barlow-latin-500-normal.woff2': 'barlow-500.woff2',
  '@fontsource/barlow/files/barlow-latin-700-normal.woff2': 'barlow-700.woff2',
  '@fontsource/barlow-condensed/files/barlow-condensed-latin-800-normal.woff2': 'barlow-condensed-800.woff2',
  '@fontsource/barlow/LICENSE': 'barlow.LICENSE.txt',
};
fs.mkdirSync(to(''), { recursive: true });
for (const [a, b] of Object.entries(files)) fs.copyFileSync(from(a), to(b));
