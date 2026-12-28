'use strict';
// Draws the app icons (an orienteering control flag). Run: node tools/make-icons.js
const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');
const GREEN = [16, 38, 28], ORANGE = [242, 100, 25], WHITE = [255, 255, 255];

function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  const S = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const sum = [0, 0, 0];
    for (let i = 0; i < S * S; i++) pixel((x + ((i % S) + 0.5) / S) / size, (y + (Math.floor(i / S) + 0.5) / S) / size).forEach((c, k) => { sum[k] += c; });
    sum.forEach((c, k) => { raw[y * (size * 3 + 1) + 1 + x * 3 + k] = Math.round(c / (S * S)); });
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const flag = (pad) => (x, y) => {
  if (x < pad || y < pad || x > 1 - pad || y > 1 - pad) return GREEN;
  if (Math.hypot(x - 0.5, y - 0.5) < (0.5 - pad) * 0.36) return GREEN;
  return x + y < 1 ? WHITE : ORANGE;
};
for (const [name, size, pad] of [['icon-180', 180, 0.17], ['icon-192', 192, 0.14], ['icon-512', 512, 0.14], ['icon-mask-512', 512, 0.24]]) {
  fs.writeFileSync(path.join(__dirname, '../public', `${name}.png`), png(size, flag(pad)));
}
