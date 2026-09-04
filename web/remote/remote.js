/*
 * The phone remote.
 *
 * Three things matter here. Pointer movement must feel immediate, so it is
 * accumulated and flushed once per animation frame rather than sent per event.
 * The scrub bar interpolates locally between the server's twice-a-second
 * updates, so it glides instead of stepping. And the layout follows what the TV
 * is doing: the moment something plays, the video controls take the top of the
 * screen and the trackpad becomes a strip you can grow back.
 *
 * Gesture recognition and the layout rules live in gestures.js, and the
 * keyboard's diffing in keyboard.js, so both can be tested without a DOM.
 */

import {
  LONGPRESS_MS,
  SLOP_PX,
  longPressArmed,
  nextContext,
  pinContext,
  recogniseRelease,
  seekFraction,
} from './gestures.js';
import { backspaces, keystrokesFor } from './keyboard.js';

const TOKEN_KEY = 'holox.token';
const LEARNED_KEY = 'holox.padLearned';
/** How long a local seek outranks the server's position, in ms. */
const SEEK_HOLD_MS = 900;

const $ = (id) => document.getElementById(id);
const els = {
  gate: $('gate'), pairForm: $('pairForm'), pairInput: $('pairInput'), pairError: $('pairError'),
  app: $('app'),
  barSource: $('barSource'), barConn: $('barConn'),
  btnHome: $('btnHome'), btnBack: $('btnBack'),
  now: $('now'), scrub: $('scrub'), scrubFill: $('scrubFill'), scrubKnob: $('scrubKnob'),
  tNow: $('tNow'), tEnd: $('tEnd'),
  searchForm: $('searchForm'), searchInput: $('searchInput'),
  stage: $('stage'), stageHandle: $('stageHandle'), btnCtx: $('btnCtx'),
  modePad: $('modePad'), modeDpad: $('modeDpad'),
  pad: $('pad'), padHint: $('padHint'), ripple: $('ripple'), dpad: $('dpad'),
  transport: $('transport'), btnPlay: $('btnPlay'), playIcon: $('playIcon'),
  btnBack15: $('btnBack15'), btnFwd15: $('btnFwd15'),
  vol: $('vol'), btnVolume: $('btnVolume'),
  btnVolDown: $('btnVolDown'), btnVolUp: $('btnVolUp'), btnMute: $('btnMute'),
  btnFull: $('btnFull'), btnCc: $('btnCc'),
  btnKeyboard: $('btnKeyboard'),
  kb: $('kb'), kbScrim: $('kbScrim'), kbTitle: $('kbTitle'), kbClose: $('kbClose'),
  kbForm: $('kbForm'), kbInput: $('kbInput'), kbKeys: $('kbKeys'),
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

  if (localStorage.getItem(LEARNED_KEY)) els.pad.classList.add('is-learned');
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
/** Which layout we are in, and whether the user pinned it by hand. */
let context = { context: 'browse', manual: null };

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

  const { playback, capabilities } = next;
  const playing = playback.state === 'playing';
  const source = next.sources.find((s) => s.id === next.source);

  // A local seek outranks the server for a moment: the position it reports was
  // sampled before our seek landed, and letting it through snaps the bar back.
  if (performance.now() >= seekHoldUntil) {
    anchor = { position: playback.position, at: performance.now(), playing, duration: playback.duration };
  } else {
    anchor = { ...anchor, at: performance.now(), playing, duration: playback.duration };
  }

  setContext(nextContext(context, { transport: capabilities.transport, playing }));

  // Watching, the title is the useful label; browsing, it is the source.
  els.barSource.textContent = context.context === 'watch'
    ? (playback.title ?? source?.name ?? 'playing')
    : (source?.name ?? 'launcher');

  els.now.hidden = !capabilities.seek;
  els.tEnd.textContent = formatTime(playback.duration);

  els.playIcon.innerHTML = playing
    ? '<path d="M8 5h3v14H8zM13 5h3v14h-3z"/>'
    : '<path d="M8 5.5v13l11-6.5z"/>';

  // When a source cannot be searched by URL, the same field becomes a way to
  // type into whatever is focused on the TV instead of going dark.
  els.searchInput.placeholder = capabilities.search
    ? 'Search films and series'
    : 'Type to the screen';

  els.kbTitle.textContent = `typing to ${source?.name ?? 'the screen'}`;

  els.hint.textContent = next.hint ?? '';
  renderChips(next);
}

function setContext(nextValue) {
  const changed = nextValue.context !== context.context;
  context = nextValue;

  const hasVideo = Boolean(state?.capabilities.transport);
  els.app.dataset.context = context.context;
  els.app.dataset.video = hasVideo ? 'yes' : 'no';
  els.btnCtx.textContent = context.context === 'watch' ? 'browse' : 'watch';

  // The pad only collapses inside Watch; leaving Watch should not strand the
  // expanded flag where nothing can see it.
  if (context.context !== 'watch') setStage(false);
  if (changed) buzz(6);
}

function setStage(expanded) {
  els.app.dataset.stage = expanded ? 'expanded' : 'collapsed';
  els.stageHandle.setAttribute('aria-expanded', String(expanded));
  els.stageHandle.setAttribute('aria-label', expanded ? 'Collapse trackpad' : 'Expand trackpad');
}

/** An icon that is a file to load, rather than an emoji to print. */
function isArtwork(icon) {
  return /^(https?:\/\/|\/)/.test(icon ?? '');
}

function renderChips(next) {
  const signature = JSON.stringify([next.sources.map((s) => s.id), next.source]);
  if (signature === chipSignature) return;
  chipSignature = signature;

  els.chips.replaceChildren();
  for (const source of next.sources) {
    // Logo only: the marks are more recognisable at a glance than their names,
    // and dropping the labels fits twice as many sources on one row.
    const chip = document.createElement('button');
    chip.className = `chip${source.id === next.source ? ' is-on' : ''}`;
    chip.style.setProperty('--accent', source.color);
    chip.setAttribute('aria-label', source.name);
    chip.title = source.name;

    if (isArtwork(source.icon)) {
      const art = document.createElement('img');
      art.className = 'chip-art';
      art.src = source.icon;
      art.alt = '';
      chip.append(art);
    } else {
      // No logo configured: the emoji, or failing that the initial.
      chip.append(source.icon || source.name.slice(0, 1));
    }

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
  if (seeking || !state?.capabilities.seek || anchor.duration <= 0) return;

  const elapsed = anchor.playing ? (performance.now() - anchor.at) / 1000 : 0;
  const position = Math.min(anchor.position + elapsed, anchor.duration);
  paintScrub(position / anchor.duration, position);
}
requestAnimationFrame(tickScrub);

function paintScrub(fraction, position) {
  els.scrub.style.setProperty('--p', String(fraction));
  els.scrub.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
  els.tNow.textContent = formatTime(position);
}

/* -------------------------------------------------------------------- seek */

let seeking = false;
let seekHoldUntil = 0;

function seekTo(clientX) {
  const fraction = seekFraction(clientX, els.scrub.getBoundingClientRect());
  paintScrub(fraction, fraction * anchor.duration);
  return fraction;
}

els.scrub.addEventListener('pointerdown', (event) => {
  if (!state?.capabilities.seek || anchor.duration <= 0) return;
  els.scrub.setPointerCapture(event.pointerId);
  seeking = true;
  els.scrub.classList.add('is-seeking');
  seekTo(event.clientX);
});

els.scrub.addEventListener('pointermove', (event) => {
  if (seeking) seekTo(event.clientX);
});

function endSeek(event) {
  if (!seeking) return;
  seeking = false;
  els.scrub.classList.remove('is-seeking');

  const fraction = seekTo(event.clientX);
  const target = fraction * anchor.duration;
  // Assume the seek lands, so the bar stays where the thumb left it.
  anchor = { ...anchor, position: target, at: performance.now() };
  seekHoldUntil = performance.now() + SEEK_HOLD_MS;

  buzz(12);
  send({ t: 'media.seek', to: target });
}

els.scrub.addEventListener('pointerup', endSeek);
els.scrub.addEventListener('pointercancel', endSeek);

/* ---------------------------------------------------------------- trackpad */

const pointers = new Map();
let pending = { dx: 0, dy: 0 };
let flushQueued = false;
let gesture = null;
let longPressTimer = null;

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

function cancelLongPress() {
  if (longPressTimer === null) return;
  clearTimeout(longPressTimer);
  longPressTimer = null;
}

/** A still finger held long enough is the right mouse button. */
function armLongPress() {
  cancelLongPress();
  longPressTimer = setTimeout(() => {
    longPressTimer = null;
    if (!gesture || !longPressArmed({ pointers: pointers.size, travel: gesture.travel })) return;
    gesture.longPressFired = true;
    rightClick(gesture.x, gesture.y);
  }, LONGPRESS_MS);
}

function rightClick(clientX, clientY) {
  learned();
  buzz(25);
  fireRipple(clientX, clientY, true);
  send({ t: 'pointer.tap', button: 'right' });
}

/** Once the gestures have been used, the instruction line is just noise. */
function learned() {
  if (localStorage.getItem(LEARNED_KEY)) return;
  localStorage.setItem(LEARNED_KEY, '1');
  els.pad.classList.add('is-learned');
}

els.pad.addEventListener('pointerdown', (event) => {
  // Reaching for the pad means you are done with the volume strip.
  if (!els.vol.hidden) showVolume(false);
  els.pad.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  els.pad.classList.add('is-active');

  if (pointers.size === 1) {
    gesture = {
      startedAt: performance.now(), travel: 0, maxPointers: 1,
      longPressFired: false, x: event.clientX, y: event.clientY,
    };
    armLongPress();
    return;
  }

  // A second finger means scroll or right click, never a long press.
  if (gesture) gesture.maxPointers = Math.max(gesture.maxPointers, pointers.size);
  cancelLongPress();
});

els.pad.addEventListener('pointermove', (event) => {
  const previous = pointers.get(event.pointerId);
  if (!previous) return;

  const dx = event.clientX - previous.x;
  const dy = event.clientY - previous.y;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

  if (gesture) {
    gesture.travel += Math.hypot(dx, dy);
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    if (gesture.travel >= SLOP_PX) cancelLongPress();
  }

  if (pointers.size >= 2) {
    // Two fingers: scroll. Negated so content follows the fingers.
    send({ t: 'pointer.scroll', dy: -dy * 3 });
    return;
  }

  pending.dx += dx;
  pending.dy += dy;
  queueFlush();
});

function endPointer(event) {
  pointers.delete(event.pointerId);
  if (pointers.size > 0) return;

  cancelLongPress();
  els.pad.classList.remove('is-active');
  if (!gesture) return;

  const verdict = recogniseRelease({
    pointers: gesture.maxPointers,
    travel: gesture.travel,
    durationMs: performance.now() - gesture.startedAt,
    longPressFired: gesture.longPressFired,
  });

  if (verdict === 'tap') {
    fireRipple(event.clientX, event.clientY, false);
    buzz();
    send({ t: 'pointer.tap' });
  } else if (verdict === 'rightclick') {
    rightClick(event.clientX, event.clientY);
  }

  gesture = null;
}

els.pad.addEventListener('pointerup', endPointer);
els.pad.addEventListener('pointercancel', endPointer);

function fireRipple(clientX, clientY, isRight) {
  const rect = els.pad.getBoundingClientRect();
  els.ripple.style.left = `${clientX - rect.left}px`;
  els.ripple.style.top = `${clientY - rect.top}px`;
  els.ripple.classList.toggle('is-right', isRight);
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

/* ------------------------------------------------------------------ layout */

els.stageHandle.addEventListener('click', () => {
  buzz();
  setStage(els.app.dataset.stage !== 'expanded');
});

// Pinned by hand, the layout stops following playback until the video ends.
els.btnCtx.addEventListener('click', () => {
  buzz(12);
  setContext(pinContext(context, context.context === 'watch' ? 'browse' : 'watch'));
});

/* ------------------------------------------------------------------ volume */

/** Idle time before the volume strip gives the pad its space back. */
const VOLUME_HIDE_MS = 3000;
let volumeTimer = null;

function showVolume(open) {
  els.vol.hidden = !open;
  els.btnVolume.classList.toggle('is-on', open);
  els.btnVolume.setAttribute('aria-expanded', String(open));

  clearTimeout(volumeTimer);
  if (open) volumeTimer = setTimeout(() => showVolume(false), VOLUME_HIDE_MS);
}

els.btnVolume.addEventListener('click', () => {
  buzz();
  showVolume(els.vol.hidden);
});

// Any press inside restarts the clock, so a run of taps is never cut off.
els.vol.addEventListener('click', () => showVolume(true));

/* ---------------------------------------------------------------- keyboard */

/*
 * The phone's keyboard, mirrored onto whatever the TV has focused.
 *
 * Every edit is diffed against what we believe the TV is holding and sent as
 * backspaces plus the replacement tail, so a site that filters as you type does
 * — Netflix narrows its grid on each letter rather than only on submit. The
 * alternative, sending the whole string on submit, loses that entirely.
 *
 * `kbMirrored` is that belief. It starts empty on every open, which assumes the
 * TV's field is empty too; `clear` is the way out when it was not.
 */

/** Coalesces a fast typist into a few frames instead of one per keystroke. */
const KB_SYNC_MS = 90;
/**
 * Backspaces sent by `clear` when we have not typed anything yet, to wipe a
 * field that already held something — a search box remembering the last query
 * is the common case. Longer than any query worth retyping by thumb.
 */
const KB_WIPE = 32;

let kbMirrored = '';
let kbTimer = null;

function kbSchedule() {
  if (kbTimer !== null) return;
  kbTimer = setTimeout(kbFlush, KB_SYNC_MS);
}

/** Send everything the TV is behind on. Safe to call when there is nothing. */
function kbFlush() {
  clearTimeout(kbTimer);
  kbTimer = null;

  const next = els.kbInput.value;
  const commands = keystrokesFor(kbMirrored, next);
  kbMirrored = next;
  for (const command of commands) send(command);
}

/*
 * A fixed element does not move for the soft keyboard, so the sheet would sit
 * behind it. The visual viewport is the only thing that knows how much of the
 * window the keyboard took.
 */
const viewport = window.visualViewport;

function placeSheet() {
  if (els.kb.hidden) return;
  const covered = viewport
    ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
    : 0;
  els.kb.style.setProperty('--kb-inset', `${covered}px`);
  // With the keyboard up there is no home indicator to clear underneath.
  els.kb.dataset.soft = covered > 0 ? 'up' : 'down';
}

viewport?.addEventListener('resize', placeSheet);
viewport?.addEventListener('scroll', placeSheet);

function openKeyboard() {
  if (!els.vol.hidden) showVolume(false);
  kbMirrored = '';
  els.kbInput.value = '';
  els.kb.hidden = false;
  els.btnKeyboard.classList.add('is-on');
  els.btnKeyboard.setAttribute('aria-expanded', 'true');
  placeSheet();
  // Has to be synchronous inside the tap or the phone will not raise its
  // keyboard: focus() only counts as user-initiated within the gesture.
  els.kbInput.focus();
}

function closeKeyboard() {
  kbFlush();
  els.kbInput.blur();
  els.kb.hidden = true;
  els.btnKeyboard.classList.remove('is-on');
  els.btnKeyboard.setAttribute('aria-expanded', 'false');
}

els.btnKeyboard.addEventListener('click', () => {
  buzz();
  if (els.kb.hidden) openKeyboard();
  else closeKeyboard();
});

els.kbClose.addEventListener('click', () => {
  buzz();
  closeKeyboard();
});

els.kbScrim.addEventListener('click', closeKeyboard);

els.kbInput.addEventListener('input', kbSchedule);

// Enter is the phone keyboard's go key as well as the button in the row.
els.kbForm.addEventListener('submit', (event) => {
  event.preventDefault();
  kbSend('enter');
});

// Pressing a key must not steal focus, or the phone's keyboard slides away
// under the sheet and every following letter goes nowhere.
els.kbKeys.addEventListener('pointerdown', (event) => event.preventDefault());

els.kbKeys.addEventListener('click', (event) => {
  const action = event.target.closest('[data-kb]')?.dataset.kb;
  if (action) kbSend(action);
});

function kbSend(action) {
  buzz(action === 'enter' ? 14 : 8);

  if (action === 'clear') {
    const pending = kbMirrored.length;
    els.kbInput.value = '';
    kbFlush();
    // Nothing of ours to remove means the field was not ours to begin with.
    if (pending === 0) for (const command of backspaces(KB_WIPE)) send(command);
    els.kbInput.focus();
    return;
  }

  // Anything not yet mirrored has to land before the key that acts on it.
  kbFlush();
  send({ t: 'key', key: action === 'enter' ? 'Enter' : action === 'tab' ? 'Tab' : 'Escape' });
}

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
// 'c' is the subtitle toggle in every player we drive, and it is already an
// allowed key, so this needs nothing on the server.
bind(els.btnCc, { t: 'key', key: 'c' });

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
