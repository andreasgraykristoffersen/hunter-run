'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const button = (text, cls, onClick) => {
  const b = el('button', cls, text);
  b.type = 'button';
  b.onclick = onClick;
  return b;
};

let S = null; // newest state from the server
let clockOffset = 0; // server clock minus this phone's clock
const serverNow = () => Date.now() + clockOffset;
const isHost = () => S && S.hostId === S.you;
const myRole = () => S?.players.find((p) => p.id === S.you)?.role;

const store = {
  // Other apps on the same github.io address share this storage, so our names start with hunter-run.
  get(k) { try { return JSON.parse(localStorage.getItem(`hunter-run:${k}`)); } catch { return null; } },
  set(k, v) { try { v === null ? localStorage.removeItem(`hunter-run:${k}`) : localStorage.setItem(`hunter-run:${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
};
let session = store.get('session');

const mmss = (sec) => {
  const s = Math.max(0, Math.ceil(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`;
};
const nice = (sec) => (sec < 60 ? `${sec} s` : sec % 60 ? mmss(sec) : `${sec / 60} min`);
const meters = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);
const ago = (t) => {
  const s = Math.max(0, Math.round((serverNow() - t) / 1000));
  return s < 60 ? `${s} s ago` : `${Math.floor(s / 60)} min ago`;
};

// ---------- screens ----------
let screen = 'home';
let editing = false;
function show(name) {
  if (name === screen) return;
  screen = name;
  for (const id of ['home', 'lobby', 'editor', 'game', 'over']) $(id).hidden = id !== name;
  window.scrollTo(0, 0);
}

function toast(text, bad) {
  const t = el('div', bad ? 'toast bad' : 'toast', text);
  $('toasts').append(t);
  while ($('toasts').children.length > 3) $('toasts').firstChild.remove();
  setTimeout(() => t.remove(), 4500);
}

let dialogKind = null;
function dialog(kind, { title, text = '', list = [], listClass = '', buttons, locked }) {
  dialogKind = kind;
  $('dlgTitle').textContent = title;
  $('dlgText').textContent = text;
  $('dlgList').className = listClass;
  $('dlgList').replaceChildren(...list);
  $('dlgBtns').replaceChildren(...buttons);
  $('dlg').oncancel = (e) => { if (locked) e.preventDefault(); };
  if (!$('dlg').open) $('dlg').showModal();
}
function closeDialog(kind) {
  if (kind && dialogKind !== kind) return;
  dialogKind = null;
  if ($('dlg').open) $('dlg').close();
}
$('dlg').addEventListener('close', () => { if (!$('dlg').open) dialogKind = null; });
const closeBtn = (text = 'Close') => button(text, 'btn', () => closeDialog());

function confirmBox(title, text, yes, onYes) {
  dialog('confirm', { title, text, buttons: [button(yes, 'btn danger', () => { closeDialog(); onYes(); }), closeBtn('Cancel')] });
}

// ---------- sound and buzz ----------
let audio = null;
document.addEventListener('pointerdown', () => {
  try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch { /* no sound */ }
  keepAwake();
});
function beep(freq, ms = 160, delay = 0) {
  if (!audio || audio.state !== 'running') return;
  const o = audio.createOscillator();
  const g = audio.createGain();
  const t = audio.currentTime + delay / 1000;
  o.type = 'square';
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.18, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + ms / 1000);
  o.connect(g).connect(audio.destination);
  o.start(t);
  o.stop(t + ms / 1000);
}
const buzz = (p) => { try { navigator.vibrate?.(p); } catch { /* not supported */ } };
const SOUNDS = {
  ping: () => { beep(880); beep(1320, 260, 180); buzz([200, 100, 200]); },
  start: () => { beep(520); beep(660, 160, 170); beep(880, 380, 340); buzz([400, 100, 400]); },
  caught: () => { beep(440, 220); beep(300, 380, 220); buzz([300, 100, 300]); },
  out: () => { beep(1100); beep(1100, 160, 220); buzz([150, 80, 150]); },
};

// ---------- keep the screen on, because phones stop GPS when it goes dark ----------
let wake = null;
async function keepAwake() {
  if (wake || !S || document.hidden || !navigator.wakeLock) return;
  try {
    wake = await navigator.wakeLock.request('screen');
    wake.addEventListener('release', () => { wake = null; });
  } catch { wake = null; }
}

// ---------- GPS ----------
let me = null; // {lat, lng, acc, at}
const ROUGH = 100; // meters. Worse than this is a guess from cell towers or Wi-Fi, not real GPS.
const isRough = () => !!me && me.acc > ROUGH;
let watchId = null;
let gpsError = '';
let lastSent = 0;
function startGps() {
  if (watchId !== null) return;
  if (!navigator.geolocation || !window.isSecureContext) {
    gpsError = 'This page cannot use GPS here. Open the game from an https link.';
    return renderGps();
  }
  watchId = navigator.geolocation.watchPosition((p) => {
    const fix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, at: Date.now() };
    gpsError = '';
    // Phones mix in rough guesses. Skip one that is only a blurrier version of the good spot we have.
    if (me && fix.acc > ROUGH && me.acc <= ROUGH && fix.at - me.at < 120000 && L.latLng(me).distanceTo(fix) <= fix.acc) return;
    me = fix;
    if (Date.now() - lastSent > 900) sendPos();
    renderGps();
    drawMe();
    editorGps();
  }, (e) => {
    if (e.code === 1) {
      gpsError = 'GPS is blocked. Allow location for this site in your phone settings, then open the game again.';
      stopGps();
    } else if (!me) gpsError = 'Cannot find you yet. Go outside and wait a moment.';
    renderGps();
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  renderGps();
}
function stopGps() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}
function sendPos() {
  if (!me || !S) return;
  lastSent = Date.now();
  send({ t: 'pos', lat: me.lat, lng: me.lng, acc: me.acc });
}
// A phone that stands still may get no new GPS fixes, so repeat the last one. It also tells the server we are here.
setInterval(() => {
  if (!S || Date.now() - lastSent < 3500) return;
  if (me) sendPos();
  else send({ t: 'alive' });
}, 1000);
const roughText = () => `This device only knows roughly where you are (within ${meters(me.acc)}).`;
const roughHelp = /Android/.test(navigator.userAgent) ? 'Turn on “Use precise location” for your browser, and go outside.'
  : /iPhone|iPad|iPod/.test(navigator.userAgent) ? 'Turn on “Precise Location” for your browser in Settings, and go outside.'
    : 'Computers have no GPS. Use a phone to play.';
function renderGps() {
  const box = $('gpsBox');
  box.className = gpsError || isRough() ? 'notice bad' : 'notice';
  box.textContent = gpsError || (!me ? 'Looking for GPS. Tap Allow if your phone asks.'
    : isRough() ? `${roughText()} ${roughHelp}` : `GPS works. It knows where you are within ${Math.max(1, Math.round(me.acc))} m.`);
  $('gpsBar').textContent = gpsError || (isRough() ? roughText() : '');
  $('gpsBar').hidden = !$('gpsBar').textContent;
}

// ---------- connection ----------
// The host's phone runs the room (host.js). Everyone else talks to it through net.js.
let link = null;
let tries = 0; // goes up when a newer attempt replaces this one
let wantTimer = null;
const tabId = Net.randomHex(8);
function offline(text) {
  $('offline').textContent = text || '';
  $('offline').hidden = !text;
}
function busy(on) { $('createBtn').disabled = $('joinBtn').disabled = on; }
function unlink() {
  tries++;
  clearInterval(wantTimer);
  link?.close();
  link = null;
}
async function openRoom(opts) {
  unlink();
  const mine = tries;
  busy(true);
  store.set('owner', tabId);
  try {
    const host = await makeHost({
      mqtt,
      ...opts,
      onMessage: (m) => { if (mine === tries) handle(m); },
      save: (room) => store.set('room', room && { at: Date.now(), room }),
      stillMine: () => [null, tabId].includes(store.get('owner')),
    });
    if (mine !== tries) return host.close();
    link = host;
    if (me) sendPos();
  } catch (e) { toast(e.message, true); }
  busy(false);
}
async function joinRoom(code, first) {
  unlink();
  const mine = tries;
  const cid = session?.cid || Net.randomHex(8);
  let open = false;
  let inside = false;
  const ask = () => { if (open && !inside) link?.send(first && !session?.token ? first : { t: 'resume', token: session?.token }); };
  if (first) {
    busy(true);
    setTimeout(() => {
      if (mine !== tries || inside) return;
      unlink();
      busy(false);
      toast('No answer from that room. Check the code, and that the host has the game open.', true);
    }, 15000);
  } else offline(`Looking for room ${code}…`);
  const l = await Net.playerLink({
    mqtt,
    code,
    cid,
    onOpen: () => { if (mine !== tries) return; open = true; inside = false; ask(); },
    onLost: () => { if (mine === tries) offline('No contact with the host. Trying again…'); },
    onMessage: (m) => {
      if (mine !== tries) return;
      if (m.t === 'joined') { inside = true; busy(false); offline(); m.cid = cid; }
      handle(m);
    },
  });
  if (mine !== tries) return l.close();
  link = l;
  wantTimer = setInterval(ask, 3000);
  ask();
}
const send = (m) => !!link && link.send(m);
function act(m) { if (!send(m)) toast('No connection. Try again in a moment.', true); }
setInterval(() => { if (S && session?.host && link) offline(link.isUp() ? '' : 'No internet. Players cannot reach your game.'); }, 2000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !S) return;
  keepAwake();
  send({ t: 'alive' }); // our last position may be old, so wait for a new one
  if (watchId !== null) { stopGps(); startGps(); } // some phones leave GPS stuck after the screen was off
});

function handle(m) {
  if (m.t === 'joined') {
    session = m.host ? { code: m.code, host: true } : { code: m.code, cid: m.cid, token: m.token };
    store.set('session', session);
    lastFeed = null;
    startGps();
    sendPos();
  } else if (m.t === 'gone') {
    unlink();
    busy(false);
    offline();
    session = null;
    S = null;
    if (!m.keep) store.set('session', null);
    stopGps();
    me = null;
    editing = false;
    closeDialog();
    wake?.release();
    show('home');
    if (m.msg) toast(m.msg, true);
  } else if (m.t === 'error') {
    toast(m.msg, true);
    if (S) render(); // puts a refused setting back
  } else if (m.t === 'state') {
    if (S && m.now < S.now) return; // arrived late
    const before = S;
    S = m;
    clockOffset = m.now - Date.now();
    onState(before);
  }
}

let lastFeed = null;
function onState(before) {
  const newest = S.feed.at(-1)?.id ?? 0;
  if (lastFeed !== null) {
    for (const f of S.feed) {
      if (f.id <= lastFeed) continue;
      toast(f.text, f.kind === 'out');
      SOUNDS[f.kind]?.();
    }
  }
  lastFeed = Math.max(lastFeed ?? 0, newest);
  const playing = S.phase === 'hiding' || S.phase === 'hunting';
  if (S.phase !== 'lobby') editing = false;
  if (before && before.phase !== S.phase) closeDialog();

  if (playing && !(before && (before.phase === 'hiding' || before.phase === 'hunting'))) {
    fitted = false;
    showRole();
  } else if (playing && before?.players.find((p) => p.id === S.you)?.role === 'runner' && myRole() === 'hunter') {
    showRole();
  }
  render();
}

function showRole() {
  const hunter = myRole() === 'hunter';
  const wait = S.phase === 'hiding';
  dialog('role', {
    title: hunter ? 'You are a hunter' : 'You are a runner',
    text: hunter
      ? `${wait ? 'Stay here until the clock runs out. Then find' : 'Find'} the runners and tag them. You see where they are every ${nice(S.settings.pingSec)}.`
      : `Run and hide inside the purple border. Hunters see where you are every ${nice(S.settings.pingSec)}. Leave the border for ${nice(S.settings.outSec)} and they see you live. Keep this screen on, and look out for cars.`,
    buttons: [button('OK', 'btn main', () => closeDialog())],
  });
}

function render() {
  if (!S) return;
  if (S.phase === 'lobby') {
    show(editing ? 'editor' : 'lobby');
    renderLobby();
  } else if (S.phase === 'ended') {
    show('over');
    renderOver();
  } else {
    show('game');
    renderGame();
  }
}

// ---------- maps ----------
function makeMap(id, opts) {
  const map = L.map(id, { zoomControl: false, attributionControl: true, ...opts });
  map.attributionControl.setPrefix(false);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  map.setView([30, 0], 2);
  new ResizeObserver(() => map.invalidateSize()).observe($(id));
  return map;
}
const icon = (cls, size) => L.divIcon({ className: cls, iconSize: [size, size] });
const COURSE = '#a3218e';
function circlePoints(c, r) {
  const kx = 111320 * Math.cos((c.lat * Math.PI) / 180);
  return Array.from({ length: 72 }, (_, i) => {
    const a = (i / 72) * 2 * Math.PI;
    return [c.lat + (r * Math.sin(a)) / 111320, c.lng + (r * Math.cos(a)) / kx];
  });
}
const borderPoints = (b) => (b.type === 'circle' ? circlePoints(b.center, b.radius) : b.points.map((p) => [p.lat, p.lng]));
// The area to stay in is clear, everything outside is dark.
function drawBorder(layer, b) {
  layer.clearLayers();
  if (!b) return null;
  const pts = borderPoints(b);
  L.polygon([[[-85, -540], [-85, 540], [85, 540], [85, -540]], pts], { stroke: false, fillColor: '#10261c', fillOpacity: 0.42, interactive: false }).addTo(layer);
  L.polygon(pts, { color: COURSE, weight: 5, fill: false, interactive: false }).addTo(layer);
  return L.latLngBounds(pts);
}

// ---------- home ----------
$('name').value = store.get('name') || '';
const linkCode = new URLSearchParams(location.search).get('room');
if (linkCode) {
  $('code').value = linkCode.slice(0, 6).toUpperCase();
  history.replaceState(null, '', location.pathname);
  if (session && session.code !== $('code').value) session = null;
  $('joinBtn').classList.add('main');
  $('createBtn').classList.remove('main');
}
function enter(msg) {
  const name = $('name').value.trim();
  if (!name) { toast('Write your name first.', true); return $('name').focus(); }
  store.set('name', name);
  session = null;
  offline();
  if (msg.t === 'create') openRoom({ name });
  else joinRoom(msg.code, { t: 'join', name });
}
$('homeForm').onsubmit = (e) => {
  e.preventDefault();
  if (document.activeElement === $('code')) $('joinBtn').click();
  else enter({ t: 'create' });
};
$('joinBtn').onclick = () => {
  const code = $('code').value.trim().toUpperCase();
  if (code.length !== 6) { toast('The room code is 6 letters.', true); return $('code').focus(); }
  enter({ t: 'join', code });
};

let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; $('installBtn').hidden = false; });
window.addEventListener('appinstalled', () => { $('installBtn').hidden = true; });
$('installBtn').onclick = () => { installEvent?.prompt(); $('installBtn').hidden = true; };
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
$('iosHint').hidden = !isIos || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// ---------- lobby ----------
const SETTINGS = [
  { key: 'hideSec', name: 'Hiding time', help: 'Head start for runners', steps: [30, 60, 120, 180, 300, 600, 900], fmt: nice },
  { key: 'pingSec', name: 'Show runners every', help: 'Hunters see where runners are', steps: [30, 60, 90, 120, 180, 300, 600], fmt: nice },
  { key: 'outSec', name: 'Outside border', help: 'Then hunters see you live', steps: [3, 5, 10, 15, 30, 60], fmt: nice },
  { key: 'gameMin', name: 'Hunting time', help: 'Runners left at the end win', steps: [5, 10, 15, 20, 30, 45, 60, 90, 120, 180], fmt: (v) => `${v} min` },
  { key: 'hunters', name: 'Hunters at start', help: 'Picked at random', steps: [1, 2, 3, 4, 5, 6, 8, 10], fmt: String },
  { key: 'tagRange', name: 'Tag distance', help: 'How close a hunter must be', steps: [10, 20, 30, 50, 100], fmt: meters },
];
const setRows = SETTINGS.map((s) => {
  const row = el('div', 'set');
  const label = el('div');
  label.append(el('b', '', s.name), el('small', '', s.help));
  const step = el('div', 'step');
  const change = (dir) => () => {
    const v = S.settings[s.key];
    const next = dir > 0 ? s.steps.find((x) => x > v) : s.steps.findLast((x) => x < v);
    if (next !== undefined) act({ t: 'settings', settings: { [s.key]: next } });
  };
  const less = button('−', '', change(-1));
  const more = button('+', '', change(1));
  less.setAttribute('aria-label', `Less: ${s.name}`);
  more.setAttribute('aria-label', `More: ${s.name}`);
  const out = el('output');
  step.append(less, out, more);
  row.append(label, step);
  $('settings').append(row);
  return { s, less, more, out };
});
const seeRow = el('label', 'set');
const seeText = el('div');
seeText.append(el('b', '', 'Runners see hunters'), el('small', '', 'Hunters show live on runner maps'));
const seeBox = el('input');
seeBox.type = 'checkbox';
seeBox.onchange = () => act({ t: 'settings', settings: { runnersSeeHunters: seeBox.checked } });
seeRow.append(seeText, seeBox);
$('settings').append(seeRow);

let miniMap = null;
let miniLayer = null;
let miniKey = '';
function renderLobby() {
  const host = isHost();
  $('roomCode').textContent = S.code;
  $('hostNote').hidden = !host;
  $('leaveBtn').textContent = host ? 'Close room' : 'Leave room';
  renderGps();

  $('borderBtn').hidden = !host;
  $('borderBtn').textContent = S.border ? 'Change' : 'Draw border';
  $('noBorder').hidden = !!S.border;
  $('noBorder').textContent = host ? 'Choose where you are allowed to run.' : 'The host has not drawn the border yet.';
  $('miniMap').hidden = !S.border;
  const key = JSON.stringify(S.border);
  if (S.border && key !== miniKey && !editing) {
    miniKey = key;
    if (!miniMap) {
      miniMap = makeMap('miniMap', { dragging: false, touchZoom: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false });
      miniLayer = L.layerGroup().addTo(miniMap);
    }
    miniMap.invalidateSize();
    miniMap.fitBounds(drawBorder(miniLayer, S.border), { padding: [10, 10], animate: false });
  }

  $('playerCount').textContent = String(S.players.length);
  $('players').replaceChildren(...S.players.map((p) => playerRow(p, host)));

  for (const { s, less, more, out } of setRows) {
    const v = S.settings[s.key];
    out.textContent = s.fmt(v);
    less.hidden = more.hidden = !host;
    less.disabled = v <= s.steps[0];
    more.disabled = v >= s.steps.at(-1);
  }
  seeBox.checked = S.settings.runnersSeeHunters;
  seeBox.disabled = !host;

  const noGps = S.players.filter((p) => !p.gps);
  let note = '';
  let ready = true;
  if (!host) note = `Waiting for ${S.players.find((p) => p.id === S.hostId)?.name || 'the host'} to start.`;
  else if (S.players.length < 2) { note = 'Invite at least 1 more player.'; ready = false; } else if (!S.border) { note = 'Draw the border to start.'; ready = false; } else if (S.settings.hunters >= S.players.length) { note = 'Too many hunters for this many players.'; ready = false; } else if (noGps.length) note = `No GPS yet: ${noGps.map((p) => p.name).join(', ')}`;
  $('startNote').textContent = note;
  $('startNote').hidden = !note;
  $('startBtn').hidden = !host;
  $('startBtn').disabled = !ready;
}
function playerRow(p, canKick) {
  const li = el('li');
  li.append(el('span', 'who', p.name + (p.id === S.you ? ' (you)' : '')));
  const tags = [];
  if (p.role) tags.push(p.role === 'hunter' ? 'Hunter' : 'Runner');
  if (p.id === S.hostId) tags.push('Host');
  if (!p.online) tags.push('Lost signal');
  else if (!p.gps) tags.push('No GPS');
  else if (p.rough) tags.push('Bad GPS');
  li.append(el('span', 'tag', tags.join(', ')));
  if (canKick && p.id !== S.you) {
    const b = button('Remove', '', () => confirmBox(`Remove ${p.name}?`, '', 'Remove', () => act({ t: 'kick', id: p.id })));
    b.setAttribute('aria-label', `Remove ${p.name}`);
    li.append(b);
  }
  return li;
}
$('shareBtn').onclick = async () => {
  const url = `${new URL('./', location.href)}?room=${S.code}`;
  if (navigator.share) {
    try { await navigator.share({ title: 'Hunter Run', text: `Join my game. Code: ${S.code}`, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); toast('Link copied. Send it to your friends.'); } catch { toast(`Tell your friends the code: ${S.code}`); }
};
$('startBtn').onclick = () => {
  const noGps = S.players.filter((p) => !p.gps);
  if (!noGps.length) return act({ t: 'start' });
  confirmBox('Start without GPS?', `Hunters cannot see ${noGps.map((p) => p.name).join(', ')} on the map until their GPS works.`, 'Start anyway', () => act({ t: 'start' }));
};
const leave = () => confirmBox(isHost() ? 'Close the room?' : 'Leave the room?', isHost() ? 'You are the host, so the game stops for everyone.' : '', isHost() ? 'Close room' : 'Leave', () => {
  send({ t: 'leave' });
  if (session) handle({ t: 'gone' }); // leave even without a connection
});
$('leaveBtn').onclick = leave;
$('overLeave').onclick = leave;

// ---------- border editor ----------
let edMap = null;
let edLayer = null;
let edHandles = null;
let edMe = null;
let edAcc = null;
let mode = 'circle';
let center = null;
let corners = [];
const radius = () => Math.round((50 * 100 ** ($('size').value / 100)) / 10) * 10;

$('borderBtn').onclick = () => {
  editing = true;
  render();
  if (!edMap) {
    edMap = makeMap('editMap');
    edLayer = L.layerGroup().addTo(edMap);
    edHandles = L.layerGroup().addTo(edMap);
    edMap.on('click', (e) => {
      follow = false;
      showFound(null);
      const p = { lat: e.latlng.lat, lng: e.latlng.wrap().lng };
      if (mode === 'circle') center = p;
      else if (corners.length < 60) corners.push(p);
      drawEditor();
    });
    edMap.on('dragstart', () => { follow = false; });
  }
  edMap.invalidateSize();
  const b = S.border;
  center = b?.type === 'circle' ? b.center : me && { lat: me.lat, lng: me.lng };
  corners = b?.type === 'poly' ? b.points.map((p) => ({ ...p })) : [];
  if (b?.type === 'circle') $('size').value = (Math.log(b.radius / 50) / Math.log(100)) * 100;
  $('find').value = '';
  showFound(null);
  follow = false;
  setMode(b?.type === 'poly' ? 'poly' : 'circle');
  if (b) edMap.fitBounds(L.latLngBounds(borderPoints(b)), { padding: [30, 30], animate: false });
  else followMe();
  editorGps();
};
// ---------- search and find me ----------
// The first position is often rough and gets better after some seconds, so keep following
// until it is good or until you move something yourself.
let follow = false;
let followed = null; // the position the editor moved to last
function followMe() {
  follow = true;
  followed = null;
  editorGps();
}
function editorGps() {
  if (!editing || !edMap || !me) return;
  const at = [me.lat, me.lng];
  if (!edMe) {
    edAcc = L.circle(at, { radius: me.acc, weight: 2, color: '#1b4fd8', fillOpacity: 0.12, interactive: false }).addTo(edMap);
    edMe = L.marker(at, { icon: icon('dot runner', 24), interactive: false }).addTo(edMap);
  }
  edMe.setLatLng(at);
  edAcc.setLatLng(at).setRadius(me.acc);
  if (follow && (!followed || me.acc < followed.acc)) {
    followed = me;
    // A rough spot: show the whole area you could be in.
    moveEditor(me, isRough() ? edAcc.getBounds() : null);
    follow = me.acc > 20;
  }
  editorHelp();
}
function moveEditor(p, box) {
  if (mode === 'circle') center = { lat: p.lat, lng: p.lng };
  drawEditor();
  const b = editedBorder();
  if (mode === 'circle' && b) edMap.fitBounds(L.latLngBounds(borderPoints(b)).extend(follow && box ? box : borderPoints(b)), { padding: [20, 20], animate: false });
  else if (box) edMap.fitBounds(box, { maxZoom: 17, animate: false });
  else edMap.setView([p.lat, p.lng], 16, { animate: false });
}
$('findMe').onclick = () => {
  showFound(null);
  startGps();
  followMe();
  if (!me) toast(gpsError || 'Finding you…', !!gpsError);
};
function showFound(items) {
  $('found').hidden = !items;
  $('found').replaceChildren(...(items || []));
}
// Asks OpenStreetMap only when you press Search. Their rules do not allow asking while you type.
$('findForm').onsubmit = async (e) => {
  e.preventDefault();
  const q = $('find').value.trim();
  if (!q) return;
  $('find').blur();
  $('findBtn').disabled = true;
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error('search failed');
    const places = await res.json();
    showFound(places.length ? places.map((p) => {
      const [first, ...rest] = p.display_name.split(', ');
      const b = button(first, '', () => {
        showFound(null);
        follow = false;
        const [s, n, w, east] = p.boundingbox.map(Number);
        moveEditor({ lat: Number(p.lat), lng: Number(p.lon) }, [[s, w], [n, east]]);
      });
      b.append(el('small', '', rest.join(', ')));
      return b;
    }) : [el('p', '', 'Found nothing. Try another name, or add the city.')]);
  } catch { toast('Search does not work right now. Move the map with your finger instead.', true); }
  // At most one search a second.
  setTimeout(() => { $('findBtn').disabled = false; }, 1000);
};

function setMode(m) {
  mode = m;
  $('modeCircle').setAttribute('aria-pressed', m === 'circle');
  $('modeDraw').setAttribute('aria-pressed', m === 'poly');
  $('sizeRow').hidden = m !== 'circle';
  $('drawRow').hidden = m !== 'poly';
  drawEditor();
}
function editedBorder() {
  if (mode === 'circle') return center && { type: 'circle', center, radius: radius() };
  return corners.length >= 3 ? { type: 'poly', points: corners } : null;
}
function drawEditorShape() {
  const b = editedBorder();
  drawBorder(edLayer, b);
  if (mode === 'poly' && corners.length === 2) L.polyline(corners, { color: COURSE, weight: 5, interactive: false }).addTo(edLayer);
  $('sizeOut').textContent = `${meters(radius() * 2)} across`;
  $('edSave').disabled = !b;
  $('undoBtn').disabled = $('clearBtn').disabled = !corners.length;
  editorHelp();
}
function editorHelp() {
  $('edHelp').textContent = follow && isRough() ? `${roughText()} Wait, search, or tap the right place.` : mode === 'circle'
    ? (center ? 'Tap the map to move the circle.' : 'Tap the map where the middle should be.')
    : (corners.length < 3 ? 'Tap the map to add corners. You need at least 3.' : 'Drag a corner to move it. Tap to add more.');
}
function drawEditor() {
  edHandles.clearLayers();
  const handle = (p, move) => L.marker(p, { icon: icon('corner', 26), draggable: true, bubblingMouseEvents: false })
    .on('drag', (e) => { follow = false; move({ lat: e.latlng.lat, lng: e.latlng.lng }); drawEditorShape(); }).addTo(edHandles);
  if (mode === 'circle') { if (center) handle(center, (p) => { center = p; }); } else corners.forEach((p, i) => handle(p, (q) => { corners[i] = q; }));
  drawEditorShape();
}
$('modeCircle').onclick = () => setMode('circle');
$('modeDraw').onclick = () => setMode('poly');
$('size').oninput = drawEditorShape;
$('size').onchange = () => { const b = editedBorder(); if (b) edMap.fitBounds(L.latLngBounds(borderPoints(b)), { padding: [20, 20] }); };
$('undoBtn').onclick = () => { corners.pop(); drawEditor(); };
$('clearBtn').onclick = () => { corners = []; drawEditor(); };
$('edCancel').onclick = () => { editing = false; render(); };
$('edSave').onclick = () => { act({ t: 'border', border: editedBorder() }); editing = false; render(); };

// ---------- game ----------
let gMap = null;
let gBorder = null;
let gSpots = null;
let gMe = null;
let gAcc = null;
let borderKey = '';
let spotNews = '';
let fitted = false;
let spotKey = '';
let spotTips = [];
// A tagged runner stops counting at once, also while their phone still asks if it is true.
const freeRunners = () => S.players.filter((p) => p.role === 'runner' && !p.tagged);
function renderGame() {
  const role = myRole();
  $('game').className = `full ${role}`;
  $('role').textContent = role;
  const n = freeRunners().length;
  $('left').textContent = `${n} ${n === 1 ? 'runner' : 'runners'} left`;
  $('tagBtn').textContent = role === 'hunter' ? 'Tag a runner' : 'I got tagged';
  $('tagBtn').disabled = S.phase !== 'hunting' || (role === 'hunter' && !n);

  if (!gMap) {
    gMap = makeMap('gameMap');
    gBorder = L.layerGroup().addTo(gMap);
    gSpots = L.layerGroup().addTo(gMap);
  }
  const key = JSON.stringify(S.border);
  let bounds = null;
  if (key !== borderKey || !fitted) { borderKey = key; bounds = drawBorder(gBorder, S.border); }
  if (!fitted && bounds) {
    fitted = true;
    gMap.invalidateSize();
    gMap.fitBounds(bounds, { padding: [16, 16], animate: false });
  }
  drawMe();
  drawSpots(role);
  showNewSpots();
  renderTagQuestion();
  tickClock();
}
function drawMe() {
  if (!gMap || !me || screen !== 'game') return;
  const at = [me.lat, me.lng];
  const role = myRole();
  if (!gMe) {
    gAcc = L.circle(at, { radius: me.acc, weight: 1, color: '#10261c', fillOpacity: 0.08, interactive: false }).addTo(gMap);
    gMe = L.marker(at, { interactive: false, zIndexOffset: 1000 }).addTo(gMap);
  }
  if (gMe.role !== role) { gMe.role = role; gMe.setIcon(icon(`dot ${role}`, 30)); }
  gMe.setLatLng(at);
  gAcc.setLatLng(at).setRadius(me.acc);
}
function drawSpots(role) {
  const key = JSON.stringify([role, S.seen, S.live, S.hunters, S.lastSeen]);
  if (key === spotKey) return;
  spotKey = key;
  gSpots.clearLayers();
  spotTips = [];
  const add = (p, cls, name, size, tipCls = 'spot') => {
    const tip = el('div');
    const time = el('small');
    tip.append(el('span', '', name), time);
    L.marker([p.lat, p.lng], { icon: icon(`dot ${cls}`, size), interactive: false })
      .bindTooltip(tip, { permanent: true, direction: 'top', offset: [0, -size / 2], className: tipCls }).addTo(gSpots);
    spotTips.push({ time, p, live: cls !== 'runner' && cls !== 'ghost' });
  };
  for (const p of S.seen || []) add(p, 'runner', p.name, 26);
  for (const p of S.live || []) add(p, 'live', p.name, 30, 'spot live');
  for (const p of S.hunters || []) add(p, 'hunter', p.name, 24);
  if (S.lastSeen) add(S.lastSeen, 'ghost', 'Hunters saw you here', 28);
  updateTips();
}
function updateTips() {
  for (const { time, p, live } of spotTips) {
    time.textContent = p.lost ? `Lost signal, ${ago(p.t)}` : live ? '' : ago(p.t);
  }
}
// Zoom out when something new is off the screen: fresh runner spots, a live runner, or yourself outside the border.
function showNewSpots() {
  const news = JSON.stringify([S.seen?.map((p) => [p.id, p.t]), S.live?.map((p) => p.id), !!S.outSince]);
  if (news === spotNews) return;
  spotNews = news;
  const pts = [...(S.seen || []), ...(S.live || [])].map((p) => [p.lat, p.lng]);
  if (S.outSince && me) pts.push([me.lat, me.lng]);
  const view = gMap.getBounds();
  if (pts.every((p) => view.contains(p))) return;
  gMap.fitBounds(L.latLngBounds([...borderPoints(S.border), ...pts]), { paddingTopLeft: [30, 130], paddingBottomRight: [30, 30] });
}
$('centerBtn').onclick = () => {
  if (me) gMap.setView([me.lat, me.lng], Math.max(17, gMap.getZoom()));
  else toast(gpsError || 'Still looking for GPS.', true);
};

// Hunter asks, the runner's phone answers.
function renderTagQuestion() {
  if (!S.tag) return closeDialog('tagged');
  if (dialogKind === 'tagged') return;
  SOUNDS.caught();
  dialog('tagged', {
    title: `Did ${S.tag.name} tag you?`,
    text: 'No answer counts as yes.',
    locked: true,
    buttons: [
      button('Yes, I am caught', 'btn main', () => { closeDialog(); act({ t: 'answer', yes: true }); }),
      button('No', 'btn', () => { closeDialog(); act({ t: 'answer', yes: false }); }),
    ],
  });
}
$('tagBtn').onclick = () => {
  if (myRole() === 'runner') {
    return confirmBox('Did you get tagged?', 'You become a hunter.', 'Yes, I got tagged', () => act({ t: 'caught' }));
  }
  const runners = freeRunners();
  dialog('pick', {
    title: 'Who did you tag?',
    list: runners.map((p) => button(p.name, 'btn', () => { closeDialog(); act({ t: 'tag', id: p.id }); })),
    listClass: 'stack',
    buttons: [closeBtn('Cancel')],
  });
};
$('moreBtn').onclick = () => {
  const ul = el('ul', 'players');
  ul.append(...S.players.map((p) => playerRow(p, isHost())));
  const buttons = [closeBtn()];
  if (isHost()) buttons.push(button('End game for everyone', 'btn quiet', () => confirmBox('End the game?', 'It stops for everyone.', 'End game', () => act({ t: 'end' }))));
  buttons.push(button('Leave game', 'btn quiet', leave));
  dialog('players', { title: 'Players', list: [ul], buttons });
};

let lastOut = null;
function tickClock() {
  if (!S || screen !== 'game') return;
  const now = serverNow();
  const hunter = myRole() === 'hunter';
  if (S.phase === 'hiding') {
    $('clock').textContent = mmss((S.huntAt - now) / 1000);
    $('clockText').textContent = hunter ? 'Wait. The runners are hiding' : 'Run and hide!';
    $('endText').textContent = `Then ${nice(S.settings.gameMin * 60)} of hunting`;
  } else {
    const last = S.nextPing > S.endsAt;
    $('clock').textContent = mmss(((last ? S.endsAt : S.nextPing) - now) / 1000);
    $('clockText').textContent = last ? 'until the game ends' : hunter ? 'until you see the runners' : 'until hunters see you';
    $('endText').textContent = last ? '' : `Game ends in ${mmss((S.endsAt - now) / 1000)}`;
  }
  updateTips();

  $('askBar').hidden = !S.asking?.length;
  $('askBar').textContent = (S.asking || []).map((a) => `You tagged ${a.name}. Waiting for their yes: ${Math.max(0, Math.ceil((a.until - now) / 1000))} s`).join('\n');

  // Outside the border: count down, then tell the runner they are live on the hunter map.
  const out = !hunter && !!S.outSince;
  $('outBox').hidden = !out;
  document.querySelector('.mapWrap').classList.toggle('out', out);
  if (!out) { lastOut = null; return; }
  const left = S.exposed ? 0 : Math.max(0, Math.ceil(S.settings.outSec - (now - S.outSince) / 1000));
  if (left === lastOut) return;
  lastOut = left;
  $('outNum').textContent = left || '';
  $('outText').textContent = left ? 'You are outside the border. Go back!' : 'Hunters see you live! Go back inside the border to disappear.';
  beep(left ? 700 : 1200, left ? 140 : 600);
  buzz(left ? 200 : 800);
}
setInterval(tickClock, 200);

// ---------- game over ----------
function renderOver() {
  const { winner, board, firstHunters } = S.result;
  $('winBox').className = winner;
  $('winText').textContent = { hunters: 'Hunters win', runners: 'Runners win', stopped: 'Game stopped' }[winner];
  $('winSub').textContent = firstHunters.length ? `Started as hunter: ${firstHunters.join(', ')}` : '';
  $('board').replaceChildren(...board.map((r) => {
    const li = el('li');
    const who = el('b', '', r.name);
    who.append(el('small', '', r.caught ? (r.by ? `Caught by ${r.by}` : 'Caught') : 'Never caught'));
    li.append(who, el('span', 'num', mmss(r.sec)));
    return li;
  }));
  $('againBtn').hidden = !isHost();
  $('againNote').hidden = isHost();
  $('againNote').textContent = 'Waiting for the host to play again.';
}
$('againBtn').onclick = () => act({ t: 'again' });

// ---------- go ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (session?.host) {
  const saved = store.get('room');
  if (saved?.room.code === session.code && Date.now() - saved.at < 3 * 3600000) openRoom({ saved: saved.room });
  else { session = null; store.set('session', null); }
} else if (session) joinRoom(session.code);
