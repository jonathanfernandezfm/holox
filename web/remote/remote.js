/*
 * The phone remote.
 *
 * Two things matter here. Pointer movement must feel immediate, so it is
 * accumulated and flushed once per animation frame rather than sent per event.
 * And the scrub bar interpolates locally between the server's twice-a-second
 * updates, so it glides instead of stepping.
 */

const TOKEN_KEY = 'holox.token';

const $ = (id) => document.getElementById(id);
const els = {
  gate: $('gate'), pairForm: $('pairForm'), pairInput: $('pairInput'), pairError: $('pairError'),
  app: $('app'),
  barSource: $('barSource'), barConn: $('barConn'),
  btnHome: $('btnHome'), btnBack: $('btnBack'),
  now: $('now'), nowTitle: $('nowTitle'), scrub: $('scrub'), scrubFill: $('scrubFill'),
  tNow: $('tNow'), tEnd: $('tEnd'),
  searchForm: $('searchForm'), searchInput: $('searchInput'),
  modePad: $('modePad'), modeDpad: $('modeDpad'),
  pad: $('pad'), padHint: $('padHint'), ripple: $('ripple'), dpad: $('dpad'),
  transport: $('transport'), btnPlay: $('btnPlay'), playIcon: $('playIcon'),
  btnBack15: $('btnBack15'), btnFwd15: $('btnFwd15'),
  btnVolDown: $('btnVolDown'), btnVolUp: $('btnVolUp'), btnMute: $('btnMute'), btnFull: $('btnFull'),
  hint: $('hint'), chips: $('chips'),
};

const buzz = (ms = 8) => navigator.vibrate?.(ms);

/* ------------------------------------------------------------------ pairing */

let token = localStorage.getItem(TOKEN_KEY);

async function pair(code) {
  const response = await fetch('/api/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, label: navigator.userAgent.slice(0, 40) }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error ?? 'pairing failed');
  }
  const { token: issued } = await response.json();
  localStorage.setItem(TOKEN_KEY, issued);
  token = issued;
}

els.pairForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  els.pairError.textContent = '';
  try {
    await pair(els.pairInput.value.trim().toUpperCase());
    showApp();
  } catch (err) {
    els.pairError.textContent = err.message;
    buzz(40);
  }
});

function showApp() {
  els.gate.hidden = true;
  els.app.hidden = false;
  connect();
}

async function boot() {
  // Scanning the QR lands here with the code already in the URL.
  const fromQr = new URLSearchParams(location.search).get('pair');
  if (fromQr && !token) {
    try {
      await pair(fromQr.toUpperCase());
    } catch {
      // A code is good for one device, so a stale QR is the usual cause. Say so
      // rather than dropping the user on a blank box with no explanation.
      els.pairError.textContent = 'that code has already been used — enter the new one on your TV';
    }
  }
  if (fromQr) history.replaceState(null, '', location.pathname);

  if (token) showApp();
  else els.gate.hidden = false;
}

/* --------------------------------------------------------------- transport */

let socket = null;
let retry = 400;

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function connect() {
  const url = new URL(`ws://${location.host}/ws`);
  if (token) url.searchParams.set('token', token);
  socket = new WebSocket(url);

  socket.addEventListener('open', () => {
    retry = 400;
    setConn('live', 'connected');
  });

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.t === 'state') apply(message.state);
  });

  socket.addEventListener('close', (event) => {
    // 1008/1006 after an auth rejection means the token is no longer good.
    if (event.code === 1008 || (event.code === 1006 && !state)) {
      localStorage.removeItem(TOKEN_KEY);
    }
    setConn('down', 'reconnecting');
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 8000);
  });

  socket.addEventListener('error', () => socket.close());
}

function setConn(kind, label) {
  els.barConn.className = `bar-conn is-${kind}`;
  els.barConn.textContent = label;
}

/* ------------------------------------------------------------------ render */

let state = null;
let chipSignature = '';
/** Local clock for smooth scrubbing between server frames. */
let anchor = { position: 0, at: 0, playing: false, duration: 0 };

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

function apply(next) {
  state = next;

  const source = next.sources.find((s) => s.id === next.source);
  els.barSource.textContent = source?.name ?? 'launcher';

  const { playback, capabilities } = next;
  const playing = playback.state === 'playing';

  anchor = { position: playback.position, at: performance.now(), playing, duration: playback.duration };

  els.now.hidden = !capabilities.transport;
  els.nowTitle.textContent = playback.title ?? '';
  els.scrub.hidden = !capabilities.seek;
  els.tEnd.textContent = formatTime(playback.duration);

  els.transport.classList.toggle('is-off', !capabilities.transport);
  els.playIcon.innerHTML = playing
    ? '<path d="M8 5h3v14H8zM13 5h3v14h-3z"/>'
    : '<path d="M8 5.5v13l11-6.5z"/>';

  // When a source cannot be searched by URL, the same field becomes a way to
  // type into whatever is focused on the TV instead of going dark.
  els.searchInput.placeholder = capabilities.search
    ? 'Search films and series'
    : 'Type to the screen';

  els.hint.textContent = next.hint ?? '';
  renderChips(next);
}

function renderChips(next) {
  const signature = JSON.stringify([next.sources.map((s) => s.id), next.source]);
  if (signature === chipSignature) return;
  chipSignature = signature;

  els.chips.replaceChildren();
  for (const source of next.sources) {
    const chip = document.createElement('button');
    chip.className = `chip${source.id === next.source ? ' is-on' : ''}`;
    chip.style.setProperty('--accent', source.color);
    chip.textContent = source.name;
    chip.addEventListener('click', () => {
      buzz();
      send({ t: 'source.open', id: source.id });
    });
    els.chips.append(chip);
  }
}

/* Interpolate the playhead so the bar moves at 60fps between server frames. */
function tickScrub() {
  requestAnimationFrame(tickScrub);
  if (!state?.capabilities.seek || anchor.duration <= 0) return;

  const elapsed = anchor.playing ? (performance.now() - anchor.at) / 1000 : 0;
  const position = Math.min(anchor.position + elapsed, anchor.duration);
  els.scrubFill.style.width = `${(position / anchor.duration) * 100}%`;
  els.tNow.textContent = formatTime(position);
}
requestAnimationFrame(tickScrub);

/* ---------------------------------------------------------------- trackpad */

const pointers = new Map();
let pending = { dx: 0, dy: 0 };
let flushQueued = false;
let gesture = null;

function queueFlush() {
  if (flushQueued) return;
  flushQueued = true;
  requestAnimationFrame(() => {
    flushQueued = false;
    if (pending.dx === 0 && pending.dy === 0) return;
    send({ t: 'pointer.move', dx: pending.dx, dy: pending.dy });
    pending = { dx: 0, dy: 0 };
  });
}

els.pad.addEventListener('pointerdown', (event) => {
  els.pad.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  els.pad.classList.add('is-active');
  if (pointers.size === 1) {
    gesture = { startedAt: performance.now(), travel: 0, x: event.clientX, y: event.clientY };
  }
});

els.pad.addEventListener('pointermove', (event) => {
  const previous = pointers.get(event.pointerId);
  if (!previous) return;

  const dx = event.clientX - previous.x;
  const dy = event.clientY - previous.y;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

  if (pointers.size >= 2) {
    // Two fingers: scroll. Negated so content follows the fingers.
    send({ t: 'pointer.scroll', dy: -dy * 3 });
    return;
  }

  if (gesture) gesture.travel += Math.hypot(dx, dy);
  pending.dx += dx;
  pending.dy += dy;
  queueFlush();
});

function endPointer(event) {
  pointers.delete(event.pointerId);
  if (pointers.size > 0) return;

  els.pad.classList.remove('is-active');
  if (!gesture) return;

  const quick = performance.now() - gesture.startedAt < 250;
  if (quick && gesture.travel < 10) {
    fireRipple(event);
    buzz();
    send({ t: 'pointer.tap' });
  }
  gesture = null;
}

els.pad.addEventListener('pointerup', endPointer);
els.pad.addEventListener('pointercancel', endPointer);

function fireRipple(event) {
  const rect = els.pad.getBoundingClientRect();
  els.ripple.style.left = `${event.clientX - rect.left}px`;
  els.ripple.style.top = `${event.clientY - rect.top}px`;
  els.ripple.classList.remove('is-firing');
  void els.ripple.offsetWidth; // restart the animation
  els.ripple.classList.add('is-firing');
}

/* -------------------------------------------------------------------- dpad */

els.dpad.addEventListener('click', (event) => {
  const key = event.target.closest('[data-key]')?.dataset.key;
  if (!key) return;
  buzz();
  send({ t: 'key', key });
});

function setMode(dpad) {
  els.dpad.hidden = !dpad;
  els.pad.hidden = dpad;
  els.modeDpad.classList.toggle('is-on', dpad);
  els.modePad.classList.toggle('is-on', !dpad);
  els.modeDpad.setAttribute('aria-selected', String(dpad));
  els.modePad.setAttribute('aria-selected', String(!dpad));
}

els.modePad.addEventListener('click', () => setMode(false));
els.modeDpad.addEventListener('click', () => setMode(true));

/* ----------------------------------------------------------------- buttons */

function bind(element, message, haptic = 8) {
  element.addEventListener('click', () => {
    buzz(haptic);
    send(typeof message === 'function' ? message() : message);
  });
}

bind(els.btnHome, { t: 'source.home' });
bind(els.btnBack, { t: 'nav.back' });
bind(els.btnPlay, { t: 'media.toggle' }, 14);
bind(els.btnBack15, { t: 'media.seek', delta: -15 });
bind(els.btnFwd15, { t: 'media.seek', delta: 15 });
bind(els.btnVolUp, { t: 'volume.up' }, 5);
bind(els.btnVolDown, { t: 'volume.down' }, 5);
bind(els.btnMute, { t: 'volume.mute' });
bind(els.btnFull, { t: 'media.fullscreen' });

els.searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = els.searchInput.value.trim();
  if (!query) return;

  buzz(14);
  if (state?.capabilities.search) {
    send({ t: 'search', q: query });
  } else {
    // No search URL for this source: type the text wherever the TV is focused.
    send({ t: 'text', value: query });
    send({ t: 'key', key: 'Enter' });
  }
  els.searchInput.blur();
  els.searchInput.value = '';
});

// A phone that has been in a pocket for an hour comes back with a dead socket.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && socket?.readyState !== WebSocket.OPEN) {
    connect();
  }
});

boot();
