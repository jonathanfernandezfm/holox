/**
 * Screenshots the Library through holox's own browser, so a skin can be judged
 * against the thing it is meant to look like rather than in a design tool.
 *
 * Verification for a skin is visual — no assertion tells you whether it is
 * beautiful. What this buys is a repeatable set of the same surfaces, shot the
 * same way, so before/after is a real comparison and a Jellyfin upgrade that
 * chips the theme shows up as a picture rather than a surprise on the sofa.
 *
 * Shots come from the live TV tab at its real size. Nothing is emulated: what
 * lands in shots/ is what is on the television.
 *
 * Requires holox to be running. Usage:
 *   node scripts/shots-jellyfin.mjs            # -> shots/jellyfin/
 *   node scripts/shots-jellyfin.mjs baseline   # -> shots/jellyfin-baseline/
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import CDP from 'chrome-remote-interface';

const CDP_PORT = Number(process.env.HOLOX_CDP_PORT ?? 9222);
const JELLYFIN = (process.env.JELLYFIN_URL ?? 'http://localhost:8096').replace(/\/+$/, '');
const label = process.argv[2];
const OUT = resolve('shots', label ? `jellyfin-${label}` : 'jellyfin');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The 10.11 hash routes. If one of these ever moves, the shot still gets taken
 * and the reported hash will not match what was asked for — which is the point
 * of printing it.
 */
const ROUTES = [
  { name: '1-home', hash: '#/home.html', settle: 4000 },
  { name: '2-search', hash: '#/search.html?query=a', settle: 3000 },
  { name: '3-favorites', hash: '#/home.html?tab=1', settle: 3000 },
];

const client = await CDP({ port: CDP_PORT }).catch(() => null);
if (!client) {
  console.error(`no browser on CDP port ${CDP_PORT} — is holox running?`);
  process.exit(1);
}

// The Library keeps its own warm tab. Shoot that one: it is the tab the skin
// was registered on, and the one the television actually shows.
const targets = await CDP.List({ port: CDP_PORT });
const target = targets.find((t) => t.type === 'page' && t.url.startsWith(JELLYFIN));
if (!target) {
  console.error(`no tab is on ${JELLYFIN} — open the Library tile on the TV first`);
  await client.close();
  process.exit(1);
}
await client.close();

const tab = await CDP({ port: CDP_PORT, target: target.id });
await tab.Page.enable();
await tab.Runtime.enable();

const evaluate = async (expression) => {
  const { result } = await tab.Runtime.evaluate({ expression, returnByValue: true });
  return result.value;
};

await mkdir(OUT, { recursive: true });

/**
 * Jellyfin stores its session in the page, so the item id for a detail shot can
 * be asked for rather than hardcoded. Without it we simply take one shot fewer.
 */
const detail = await (async () => {
  try {
    const creds = JSON.parse(await evaluate(`localStorage.getItem('jellyfin_credentials')`) ?? 'null');
    const server = creds?.Servers?.find((s) => s.AccessToken && s.UserId);
    if (!server) return null;

    const url =
      `${JELLYFIN}/Users/${server.UserId}/Items` +
      `?Recursive=true&IncludeItemTypes=Movie,Series&Limit=1&SortBy=DateCreated&SortOrder=Descending`;
    const res = await fetch(url, { headers: { 'X-Emby-Token': server.AccessToken } });
    if (!res.ok) return null;

    const id = (await res.json())?.Items?.[0]?.Id;
    return id ? { name: '4-detail', hash: `#/details?id=${id}`, settle: 4000 } : null;
  } catch {
    return null;
  }
})();

if (!detail) console.warn('skipping the detail shot: no signed-in session to ask for an item');

const shots = detail ? [...ROUTES, detail] : ROUTES;

for (const route of shots) {
  await tab.Page.navigate({ url: `${JELLYFIN}/web/index.html${route.hash}` });
  await sleep(route.settle);

  const state = await evaluate(`JSON.stringify({
    hash: location.hash,
    layout: document.documentElement.className,
    skinned: !!document.documentElement.dataset.holoxSkin,
  })`);

  const { data } = await tab.Page.captureScreenshot({ format: 'png' });
  const file = resolve(OUT, `${route.name}.png`);
  await writeFile(file, Buffer.from(data, 'base64'));
  console.log(`${route.name.padEnd(12)} ${state}`);
}

// Leave the TV on the library rather than on whatever was shot last.
await tab.Page.navigate({ url: `${JELLYFIN}/web/index.html#/home.html` });
await tab.close();

console.log(`\n${shots.length} shots in ${OUT}`);
process.exit(0);
