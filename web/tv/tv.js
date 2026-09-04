/*
 * The launcher runs on loopback, so it is trusted by the server and never has
 * to pair. It is a pure view: it renders whatever state arrives and holds none
 * of its own.
 */

const els = {
  rail: document.getElementById('rail'),
  empty: document.getElementById('empty'),
  eyebrow: document.getElementById('eyebrow'),
  conn: document.getElementById('conn'),
  clock: document.getElementById('clock'),
  hint: document.getElementById('hint'),
  qr: document.getElementById('qr'),
  pairUrl: document.getElementById('pairUrl'),
  pairCode: document.getElementById('pairCode'),
};

/* ------------------------------------------------------------------- clock */

function tickClock() {
  const now = new Date();
  els.clock.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
tickClock();
setInterval(tickClock, 10_000);

/* ------------------------------------------------------------------ render */

let lastSignature = '';

function isArtwork(icon) {
  return /^(https?:\/\/|\/)/.test(icon);
}

function renderSources(sources) {
  // Re-rendering on every state frame would restart the entrance animation
  // twice a second, so only touch the DOM when the list actually changes.
  const signature = JSON.stringify(sources);
  if (signature === lastSignature) return;
  lastSignature = signature;

  els.rail.replaceChildren();
  els.empty.hidden = sources.length > 0;
  els.eyebrow.hidden = sources.length === 0;

  sources.forEach((source, index) => {
    const tile = document.createElement('article');
    tile.className = `tile${source.warm ? '' : ' is-cold'}`;
    tile.style.setProperty('--accent', source.color);
    tile.style.setProperty('--i', String(index));

    const glyph = isArtwork(source.icon)
      ? Object.assign(document.createElement('img'), { className: 'tile-art', src: source.icon, alt: '' })
      : Object.assign(document.createElement('div'), { className: 'tile-glyph', textContent: source.icon });

    const foot = document.createElement('div');
    foot.className = 'tile-foot';

    const name = document.createElement('h2');
    name.className = 'tile-name';
    name.textContent = source.name;

    const state = document.createElement('p');
    state.className = 'tile-state';
    state.innerHTML = '<b></b>';
    state.append(source.warm ? 'ready' : 'idle');

    foot.append(name, state);
    tile.append(glyph, foot);
    els.rail.append(tile);
  });
}

function renderConnection(state) {
  const live = state.browserConnected;
  els.conn.className = `conn ${live ? 'is-live' : 'is-down'}`;
  els.conn.querySelector('span').textContent = live ? 'ready' : 'browser lost';
}

function apply(state) {
  renderSources(state.sources);
  renderConnection(state);
  els.hint.textContent = state.hint ?? '';
}

/* --------------------------------------------------------------- websocket */

let socket = null;
let retry = 500;

function connect() {
  socket = new WebSocket(`ws://${location.host}/ws`);

  socket.addEventListener('open', () => {
    retry = 500;
  });

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.t === 'state') apply(message.state);
  });

  socket.addEventListener('close', () => {
    els.conn.className = 'conn is-down';
    els.conn.querySelector('span').textContent = 'reconnecting';
    // Backoff, capped, so a restarting server is picked up quickly but a dead
    // one is not hammered all night.
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 10_000);
  });

  socket.addEventListener('error', () => socket.close());
}

connect();

/* ------------------------------------------------------------------ paring */

async function refreshPairing() {
  try {
    const info = await fetch('/api/info').then((r) => r.json());
    els.pairUrl.textContent = info.lanUrl.replace(/^https?:\/\//, '');

    if (info.pairingCode && info.pairingCode !== els.pairCode.textContent) {
      els.pairCode.textContent = info.pairingCode;
      // Cache-bust so the image tracks the rotated code.
      els.qr.src = `/api/qr.png?v=${encodeURIComponent(info.pairingCode)}`;
    }

    els.hint.textContent = info.pairedCount > 0
      ? `${info.pairedCount} remote${info.pairedCount === 1 ? '' : 's'} paired`
      : 'scan the code with your phone camera to pair a remote';
  } catch {
    // The server is down; the websocket handler is already saying so.
  }
}

refreshPairing();
setInterval(refreshPairing, 15_000);
