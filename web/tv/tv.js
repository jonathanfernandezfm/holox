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
  // Drives the tile width, so the set fits however many sources are configured.
  els.rail.style.setProperty('--tiles', String(Math.max(sources.length, 1)));

  sources.forEach((source, index) => {
    // A button, not a div: the remote's cursor clicks it, Enter activates it,
    // and it is focusable for D-pad navigation — all without extra code.
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = `tile${source.warm ? '' : ' is-cold'}`;
    tile.style.setProperty('--accent', source.color);
    tile.style.setProperty('--i', String(index));
    tile.addEventListener('click', () => send({ t: 'source.open', id: source.id }));

    const glyph = isArtwork(source.icon)
      ? Object.assign(document.createElement('img'), { className: 'tile-art', src: source.icon, alt: '' })
      : Object.assign(document.createElement('div'), { className: 'tile-glyph', textContent: source.icon });

    const foot = document.createElement('div');
    foot.className = 'tile-foot';

    // Spans, not h2/p: a button may only contain phrasing content.
    const name = document.createElement('span');
    name.className = 'tile-name';
    name.textContent = source.name;

    const state = document.createElement('span');
    state.className = 'tile-state';
    state.innerHTML = '<b></b>';
    state.append(source.warm ? 'ready' : 'idle');

    foot.append(name, state);
    tile.append(glyph, foot);
    els.rail.append(tile);
  });
}

/*
 * Arrow keys walk the rail so the remote's D-pad mode is useful here. Enter
 * needs no handling: a focused button activates itself.
 */
document.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;

  const tiles = Array.from(els.rail.querySelectorAll('.tile'));
  if (tiles.length === 0) return;
  event.preventDefault();

  const current = tiles.indexOf(document.activeElement);
  if (current === -1) {
    focusTile(tiles[0]);
    return;
  }
  const step = event.key === 'ArrowRight' ? 1 : -1;
  focusTile(tiles[Math.min(Math.max(current + step, 0), tiles.length - 1)]);
});

/*
 * Real DOM focus so Enter activates the button, plus an explicit class for the
 * visuals. `:focus` alone is not enough: it does not match unless the document
 * itself is focused, and `:focus-visible` ignores programmatic focus entirely —
 * between them the ring can silently never appear on the one device that needs
 * it, a TV with no pointer.
 */
function focusTile(tile) {
  for (const other of els.rail.querySelectorAll('.tile')) other.classList.remove('is-focus');
  tile.classList.add('is-focus');
  tile.focus();
  // With enough sources the rail scrolls, so walking off the edge has to bring
  // the next tile into view rather than focusing something off screen.
  tile.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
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

/** The launcher runs on loopback, so it may issue commands like any remote. */
function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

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
