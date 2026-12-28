'use strict';
// All game rules live here. No network code, and the clock is passed in, so the rules can be tested.
(() => {
const randomInt = (n) => Math.floor((crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32) * n);
const randomId = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');

const DEFAULTS = {
  hideSec: 120, // head start for runners
  pingSec: 120, // how often hunters see where runners are
  outSec: 5, // seconds a runner may be outside the border
  gameMin: 30, // hunting time
  hunters: 1, // hunters picked at the start
  tagRange: 30, // meters a hunter must be within to tag
  runnersSeeHunters: false,
};
const LIMITS = {
  hideSec: [10, 3600],
  pingSec: [15, 3600],
  outSec: [1, 300],
  gameMin: [1, 480],
  hunters: [1, 20],
  tagRange: [5, 500],
};
const MAX_PLAYERS = 30;
const TAG_ANSWER_MS = 15000;
const TAG_COOLDOWN_MS = 5000;
const LOST_MS = 20000;

class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };

// ---------- geometry (flat-earth maths is accurate enough at this size) ----------
const M_PER_DEG = 111320;
function toXY(p, o) {
  return [(p.lng - o.lng) * M_PER_DEG * Math.cos((o.lat * Math.PI) / 180), (p.lat - o.lat) * M_PER_DEG];
}
function distance(a, b) {
  const [x, y] = toXY(a, b);
  return Math.hypot(x, y);
}
// Meters outside the border. 0 means inside.
function metersOutside(border, pos) {
  if (border.type === 'circle') return Math.max(0, distance(pos, border.center) - border.radius);
  const pts = border.points.map((p) => toXY(p, pos));
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > 0 !== yj > 0 && 0 < ((xj - xi) * (0 - yi)) / (yj - yi) + xi) inside = !inside;
    const dx = xj - xi;
    const dy = yj - yi;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(xi * dx + yi * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(xi + t * dx, yi + t * dy));
  }
  return inside ? 0 : best;
}
// GPS wobbles, so allow a few meters of slack when the phone says it is unsure.
// Above ROUGH meters the phone is only guessing, so it must be outside by more than the whole guess.
const ROUGH = 100;
const borderSlack = (pos) => (pos.acc > ROUGH ? pos.acc : Math.min(10, (pos.acc || 0) * 0.5));

// ---------- cleaning what phones send ----------
function cleanName(v) {
  const s = String(v ?? '').replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim();
  return [...s].slice(0, 16).join('') || fail('Write your name first.');
}
function cleanPoint(p) {
  const lat = Number(p?.lat);
  const lng = Number(p?.lng);
  if (p?.lat == null || p?.lng == null || !(Math.abs(lat) <= 85) || !(Math.abs(lng) <= 180)) fail('Bad map point.');
  return { lat, lng };
}
function cleanBorder(b) {
  if (b?.type === 'circle') {
    const radius = Number(b.radius);
    if (!(radius >= 20 && radius <= 20000)) fail('Border size must be 20 m to 20 km.');
    return { type: 'circle', center: cleanPoint(b.center), radius: Math.round(radius) };
  }
  if (b?.type === 'poly' && Array.isArray(b.points)) {
    if (b.points.length < 3) fail('Border needs at least 3 corners.');
    if (b.points.length > 60) fail('Border can have up to 60 corners.');
    return { type: 'poly', points: b.points.map(cleanPoint) };
  }
  return fail('Bad border.');
}
function cleanSettings(old, s) {
  const out = { ...old };
  for (const [key, [lo, hi]] of Object.entries(LIMITS)) {
    if (s?.[key] === undefined) continue;
    const n = Math.round(Number(s[key]));
    if (Number.isFinite(n)) out[key] = Math.max(lo, Math.min(hi, n));
  }
  if (typeof s?.runnersSeeHunters === 'boolean') out.runnersSeeHunters = s.runnersSeeHunters;
  return out;
}

// ---------- room ----------
class Room {
  constructor(code) {
    this.code = code;
    this.phase = 'lobby'; // lobby -> hiding -> hunting -> ended
    this.settings = { ...DEFAULTS };
    this.border = null;
    this.players = new Map();
    this.hostId = null;
    this.feed = [];
    this.feedId = 0;
    this.seen = [];
    this.result = null;
  }

  toJSON() { return { ...this, players: this.list }; }
  static fromJSON(o) {
    const room = Object.assign(new Room(o.code), o);
    room.players = new Map(o.players.map((p) => [p.id, p]));
    return room;
  }

  get list() { return [...this.players.values()]; }
  get runners() { return this.list.filter((p) => p.role === 'runner'); }
  get hunters() { return this.list.filter((p) => p.role === 'hunter'); }
  get playing() { return this.phase === 'hiding' || this.phase === 'hunting'; }

  say(now, text, kind = 'info', to = 'all') {
    this.feed.push({ id: ++this.feedId, t: now, text, kind, to });
    if (this.feed.length > 20) this.feed.shift();
  }

  join(rawName, now) {
    if (this.playing) fail('This game has already started. Join when the round is over.');
    if (this.players.size >= MAX_PLAYERS) fail('This room is full.');
    const base = cleanName(rawName);
    const taken = new Set(this.list.map((p) => p.name.toLowerCase()));
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} ${i}`;
    const p = {
      id: randomId(5),
      token: randomId(16),
      name,
      role: null,
      online: true,
      lastMsg: now,
      pos: null,
      outSince: null,
      exposed: false,
      tag: null,
      nextTagAt: 0,
      caughtAt: null,
      caughtBy: null,
      wasRunner: false,
      lastSeen: null,
    };
    this.players.set(p.id, p);
    if (!this.hostId) this.hostId = p.id;
    this.say(now, `${name} joined`);
    return p;
  }

  setOnline(p, online, now) {
    p.online = online;
    p.lastMsg = now;
  }

  isLost(p, now) { return !p.online || now - p.lastMsg > LOST_MS; }

  leave(id, now, kicked = false) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    this.seen = this.seen.filter((s) => s.id !== id);
    this.say(now, kicked ? `${p.name} was removed` : `${p.name} left`);
    if (this.hostId === id) this.passHost(now);
    if (!this.playing) return;
    if (this.players.size < 2) return this.end(now, 'stopped');
    if (this.hunters.length === 0 && this.runners.length > 1) {
      const next = this.runners[randomInt(this.runners.length)];
      this.makeHunter(next);
      this.say(now, `No hunters left. ${next.name} is the new hunter`, 'caught');
    }
    this.checkWin(now);
  }

  passHost(now) {
    const next = this.list.find((p) => p.online && p.id !== this.hostId) || this.list[0];
    this.hostId = next ? next.id : null;
    if (next) this.say(now, `${next.name} is now the host`);
  }

  needHost(p) { if (p.id !== this.hostId) fail('Only the host can do that.'); }
  needLobby() { if (this.phase !== 'lobby') fail('You can only change this before the game.'); }

  start(p, now) {
    this.needHost(p);
    this.needLobby();
    if (!this.border) fail('Draw the border first.');
    if (this.players.size < 2) fail('You need at least 2 players.');
    if (this.settings.hunters >= this.players.size) fail('Too many hunters. There must be at least 1 runner.');
    const order = this.list;
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    order.forEach((q, i) => {
      const hunter = i < this.settings.hunters;
      Object.assign(q, {
        role: hunter ? 'hunter' : 'runner', wasRunner: !hunter, outSince: null, exposed: false,
        tag: null, nextTagAt: 0, caughtAt: null, caughtBy: null, lastSeen: null,
      });
    });
    this.seen = [];
    this.result = null;
    this.phase = 'hiding';
    this.startedAt = now;
    this.huntAt = now + this.settings.hideSec * 1000;
    this.nextPing = this.huntAt + this.settings.pingSec * 1000;
    this.endsAt = this.huntAt + this.settings.gameMin * 60000;
    this.say(now, `Hunter: ${this.hunters.map((h) => h.name).join(', ')}`, 'start');
  }

  setPos(p, msg, now) {
    const pt = cleanPoint(msg);
    const acc = Math.max(0, Math.min(5000, Number(msg.acc) || 0));
    p.pos = { ...pt, acc, t: now };
    if (this.playing) this.checkBorder(p, now);
  }

  checkBorder(p, now) {
    if (p.role !== 'runner' || !p.pos) return;
    const out = metersOutside(this.border, p.pos) > borderSlack(p.pos);
    if (!out) {
      p.outSince = null;
      p.exposed = false;
      return;
    }
    if (p.outSince === null) p.outSince = now;
    if (!p.exposed && now - p.outSince >= this.settings.outSec * 1000) {
      p.exposed = true;
      this.say(now, `${p.name} is outside the border. Live on your map!`, 'out', 'hunter');
    }
  }

  makeHunter(p) {
    Object.assign(p, { role: 'hunter', outSince: null, exposed: false, tag: null, lastSeen: null });
    this.seen = this.seen.filter((s) => s.id !== p.id);
  }

  catchRunner(p, byName, now) {
    this.makeHunter(p);
    p.caughtAt = now;
    p.caughtBy = byName;
    this.say(now, byName ? `${byName} caught ${p.name}. ${p.name} is now a hunter` : `${p.name} got caught and is now a hunter`, 'caught');
    this.checkWin(now);
  }

  askTag(hunter, targetId, now) {
    if (this.phase !== 'hunting') fail('Wait until the hunt starts.');
    if (hunter.role !== 'hunter') fail('Only hunters can tag.');
    if (now < hunter.nextTagAt) fail('Wait a few seconds before you tag again.');
    const target = this.players.get(targetId);
    if (!target || target.role !== 'runner') fail('That player is not a runner.');
    if (target.tag) fail(`${target.name} is already answering a tag.`);
    if (!hunter.pos) fail('Your GPS is not working yet.');
    hunter.nextTagAt = now + TAG_COOLDOWN_MS;
    // Both phones can be a few meters wrong, so add their own error to the range (max 30 m).
    const slack = target.pos ? Math.min(30, (hunter.pos.acc || 0) + (target.pos.acc || 0)) : 0;
    if (!target.pos || distance(hunter.pos, target.pos) > this.settings.tagRange + slack) {
      fail(`Your phone says you are too far from ${target.name}. Go closer, or let ${target.name} press “I got tagged”.`);
    }
    target.tag = { by: hunter.id, name: hunter.name, until: now + TAG_ANSWER_MS };
  }

  answerTag(p, yes, now) {
    if (!p.tag) return;
    const { name } = p.tag;
    p.tag = null;
    if (yes) this.catchRunner(p, name, now);
    else this.say(now, `${p.name} says ${name} did not tag them`, 'info', 'hunter');
  }

  selfCaught(p, now) {
    if (this.phase !== 'hunting') fail('Wait until the hunt starts.');
    if (p.role !== 'runner') fail('You are already a hunter.');
    this.catchRunner(p, p.tag?.name || null, now);
  }

  checkWin(now) { if (this.playing && this.runners.length === 0) this.end(now, 'hunters'); }

  end(now, winner) {
    const ran = this.list.filter((p) => p.wasRunner);
    this.result = {
      winner,
      board: ran
        .map((p) => ({ name: p.name, caught: p.caughtAt !== null, by: p.caughtBy, sec: Math.round(((p.caughtAt ?? now) - this.startedAt) / 1000) }))
        .sort((a, b) => a.caught - b.caught || b.sec - a.sec),
      firstHunters: this.list.filter((p) => !p.wasRunner).map((p) => p.name),
    };
    this.phase = 'ended';
    this.seen = [];
    for (const p of this.list) Object.assign(p, { outSince: null, exposed: false, tag: null, lastSeen: null });
  }

  backToLobby(p) {
    this.needHost(p);
    if (this.phase !== 'ended') fail('The game is not over.');
    this.phase = 'lobby';
    this.result = null;
    for (const q of this.list) Object.assign(q, { role: null, wasRunner: false, caughtAt: null, caughtBy: null });
  }

  ping(now) {
    this.seen = this.runners.filter((p) => p.pos).map((p) => {
      p.lastSeen = { lat: p.pos.lat, lng: p.pos.lng, t: now };
      return { id: p.id, name: p.name, lat: p.pos.lat, lng: p.pos.lng, t: p.pos.t, lost: this.isLost(p, now) };
    });
    this.say(now, 'New runner spots on your map', 'ping', 'hunter');
    this.say(now, 'Hunters just saw where you are. Move!', 'ping', 'runner');
  }

  // Runs twice a second.
  tick(now) {
    if (!this.playing) return;
    if (this.phase === 'hiding' && now >= this.huntAt) {
      this.phase = 'hunting';
      this.say(now, 'The hunt is on!', 'start');
    }
    for (const p of this.runners) {
      this.checkBorder(p, now);
      if (p.tag && now >= p.tag.until) this.catchRunner(p, p.tag.name, now);
      if (!this.playing) return;
    }
    if (now >= this.endsAt) return this.end(now, 'runners');
    if (now >= this.nextPing) {
      this.ping(now);
      const step = this.settings.pingSec * 1000;
      while (this.nextPing <= now) this.nextPing += step;
    }
  }

  // What one player is allowed to know. Runner positions reach hunters only through pings or while exposed.
  view(me, now) {
    const v = {
      t: 'state', now, code: this.code, phase: this.phase, hostId: this.hostId, you: me.id,
      settings: this.settings, border: this.border, result: this.result,
      players: this.list.map((p) => ({ id: p.id, name: p.name, role: p.role, online: !this.isLost(p, now), gps: !!p.pos, rough: !!p.pos && p.pos.acc > ROUGH, tagged: !!p.tag })),
      feed: this.feed.filter((f) => f.to === 'all' || f.to === me.role).slice(-6).map(({ id, text, kind }) => ({ id, text, kind })),
    };
    if (!this.playing) return v;
    v.huntAt = this.huntAt;
    v.nextPing = this.nextPing;
    v.endsAt = this.endsAt;
    const spot = (p) => ({ id: p.id, name: p.name, lat: p.pos.lat, lng: p.pos.lng, t: p.pos.t, lost: this.isLost(p, now) });
    if (me.role === 'hunter') {
      v.live = this.runners.filter((p) => p.exposed && p.pos).map(spot);
      const liveIds = new Set(v.live.map((s) => s.id));
      v.seen = this.seen.filter((s) => !liveIds.has(s.id));
      v.asking = this.runners.filter((p) => p.tag?.by === me.id).map((p) => ({ name: p.name, until: p.tag.until }));
    } else {
      v.outSince = me.outSince;
      v.exposed = me.exposed;
      v.tag = me.tag && { name: me.tag.name, until: me.tag.until };
      v.lastSeen = me.lastSeen;
    }
    if (me.role === 'hunter' || this.settings.runnersSeeHunters) {
      v.hunters = this.hunters.filter((p) => p.id !== me.id && p.pos).map(spot);
    }
    return v;
  }
}

const Rules = { Room, GameError, cleanBorder, cleanSettings, metersOutside };
if (typeof module !== 'undefined') module.exports = Rules; else window.Rules = Rules;
})();
