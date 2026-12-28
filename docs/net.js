'use strict';
// Sends encrypted messages between the host's phone and the players through free public MQTT relays.
// The relays only see scrambled data. The room code opens the first contact, and after that every
// player has a private key with the host, so players cannot read each other's positions either.
(() => {
  const RELAYS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
  const SILENCE_MS = 10000; // the host is heard at least every 4 seconds
  const te = new TextEncoder();
  const td = new TextDecoder();
  const toB64 = (buf) => btoa(Array.from(new Uint8Array(buf), (b) => String.fromCharCode(b)).join(''));
  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const randomHex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');

  async function roomKeys(code) {
    const raw = await crypto.subtle.importKey('raw', te.encode(code), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode('hunter-run-room'), iterations: 300000 }, raw, 384));
    return {
      key: await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']),
      base: `hunter-run/${Array.from(bits.slice(32), (b) => b.toString(16).padStart(2, '0')).join('')}`,
    };
  }
  const EC = { name: 'ECDH', namedCurve: 'P-256' };
  async function newPair() {
    const pair = await crypto.subtle.generateKey(EC, false, ['deriveKey']);
    return { secret: pair.privateKey, pub: toB64(await crypto.subtle.exportKey('raw', pair.publicKey)) };
  }
  async function sharedKey(secret, pub) {
    const theirs = await crypto.subtle.importKey('raw', fromB64(pub), EC, false, []);
    return crypto.subtle.deriveKey({ name: 'ECDH', public: theirs }, secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(key, from, first, msg) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(msg)));
    return JSON.stringify({ f: from, r: first ? 1 : 0, i: toB64(iv), d: toB64(data) });
  }
  const open = async (key, env) => JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(env.i) }, key, fromB64(env.d))));
  // Runs async jobs one at a time, so messages keep their order. A bad message is skipped.
  function queue() {
    let last = Promise.resolve();
    return (job) => { last = last.then(job).catch(() => {}); return last; };
  }
  function dial(mqtt, url, topic, onUp, onMsg) {
    const c = mqtt.connect(url, { reconnectPeriod: 2000, connectTimeout: 10000, keepalive: 30, clean: true, resubscribe: false, timerVariant: 'native' });
    c.on('connect', () => c.subscribe(topic, (err) => { if (!err) onUp(c); }));
    c.on('message', (_, data) => { if (data.length < 20000) onMsg(c, data); });
    c.on('error', () => {});
    return c;
  }

  // The host's side: many players.
  async function hostLink({ mqtt, code, onMessage, onUp = () => {} }) {
    const { key: roomKey, base } = await roomKeys(code);
    const pair = await newPair();
    const peers = new Map(); // player link id -> { key, relay }
    const asked = new Map();
    const receive = queue();
    const transmit = queue();
    const post = (relay, cid, key, first, msg) => transmit(async () => { relay.publish(`${base}/p/${cid}`, await seal(key, 'host', first, msg)); });
    const relays = RELAYS.map((url) => dial(mqtt, url, `${base}/host`, onUp, (relay, data) => receive(async () => {
      const env = JSON.parse(td.decode(data));
      const cid = String(env.f);
      if (!/^[0-9a-f]{16}$/.test(cid)) return;
      if (env.r) {
        const m = await open(roomKey, env);
        if (m.t !== 'hello') return;
        if (peers.size > 200) peers.delete(peers.keys().next().value);
        peers.set(cid, { key: await sharedKey(pair.secret, m.pub), relay });
        post(relay, cid, roomKey, true, { t: 'welcome', pub: pair.pub });
        return;
      }
      const peer = peers.get(cid);
      if (!peer) { // the host's phone restarted and forgot the key
        if (Date.now() - (asked.get(cid) || 0) < 2000) return;
        if (asked.size > 200) asked.clear();
        asked.set(cid, Date.now());
        post(relay, cid, roomKey, true, { t: 'who' });
        return;
      }
      const m = await open(peer.key, env);
      peer.relay = relay;
      onMessage(cid, m);
    })));
    return {
      send(cid, msg) { const p = peers.get(cid); if (p) post(p.relay, cid, p.key, false, msg); },
      isUp: () => relays.some((r) => r.connected),
      close() { transmit(() => new Promise((ok) => { setTimeout(ok, 300); })).then(() => relays.forEach((r) => r.end(true))); },
    };
  }

  // A player's side: one host. Tries all relays and keeps the first one where the host answers.
  async function playerLink({ mqtt, code, cid, onOpen, onMessage, onLost = () => {} }) {
    const { key: roomKey, base } = await roomKeys(code);
    const receive = queue();
    const transmit = queue();
    let pair = await newPair();
    let relays = [];
    let relay = null; // the chosen one
    let key = null;
    let lastIn = 0;
    let closed = false;
    const hello = (r) => transmit(async () => { if (r.connected) r.publish(`${base}/host`, await seal(roomKey, cid, true, { t: 'hello', pub: pair.pub })); });
    function search() {
      relays.forEach((r) => r.end(true));
      relay = key = null;
      relays = RELAYS.map((url) => dial(mqtt, url, `${base}/p/${cid}`, (r) => { if (!key) hello(r); }, (r, data) => receive(async () => {
        if (closed || !relays.includes(r)) return;
        const env = JSON.parse(td.decode(data));
        if (!env.r) {
          if (!key || r !== relay) return;
          const m = await open(key, env);
          lastIn = Date.now();
          onMessage(m);
          return;
        }
        const m = await open(roomKey, env);
        if (m.t === 'who' && key) { key = null; hello(r); }
        if (m.t !== 'welcome' || key) return;
        key = await sharedKey(pair.secret, m.pub);
        relay = r;
        lastIn = Date.now();
        relays.filter((x) => x !== r).forEach((x) => x.end(true));
        relays = [r];
        onOpen();
      })));
    }
    search();
    const timer = setInterval(() => {
      if (!key) relays.forEach(hello);
      else if (Date.now() - lastIn > SILENCE_MS) { onLost(); search(); }
    }, 2000);
    return {
      send(msg) {
        if (!key || !relay.connected) return false;
        const k = key;
        const r = relay;
        transmit(async () => { r.publish(`${base}/host`, await seal(k, cid, false, msg)); });
        return true;
      },
      close() { closed = true; clearInterval(timer); transmit(() => new Promise((ok) => { setTimeout(ok, 300); })).then(() => relays.forEach((r) => r.end(true))); },
    };
  }

  const Net = { hostLink, playerLink, randomHex, RELAYS };
  if (typeof module !== 'undefined') module.exports = Net; else window.Net = Net;
})();
