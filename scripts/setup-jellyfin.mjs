/**
 * One-shot Jellyfin setup: completes the startup wizard and creates the movie
 * and series libraries.
 *
 * Safe to re-run. If the wizard is already complete it skips straight to
 * checking the libraries, and it never removes anything.
 *
 * Usage: node scripts/setup-jellyfin.mjs [mediaRoot]
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.JELLYFIN_URL ?? 'http://localhost:8096';
const MEDIA_ROOT = process.argv[2] ?? 'F:\\Media';
const USERNAME = process.env.JELLYFIN_USER ?? 'jonathan';
/*
 * Jellyfin 10.11 refuses an empty password, so one is generated rather than
 * shipping a well-known default. Kept typable because it may have to be entered
 * on a TV. Remote access is disabled below, so this is a LAN-only credential.
 */
const PASSWORD =
  process.env.JELLYFIN_PASSWORD ??
  `holox-media-${String(Math.floor(Math.random() * 9000) + 1000)}`;

const LIBRARIES = [
  { name: 'Movies', collectionType: 'movies', folder: 'Movies' },
  { name: 'Series', collectionType: 'tvshows', folder: 'Series' },
];

const AUTH_HEADER =
  'MediaBrowser Client="holox", Device="setup", DeviceId="holox-setup", Version="0.1.0"';

async function api(path, { method = 'GET', body, token } = {}) {
  const headers = { Authorization: token ? `${AUTH_HEADER}, Token="${token}"` : AUTH_HEADER };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status} ${text.slice(0, 200)}`);
  }
  return text ? JSON.parse(text) : null;
}

const info = await api('/System/Info/Public');
console.log(`Jellyfin ${info.Version} on ${info.ServerName}`);

/* ---------------------------------------------------------------- folders */

for (const library of LIBRARIES) {
  const path = join(MEDIA_ROOT, library.folder);
  mkdirSync(path, { recursive: true });
  console.log(`  folder ready: ${path}`);
}

/* ----------------------------------------------------------------- wizard */

if (!info.StartupWizardCompleted) {
  console.log('\nrunning the startup wizard...');

  await api('/Startup/Configuration', {
    method: 'POST',
    body: {
      UICulture: 'en-US',
      MetadataCountryCode: 'ES',
      PreferredMetadataLanguage: 'en',
    },
  });
  console.log('  configuration set');

  // Reading this first is what the real wizard does; some builds require it
  // before the user can be created.
  await api('/Startup/User').catch(() => null);
  await api('/Startup/User', {
    method: 'POST',
    body: { Name: USERNAME, Password: PASSWORD },
  });
  console.log(`  created user "${USERNAME}" with password: ${PASSWORD}`);

  // LAN only. Nothing here should be reachable from the internet.
  await api('/Startup/RemoteAccess', {
    method: 'POST',
    body: { EnableRemoteAccess: false, EnableAutomaticPortMapping: false },
  }).catch(() => console.log('  (remote access step not supported; skipped)'));

  await api('/Startup/Complete', { method: 'POST' });
  console.log('  wizard complete');
} else {
  console.log('\nstartup wizard already completed; skipping');
}

/* ------------------------------------------------------------ credentials */

const auth = await api('/Users/AuthenticateByName', {
  method: 'POST',
  body: { Username: USERNAME, Pw: PASSWORD },
});
const token = auth.AccessToken;
console.log(`\nauthenticated as ${auth.User.Name}`);

/* --------------------------------------------------------------- libraries */

const existing = await api('/Library/VirtualFolders', { token });
const existingNames = new Set(existing.map((folder) => folder.Name));

for (const library of LIBRARIES) {
  if (existingNames.has(library.name)) {
    console.log(`  library "${library.name}" already exists`);
    continue;
  }
  const path = join(MEDIA_ROOT, library.folder);
  const query = new URLSearchParams({
    name: library.name,
    collectionType: library.collectionType,
    refreshLibrary: 'true',
  });
  await api(`/Library/VirtualFolders?${query}`, {
    method: 'POST',
    token,
    body: { LibraryOptions: { PathInfos: [{ Path: path }] } },
  });
  console.log(`  created library "${library.name}" -> ${path}`);
}

const finalFolders = await api('/Library/VirtualFolders', { token });
console.log('\nlibraries now:');
for (const folder of finalFolders) {
  console.log(`  ${folder.Name} [${folder.CollectionType ?? 'mixed'}] ${folder.Locations.join(', ')}`);
}
console.log(`\nJellyfin web UI: ${BASE}/web/`);
console.log(`Sign in as "${USERNAME}" / "${PASSWORD}"`);
console.log('Change the password in Jellyfin under Dashboard > Users.');
