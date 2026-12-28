'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Room, GameError, cleanBorder, cleanSettings, metersOutside } = require('../docs/game');

const C = { lat: 55.68, lng: 12.57 };
const at = (east, north = 0, acc = 0) => ({ lat: C.lat + north / 111320, lng: C.lng + east / (111320 * Math.cos((C.lat * Math.PI) / 180)), acc });
const circle = { type: 'circle', center: C, radius: 200 };

function game(n = 3, settings = {}) {
  const room = new Room('TEST', 0);
  const ps = Array.from({ length: n }, (_, i) => room.join(`P${i}`, 0));
  room.border = cleanBorder(circle);
  room.settings = cleanSettings(room.settings, settings);
  room.start(ps[0], 0);
  for (const p of ps) room.setPos(p, at(0), 0);
  return { room, hunter: room.hunters[0], runners: room.runners };
}

test('start picks the set number of hunters, the rest are runners', () => {
  const { room } = game(5, { hunters: 2 });
  assert.equal(room.hunters.length, 2);
  assert.equal(room.runners.length, 3);
});

test('every player gets picked as hunter sometimes', () => {
  const names = new Set();
  for (let i = 0; i < 200; i++) names.add(game(3).hunter.name);
  assert.equal(names.size, 3);
});

test('start needs border, players, a runner and the host', () => {
  const room = new Room('TEST', 0);
  const a = room.join('A', 0);
  assert.throws(() => room.start(a, 0), /border/);
  room.border = circle;
  assert.throws(() => room.start(a, 0), /2 players/);
  const b = room.join('B', 0);
  assert.throws(() => room.start(b, 0), /host/);
  room.settings.hunters = 2;
  assert.throws(() => room.start(a, 0), /Too many hunters/);
});

test('hunters get runner spots only every ping, frozen in place', () => {
  const { room, hunter, runners } = game();
  room.setPos(runners[0], at(50), 100000);
  room.tick(120000);
  assert.equal(room.phase, 'hunting');
  assert.deepEqual(room.view(hunter, 120000).seen, []);
  room.tick(239500);
  assert.deepEqual(room.view(hunter, 239500).seen, []);
  room.tick(240000);
  const spot = () => room.view(hunter, 240000).seen.find((s) => s.id === runners[0].id);
  assert.equal(spot().lng, at(50).lng);
  room.setPos(runners[0], at(-90), 250000);
  room.tick(250000);
  assert.equal(spot().lng, at(50).lng, 'spot does not move between pings');
  room.tick(360000);
  assert.equal(spot().lng, at(-90).lng);
});

test('runner view never holds other runners or hunters positions', () => {
  const { room, runners } = game();
  room.tick(240000);
  const v = room.view(runners[0], 240000);
  assert.equal(v.seen, undefined);
  assert.equal(v.live, undefined);
  assert.equal(v.hunters, undefined);
  assert.ok(v.players.every((p) => !('pos' in p) && !('lat' in p) && !('token' in p)));
});

test('outside border: 5 seconds, then live until back inside', () => {
  const { room, hunter, runners: [r] } = game();
  room.setPos(r, at(260), 10000);
  room.tick(14900);
  assert.deepEqual(room.view(hunter, 14900).live, []);
  room.tick(15000);
  assert.equal(room.view(hunter, 15000).live[0].id, r.id);
  room.setPos(r, at(300), 16000);
  assert.equal(room.view(hunter, 16000).live[0].lng, at(300).lng, 'moves live');
  room.setPos(r, at(100), 17000);
  assert.deepEqual(room.view(hunter, 17000).live, []);
});

test('coming back in time resets the countdown', () => {
  const { room, hunter, runners: [r] } = game();
  room.setPos(r, at(260), 10000);
  room.setPos(r, at(100), 14000);
  room.setPos(r, at(260), 15000);
  room.tick(19000);
  assert.deepEqual(room.view(hunter, 19000).live, []);
  room.tick(20000);
  assert.equal(room.view(hunter, 20000).live.length, 1);
});

test('tagged runner becomes hunter and last catch ends the game', () => {
  const { room, hunter, runners: [a, b] } = game();
  assert.throws(() => room.askTag(hunter, a.id, 1000), /hunt starts/);
  room.tick(120000);
  room.askTag(hunter, a.id, 121000);
  assert.equal(room.view(a, 121000).tag.name, hunter.name);
  room.answerTag(a, true, 122000);
  assert.equal(a.role, 'hunter');
  room.askTag(a, b.id, 123000);
  room.tick(138000); // no answer counts as tagged
  assert.equal(b.role, 'hunter');
  assert.equal(room.phase, 'ended');
  assert.equal(room.result.winner, 'hunters');
  assert.deepEqual(room.result.board.map((x) => x.name), [b.name, a.name]);
});

test('tag from far away fails, and a runner can say no', () => {
  const { room, hunter, runners: [a] } = game();
  room.tick(120000);
  room.setPos(a, at(100), 120000);
  assert.throws(() => room.askTag(hunter, a.id, 121000), /too far/);
  assert.throws(() => room.askTag(hunter, a.id, 122000), /few seconds/);
  room.setPos(a, at(20), 126000);
  room.askTag(hunter, a.id, 127000);
  room.answerTag(a, false, 128000);
  assert.equal(a.role, 'runner');
});

test('runners win when time is up', () => {
  const { room } = game(3, { gameMin: 1 });
  room.tick(120000);
  room.tick(180000);
  assert.equal(room.result.winner, 'runners');
});

test('last hunter leaving picks a new one, last runner leaving ends it', () => {
  const { room, hunter } = game(4);
  room.leave(hunter.id, 1000);
  assert.equal(room.hunters.length, 1);
  assert.equal(room.runners.length, 2);
  for (const r of room.runners) room.leave(r.id, 2000);
  assert.equal(room.phase, 'ended');
});

test('new round resets everyone', () => {
  const { room } = game();
  const host = room.players.get(room.hostId);
  room.end(5000, 'stopped');
  room.backToLobby(host);
  assert.ok(room.list.every((p) => p.role === null));
  room.start(host, 6000);
  assert.equal(room.hunters.length, 1);
});

test('drawn border works, dents included', () => {
  const L = cleanBorder({ type: 'poly', points: [at(0, 0), at(100, 0), at(100, 50), at(50, 50), at(50, 100), at(0, 100)] });
  assert.equal(metersOutside(L, at(25, 25)), 0);
  assert.equal(metersOutside(L, at(25, 75)), 0);
  assert.ok(Math.abs(metersOutside(L, at(70, 70)) - 20) < 0.5);
  assert.ok(Math.abs(metersOutside(L, at(-30, 50)) - 30) < 0.5);
});

test('bad input is refused', () => {
  const room = new Room('TEST', 0);
  assert.throws(() => room.join('  ', 0), GameError);
  assert.throws(() => cleanBorder({ type: 'poly', points: [C, C] }), /3 corners/);
  assert.throws(() => cleanBorder({ type: 'circle', center: { lat: 'x', lng: 1 }, radius: 100 }), GameError);
  assert.equal(cleanSettings(room.settings, { outSec: -5, pingSec: 'abc' }).outSec, 1);
  assert.equal(cleanSettings(room.settings, { pingSec: 'abc' }).pingSec, 120);
  assert.equal(room.join('Bo', 0).name, 'Bo');
  assert.equal(room.join('bo', 0).name, 'bo 2');
});

test('a saved room goes on where it stopped', () => {
  const { room, hunter } = game();
  room.tick(240000);
  const back = Room.fromJSON(JSON.parse(JSON.stringify(room)));
  assert.deepEqual(back.view(back.players.get(hunter.id), 240000), room.view(hunter, 240000));
  back.tick(360000);
  assert.equal(back.nextPing, 480000);
});

test('a rough position does not put you outside unless it surely is', () => {
  const { room, runners: [r] } = game();
  room.setPos(r, at(600, 0, 2000), 1000);
  assert.equal(r.outSince, null, 'could still be inside');
  assert.equal(room.view(r, 1000).players.find((p) => p.id === r.id).rough, true);
  room.setPos(r, at(3000, 0, 2000), 2000);
  assert.equal(r.outSince, 2000, 'cannot be inside');
  room.setPos(r, at(0, 0, 5), 3000);
  assert.equal(r.outSince, null);
  assert.equal(room.view(r, 3000).players.find((p) => p.id === r.id).rough, false);
});

test('a tag shows right away, and goes away again when the runner says no', () => {
  const { room, hunter, runners: [r, other] } = game();
  room.tick(120000);
  const marked = (p) => room.view(p, 121000).players.filter((q) => q.tagged).map((q) => q.id);
  room.askTag(hunter, r.id, 121000);
  assert.deepEqual(marked(hunter), [r.id]);
  assert.deepEqual(marked(other), [r.id]);
  assert.deepEqual(room.view(hunter, 121000).asking, [{ name: r.name, until: 136000 }]);
  assert.equal(room.view(other, 121000).asking, undefined);
  room.answerTag(r, false, 122000);
  assert.deepEqual(marked(hunter), []);
  assert.deepEqual(room.view(hunter, 122000).asking, []);
  assert.equal(r.role, 'runner');
});
