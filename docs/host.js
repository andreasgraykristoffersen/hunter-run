'use strict';
// Runs the room on the host's phone: takes messages from players, applies the rules, sends everyone their view.
(() => {
  const { Room, GameError, cleanBorder, cleanSettings } = typeof module !== 'undefined' ? require('./game') : window.Rules;
  const Net = typeof module !== 'undefined' ? require('./net') : window.Net;
  const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const newCode = () => Array.from(crypto.getRandomValues(new Uint32Array(6)), (n) => LETTERS[n % LETTERS.length]).join('');

  // name: start a new room. saved: go on with a room from before a restart.
  async function makeHost({ mqtt, name, saved, onMessage, save = () => {}, stillMine = () => true }) {
    const room = saved ? Room.fromJSON(saved) : new Room(newCode());
    const me = saved ? room.players.get(room.hostId) : room.join(name, Date.now());
    const cidOf = new Map(); // player id -> link id
    const playerOf = new Map(); // link id -> player id
    const lastSent = new Map(); // player id -> { text, at }
    let closed = false;

    function sendView(p, now, always) {
      const cid = cidOf.get(p.id);
      if (!cid) return;
      const view = room.view(p, now);
      const text = JSON.stringify({ ...view, now: 0 });
      const last = lastSent.get(p.id);
      if (!always && last && last.text === text && now - last.at < 3500) return;
      lastSent.set(p.id, { text, at: now });
      link.send(cid, view);
    }
    function broadcast() {
      if (closed) return;
      const now = Date.now();
      room.setOnline(me, true, now);
      for (const p of room.list) if (p !== me) sendView(p, now, false);
      onMessage(room.view(me, now));
    }
    function attach(cid, p) {
      const old = cidOf.get(p.id);
      if (old && old !== cid) { playerOf.delete(old); link.send(old, { t: 'gone', keep: true, msg: 'You opened the game somewhere else.' }); }
      cidOf.set(p.id, cid);
      playerOf.set(cid, p.id);
      room.setOnline(p, true, Date.now());
      link.send(cid, { t: 'joined', code: room.code, token: p.token });
      sendView(p, Date.now(), true);
    }
    function drop(id, kicked) {
      const cid = cidOf.get(id);
      cidOf.delete(id);
      playerOf.delete(cid);
      lastSent.delete(id);
      room.leave(id, Date.now(), kicked);
      if (cid) link.send(cid, { t: 'gone', msg: kicked ? 'The host removed you from the room.' : '' });
    }
    const lobbyHost = (p) => { room.needHost(p); room.needLobby(); };
    const actions = {
      pos: (p, m, now) => room.setPos(p, m, now),
      alive() {},
      settings(p, m) { lobbyHost(p); room.settings = cleanSettings(room.settings, m.settings); },
      border(p, m) { lobbyHost(p); room.border = cleanBorder(m.border); },
      start: (p, m, now) => room.start(p, now),
      tag: (p, m, now) => room.askTag(p, m.id, now),
      answer: (p, m, now) => room.answerTag(p, m.yes === true, now),
      caught: (p, m, now) => room.selfCaught(p, now),
      end(p, m, now) { room.needHost(p); if (room.playing) room.end(now, 'stopped'); },
      again: (p) => room.backToLobby(p),
      kick(p, m) { room.needHost(p); if (m.id !== p.id && room.players.has(m.id)) drop(m.id, true); },
      leave(p) { if (p === me) close(); else drop(p.id, false); },
    };
    function run(p, m, reply) {
      if (!Object.hasOwn(actions, m.t)) return;
      const now = Date.now();
      const before = p.outSince;
      room.setOnline(p, true, now);
      try { actions[m.t](p, m, now); } catch (e) { fail(e, reply); return; }
      if (m.t !== 'pos' && m.t !== 'alive') { broadcast(); keep(); } else if (before !== p.outSince) {
        if (p === me) onMessage(room.view(me, now)); else sendView(p, now, true);
      }
    }
    function fail(e, reply) {
      if (!(e instanceof GameError)) console.error(e);
      reply({ t: 'error', msg: e instanceof GameError ? e.message : 'Something went wrong. Try again.' });
    }
    function fromPlayer(cid, m) {
      if (closed || !m || typeof m !== 'object') return;
      const reply = (x) => link.send(cid, x);
      const p = room.players.get(playerOf.get(cid));
      if (m.t === 'join') {
        try { attach(cid, p || room.join(m.name, Date.now())); broadcast(); keep(); } catch (e) { reply({ t: 'gone', msg: e instanceof GameError ? e.message : 'Could not join.' }); }
      } else if (m.t === 'resume') {
        const back = room.list.find((q) => q !== me && q.token === m.token);
        if (back) { attach(cid, back); broadcast(); } else reply({ t: 'gone', msg: 'You are not in that room anymore.' });
      } else if (p) run(p, m, reply);
      else if (m.t !== 'leave') reply({ t: 'gone', msg: 'You are not in that room anymore.' });
    }
    const keep = () => { if (!closed) save(room.toJSON()); };

    const link = await Net.hostLink({ mqtt, code: room.code, onMessage: fromPlayer });
    let beat = 0;
    const timer = setInterval(() => {
      if (!stillMine()) { stop(); onMessage({ t: 'gone', keep: true, msg: 'You opened the game somewhere else.' }); return; }
      const now = Date.now();
      beat++;
      const { phase, feedId } = room;
      room.setOnline(me, true, now);
      room.tick(now);
      if (phase !== room.phase || feedId !== room.feedId || beat % 4 === 0) broadcast();
      else if (beat % 2 === 0) onMessage(room.view(me, now));
      if (beat % 6 === 0) keep();
    }, 500);
    function stop() { closed = true; clearInterval(timer); link.close(); }
    function close() {
      for (const cid of cidOf.values()) link.send(cid, { t: 'gone', msg: 'The host closed the room.' });
      stop();
      save(null);
      onMessage({ t: 'gone' });
    }

    onMessage({ t: 'joined', code: room.code, host: true });
    broadcast();
    keep();
    return { send(m) { run(me, m, onMessage); return true; }, close: stop, isUp: link.isUp, room };
  }

  if (typeof module !== 'undefined') module.exports = { makeHost, newCode }; else window.makeHost = makeHost;
})();
