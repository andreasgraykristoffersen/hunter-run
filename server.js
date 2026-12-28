'use strict';
// Serves the app and passes messages between phones and the game rules in game.js.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const { Room, GameError, cleanBorder, cleanSettings } = require('./game');

const PORT = Number(process.env.PORT) || 3000;
// Hosting services set PORT and need 0.0.0.0. On your own PC only localhost is opened.
const HOST = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
const MAX_ROOMS = 500;
const EMPTY_ROOM_MS = 30 * 60000;

// ---------- files ----------
const DIRS = [
  ['/vendor/leaflet/', path.join(__dirname, 'node_modules/leaflet/dist')],
  ['/vendor/barlow/', path.join(__dirname, 'node_modules/@fontsource/barlow/files')],
  ['/vendor/barlow-condensed/', path.join(__dirname, 'node_modules/@fontsource/barlow-condensed/files')],
  ['/', path.join(__dirname, 'public')],
];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'none'",
  'Permissions-Policy': 'geolocation=(self), screen-wake-lock=(self)',
  'Referrer-Policy': 'strict-origin-when-cross-origin', // the map tile server needs to see which site asks
  'X-Content-Type-Options': 'nosniff',
};

const server = http.createServer((req, res) => {
  const send = (status, body, headers = {}) => { res.writeHead(status, { ...HEADERS, ...headers }); res.end(req.method === 'HEAD' ? undefined : body); };
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method not allowed');
  let url;
  try { url = decodeURIComponent(req.url.split('?')[0]); } catch { return send(400, 'Bad address'); }
  if (url === '/healthz') return send(200, 'ok');
  if (url === '/') url = '/index.html';
  const [prefix, dir] = DIRS.find(([p]) => url.startsWith(p)) || [];
  const file = dir && path.join(dir, url.slice(prefix.length));
  const type = file && TYPES[path.extname(file)];
  if (!type || url.includes('\0') || !file.startsWith(dir + path.sep)) return send(404, 'Not found');
  fs.readFile(file, (err, data) => {
    if (err) return send(404, 'Not found');
    send(200, data, { 'Content-Type': type, 'Cache-Control': prefix === '/' ? 'no-cache' : 'public, max-age=604800' });
  });
});

// ---------- rooms ----------
const rooms = new Map();
const sockets = new Map(); // player id -> socket

function newRoom() {
  if (rooms.size >= MAX_ROOMS) throw new GameError('Too many rooms right now. Try again later.');
  let code;
  do code = Array.from({ length: 4 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
  while (rooms.has(code));
  const room = new Room(code, Date.now());
  rooms.set(code, room);
  return room;
}
const tell = (ws, msg) => { if (ws?.readyState === 1) ws.send(JSON.stringify(msg)); };
function broadcast(room) {
  const now = Date.now();
  for (const p of room.list) {
    const ws = sockets.get(p.id);
    if (ws) tell(ws, room.view(p, now));
  }
}
function attach(ws, room, player) {
  detach(ws);
  const old = sockets.get(player.id);
  if (old && old !== ws) { old.room = old.player = null; tell(old, { t: 'gone', msg: 'You opened the game somewhere else.' }); old.close(); }
  ws.room = room;
  ws.player = player;
  sockets.set(player.id, ws);
  room.setOnline(player, true, Date.now());
  tell(ws, { t: 'joined', code: room.code, id: player.id, token: player.token });
}
// The phone lost connection or moved on. The player stays in the room and can come back.
function detach(ws) {
  const { room, player } = ws;
  ws.room = ws.player = null;
  if (!player || sockets.get(player.id) !== ws) return;
  sockets.delete(player.id);
  room.setOnline(player, false, Date.now());
  broadcast(room);
}
function drop(room, id, kicked) {
  const ws = sockets.get(id);
  sockets.delete(id);
  room.leave(id, Date.now(), kicked);
  if (ws) { ws.room = ws.player = null; tell(ws, { t: 'gone', msg: kicked ? 'The host removed you from the room.' : '' }); }
  if (room.players.size === 0) rooms.delete(room.code);
}

// ---------- messages ----------
const entry = {
  create(ws, m) {
    const room = newRoom();
    try { attach(ws, room, room.join(m.name, Date.now())); } catch (e) { rooms.delete(room.code); throw e; }
    return room;
  },
  join(ws, m) {
    const room = rooms.get(String(m.code || '').toUpperCase());
    if (!room) {
      ws.badCodes = (ws.badCodes || 0) + 1;
      if (ws.badCodes > 10) ws.close();
      throw new GameError('No room with that code. Check the letters.');
    }
    attach(ws, room, room.join(m.name, Date.now()));
    return room;
  },
  resume(ws, m) {
    const room = rooms.get(String(m.code || ''));
    const player = room?.list.find((p) => p.token === m.token);
    if (!player) { tell(ws, { t: 'gone', msg: 'That room is closed.' }); return null; }
    attach(ws, room, player);
    return room;
  },
};
const inRoom = {
  pos: (room, p, m, now) => room.setPos(p, m, now),
  alive: () => {},
  settings(room, p, m) { room.needHost(p); room.needLobby(); room.settings = cleanSettings(room.settings, m.settings); },
  border(room, p, m) { room.needHost(p); room.needLobby(); room.border = cleanBorder(m.border); },
  start: (room, p, m, now) => room.start(p, now),
  tag: (room, p, m, now) => room.askTag(p, m.id, now),
  answer: (room, p, m, now) => room.answerTag(p, m.yes === true, now),
  caught: (room, p, m, now) => room.selfCaught(p, now),
  end(room, p, m, now) { room.needHost(p); if (room.playing) room.end(now, 'stopped'); },
  again: (room, p) => room.backToLobby(p),
  kick(room, p, m) { room.needHost(p); if (m.id !== p.id && room.players.has(m.id)) drop(room, m.id, true); },
  leave: (room, p) => drop(room, p.id, false),
};
const QUIET = new Set(['pos', 'alive']); // these wait for the next one-second update

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
wss.on('connection', (ws) => {
  ws.isUp = true;
  ws.count = 0;
  ws.on('pong', () => { ws.isUp = true; });
  ws.on('error', () => {});
  ws.on('close', () => detach(ws));
  ws.on('message', (raw) => {
    if (++ws.count > 40) return ws.close();
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    try {
      if (Object.hasOwn(entry, m.t)) {
        const room = entry[m.t](ws, m);
        if (room) broadcast(room);
      } else if (ws.player && Object.hasOwn(inRoom, m.t)) {
        const { room, player } = ws;
        const before = player.outSince;
        player.lastMsg = Date.now();
        inRoom[m.t](room, player, m, Date.now());
        if (!QUIET.has(m.t)) broadcast(room);
        else if (before !== player.outSince) tell(ws, room.view(player, Date.now()));
      }
    } catch (e) {
      if (!(e instanceof GameError)) console.error(e);
      tell(ws, { t: 'error', msg: e instanceof GameError ? e.message : 'Something went wrong. Try again.' });
    }
  });
});

let beat = 0;
setInterval(() => {
  const now = Date.now();
  beat++;
  for (const room of rooms.values()) {
    const { phase, feedId, hostId } = room;
    room.tick(now);
    const changed = phase !== room.phase || feedId !== room.feedId || hostId !== room.hostId;
    if (changed || (beat % 2 === 0 && (room.playing || beat % 6 === 0))) broadcast(room);
    if (room.list.some((p) => p.online)) room.emptySince = now;
    else if (now - room.emptySince > EMPTY_ROOM_MS) rooms.delete(room.code);
  }
  if (beat % 2 === 0) for (const ws of wss.clients) ws.count = 0;
  if (beat % 40 === 0) {
    for (const ws of wss.clients) {
      if (!ws.isUp) { ws.terminate(); continue; }
      ws.isUp = false;
      ws.ping();
    }
  }
}, 500);

server.listen(PORT, HOST, () => console.log(`Hunter Run is on http://localhost:${PORT}`));
