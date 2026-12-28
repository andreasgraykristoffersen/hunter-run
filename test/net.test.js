'use strict';
// Plays through the real host and player code with a pretend relay, no internet needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Net = require('../docs/net');
const { makeHost } = require('../docs/host');

function pretendRelays() {
  const all = new Set();
  const seen = [];
  return {
    seen,
    connect(url) {
      const c = new EventEmitter();
      const topics = new Set();
      Object.assign(c, {
        connected: false,
        subscribe(t, cb) { topics.add(t); cb(null); },
        publish(t, data) {
          seen.push(data);
          for (const o of all) if (o.url === url && o.topics.has(t)) setTimeout(() => o.c.emit('message', t, Buffer.from(data)), 1);
        },
        end() { c.connected = false; all.delete(entry); },
      });
      const entry = { url, c, topics };
      setTimeout(() => { all.add(entry); c.connected = true; c.emit('connect'); }, 5);
      return c;
    },
  };
}
const until = async (check, what, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (check()) return;
    await new Promise((r) => { setTimeout(r, 20); });
  }
  assert.fail(`never happened: ${what}`);
};
async function player(mqtt, code, first, cid = Net.randomHex(8)) {
  const p = { cid, got: [], state: null };
  p.link = await Net.playerLink({
    mqtt, code, cid,
    onOpen: () => p.link ? p.link.send(p.token ? { t: 'resume', token: p.token } : first) : setTimeout(() => p.link.send(first), 5),
    onMessage: (m) => { p.got.push(m); if (m.t === 'state') p.state = m; if (m.token) p.token = m.token; },
  });
  return p;
}

test('host and players: join, play, host restart, close', async (t) => {
  const mqtt = pretendRelays();
  let saved;
  let mine = null;
  const opts = { mqtt, onMessage: (m) => { if (m.t === 'state') mine = m; }, save: (r) => { saved = r && JSON.parse(JSON.stringify(r)); } };
  let host = await makeHost({ ...opts, name: 'Host' });
  t.after(() => host.close());
  const code = host.room.code;
  assert.match(code, /^[A-Z]{6}$/);
  const [a, b] = await Promise.all(['Maja', 'Oskar'].map((name) => player(mqtt, code, { t: 'join', name })));
  t.after(() => { a.link.close(); b.link.close(); });
  await until(() => a.state && mine.players.length === 3, 'both joined');

  a.link.send({ t: 'settings', settings: { outSec: 60 } });
  await until(() => a.got.some((m) => m.t === 'error' && /host/.test(m.msg)), 'player cannot change settings');
  const center = { lat: 55.7, lng: 12.5 };
  host.send({ t: 'border', border: { type: 'circle', center, radius: 200 } });
  host.send({ t: 'pos', ...center, acc: 5 });
  a.link.send({ t: 'pos', ...center, acc: 5 });
  b.link.send({ t: 'pos', ...center, acc: 5 });
  await until(() => mine.players.every((p) => p.gps), 'positions arrive');
  host.send({ t: 'start' });
  await until(() => a.state.phase === 'hiding' && b.state.phase === 'hiding', 'start reaches everyone');

  const before = JSON.stringify(a.state.players.map((p) => [p.id, p.role]));
  host.close();
  host = await makeHost({ ...opts, saved });
  a.state = b.state = null;
  const walk = setInterval(() => [a, b].forEach((p) => p.link.send({ t: 'pos', ...center, acc: 5 })), 300); // phones keep sending
  t.after(() => clearInterval(walk));
  await until(() => a.state && b.state, 'players find the restarted host');
  assert.equal(JSON.stringify(a.state.players.map((p) => [p.id, p.role])), before);

  const text = mqtt.seen.join('');
  assert.ok(!/Maja|Oskar|55\.7|token/.test(text), 'relay sees no names or positions');
  host.send({ t: 'leave' });
  await until(() => a.got.some((m) => m.t === 'gone') && b.got.some((m) => m.t === 'gone'), 'players hear that the room closed');
  assert.equal(saved, null);
});

test('a kicked or unknown player is told', async (t) => {
  const mqtt = pretendRelays();
  const host = await makeHost({ mqtt, name: 'Host', onMessage() {} });
  t.after(() => host.close());
  const a = await player(mqtt, host.room.code, { t: 'join', name: 'Maja' });
  t.after(() => a.link.close());
  await until(() => a.token, 'joined');
  host.send({ t: 'kick', id: host.room.list[1].id });
  await until(() => a.got.some((m) => m.t === 'gone' && /removed/.test(m.msg)), 'kick notice');
  const x = await player(mqtt, host.room.code, { t: 'resume', token: 'wrong' });
  t.after(() => x.link.close());
  await until(() => x.got.some((m) => m.t === 'gone'), 'wrong token refused');
});
