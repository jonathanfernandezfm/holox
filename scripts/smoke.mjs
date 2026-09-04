/**
 * End-to-end smoke test against a running holox instance.
 * Throwaway: proves the wiring works, not a substitute for the unit tests.
 */
import { readFileSync } from 'node:fs';
import WebSocket from 'ws';
import CDP from 'chrome-remote-interface';

const BASE = 'http://127.0.0.1:8722';
const CDP_PORT = 9222;

let passed = 0;
let failed = 0;

function check(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name} ${detail}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The supervisor may relaunch the browser mid-run, which is correct behaviour
 * but briefly makes DevTools unreachable. Treat that as "no targets yet"
 * instead of crashing the whole run.
 */
async function targets() {
  try {
    const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok ? await res.json() : [];
  } catch {
    return [];
  }
}

/** Poll the browser's target list until some page URL matches. */
async function waitForUrl(predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const list = await targets();
    const hit = list.find((t) => t.type === 'page' && predicate(t.url));
    if (hit) return hit;
    await sleep(400);
  }
  return null;
}

console.log('\nholox end-to-end\n');

// --- HTTP ------------------------------------------------------------------

const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
check('GET /api/health', health.ok === true);

const info = await fetch(`${BASE}/api/info`).then((r) => r.json());
check('GET /api/info returns a LAN url', typeof info.lanUrl === 'string' && info.lanUrl.includes(':8722'));
check('pairing code exposed to loopback', /^[A-Z0-9]{6}$/.test(info.pairingCode ?? ''), info.pairingCode);

const qr = await fetch(`${BASE}/api/qr.png`);
const qrBytes = Buffer.from(await qr.arrayBuffer());
check('GET /api/qr.png returns a png', qr.ok && qrBytes.subarray(1, 4).toString() === 'PNG');

const remoteHtml = await fetch(`${BASE}/`).then((r) => r.text());
check('remote UI is served at /', remoteHtml.includes('holox remote'));

const tvHtml = await fetch(`${BASE}/tv/`).then((r) => r.text());
check('TV launcher is served at /tv/', tvHtml.includes('brand-mark'));

// --- pairing ---------------------------------------------------------------

const badPair = await fetch(`${BASE}/api/pair`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code: 'ZZZZZZ', label: 'test' }),
});
check('wrong pairing code is rejected', badPair.status === 401);

const paired = await fetch(`${BASE}/api/pair`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code: info.pairingCode, label: 'verify-script' }),
}).then((r) => r.json());
check('correct pairing code issues a token', typeof paired.token === 'string' && paired.token.length > 20);

// --- websocket -------------------------------------------------------------

const socket = new WebSocket(`ws://127.0.0.1:8722/ws?token=${paired.token}&label=verify`);
const frames = [];
socket.on('message', (data) => frames.push(JSON.parse(data.toString())));
await new Promise((resolve, reject) => {
  socket.once('open', resolve);
  socket.once('error', reject);
});
check('websocket accepts a paired token', socket.readyState === WebSocket.OPEN);

await sleep(400);
const first = frames.find((f) => f.t === 'state');
check('server pushes state on connect', Boolean(first));
// Compare against the config rather than a hardcoded count, so adding a tile
// does not fail the suite.
const configured = JSON.parse(
  readFileSync(new URL('../config/sources.json', import.meta.url), 'utf8'),
).sources;
check('state lists every configured source',
  (first?.state.sources ?? []).length === configured.length,
  `${first?.state.sources?.length} vs ${configured.length} in sources.json`);
check('state reports the browser as connected', first?.state.browserConnected === true);

const send = (msg) => socket.send(JSON.stringify(msg));

send({ t: 'ping' });
await sleep(200);
check('ping is answered', frames.some((f) => f.t === 'pong'));

send({ t: 'nonsense' });
await sleep(200);
check('unknown command is rejected, not crashed on', frames.some((f) => f.t === 'error'));

// --- driving the browser ---------------------------------------------------

const probeUrl = `${BASE}/tv/?probe=cast`;
send({ t: 'cast.url', url: probeUrl });
const cast = await waitForUrl((url) => url.includes('probe=cast'));
check('cast.url navigates the TV', Boolean(cast), cast ? '' : '(no tab reached the url)');

// The cursor overlay is injected on pointer movement; without it the trackpad
// would move an invisible pointer.
send({ t: 'pointer.move', dx: 40, dy: 25 });
await sleep(600);
send({ t: 'pointer.move', dx: 5, dy: 5 });
await sleep(600);

let cursorFound = false;
try {
  const client = await CDP({ port: CDP_PORT, target: cast.id });
  const result = await client.Runtime.evaluate({
    expression: "Boolean(document.getElementById('__holox-cursor'))",
    returnByValue: true,
  });
  cursorFound = result.result.value === true;
  await client.close();
} catch (err) {
  console.log(`        (cdp evaluate failed: ${err.message})`);
}
check('pointer movement injects a visible cursor', cursorFound);

send({ t: 'source.home' });
const home = await waitForUrl((url) => url.endsWith('/tv/'), 8000);
check('source.home returns to the launcher', Boolean(home));

/** Wait for a broadcast state matching a predicate. */
async function waitForState(predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = frames.filter((f) => f.t === 'state').reverse().find((f) => predicate(f.state));
    if (match) return match.state;
    await sleep(200);
  }
  return null;
}

/*
 * Regression guard. The launcher used to render inert <article> tiles, so a tap
 * from the remote dispatched a real click, landed on the correct tile, and did
 * nothing whatsoever — invisible to every other test here.
 */
let tileTag = null;
let opened = null;
if (home) {
  try {
    const client = await CDP({ port: CDP_PORT, target: home.id });
    const tag = await client.Runtime.evaluate({
      expression: "document.querySelector('.tile')?.tagName ?? null",
      returnByValue: true,
    });
    tileTag = tag.result.value;
    await client.Runtime.evaluate({ expression: "document.querySelector('.tile')?.click()" });
    await client.close();
    opened = await waitForState((state) => state.source !== null);
  } catch (err) {
    console.log(`        (tile check failed: ${err.message})`);
  }
}
check('launcher tiles are activatable buttons', tileTag === 'BUTTON', `got ${tileTag}`);
check('activating a launcher tile opens that source', Boolean(opened), opened ? '' : '(state.source stayed null)');

// Search goes through the adapter's URL template. Needs internet; reported
// separately so an offline machine does not look like a broken build.
send({ t: 'source.open', id: 'youtube' });
const yt = await waitForUrl((url) => url.includes('youtube.com'), 12000);
if (!yt) {
  console.log('  SKIP  youtube source (no internet?)');
} else {
  check('source.open opens the configured source', true);
  send({ t: 'search', q: 'blade runner' });
  const searched = await waitForUrl((url) => url.includes('search_query=blade+runner') || url.includes('search_query=blade%20runner'), 12000);
  check('search navigates to the adapter search url', Boolean(searched), searched?.url ?? '');
}

socket.close();

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
