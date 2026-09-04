/**
 * Installs subtitle plugins and tunes metadata/subtitle preferences.
 *
 * Safe to re-run: already-installed plugins are skipped and library options are
 * merged rather than replaced.
 *
 * Usage: node scripts/configure-jellyfin.mjs <username> <password>
 */
const BASE = process.env.JELLYFIN_URL ?? 'http://localhost:8096';
const [username, password] = process.argv.slice(2);

if (!username || !password) {
  console.error('usage: node scripts/configure-jellyfin.mjs <username> <password>');
  process.exit(1);
}

/** Metadata and subtitles default to Spanish, with English as the fallback. */
const METADATA_LANGUAGE = process.env.JELLYFIN_LANG ?? 'es';
const COUNTRY = process.env.JELLYFIN_COUNTRY ?? 'ES';
const SUBTITLE_LANGUAGES = (process.env.JELLYFIN_SUBS ?? 'spa,eng').split(',');

/** No API keys needed for either of these. */
const WANTED_PLUGINS = [
  'Open Subtitles',
  // Pulls subtitles already embedded in a file out into sidecar tracks, so they
  // are selectable without re-encoding. Needs no account at all.
  'Subtitle Extract',
];

const AUTH = 'MediaBrowser Client="holox", Device="setup", DeviceId="holox-setup", Version="0.1.0"';
let token = null;

async function api(path, { method = 'GET', body, raw = false } = {}) {
  const headers = { Authorization: token ? `${AUTH}, Token="${token}"` : AUTH };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${text.slice(0, 200)}`);
  if (raw) return text;
  return text ? JSON.parse(text) : null;
}

const auth = await api('/Users/AuthenticateByName', {
  method: 'POST',
  body: { Username: username, Pw: password },
});
token = auth.AccessToken;
console.log(`authenticated as ${auth.User.Name}\n`);

/* ---------------------------------------------------------------- plugins */

const catalog = await api('/Packages');
const installed = await api('/Plugins');
const installedNames = new Set(installed.map((p) => p.Name));

for (const wanted of WANTED_PLUGINS) {
  if (installedNames.has(wanted)) {
    console.log(`  plugin "${wanted}" already installed`);
    continue;
  }
  const pkg = catalog.find((p) => p.name === wanted);
  if (!pkg) {
    console.log(`  plugin "${wanted}" not in the catalogue; skipped`);
    continue;
  }
  const latest = pkg.versions?.[0];
  if (!latest) {
    console.log(`  plugin "${wanted}" has no versions; skipped`);
    continue;
  }
  const query = new URLSearchParams({
    assemblyGuid: pkg.guid,
    version: latest.version,
    repositoryUrl: latest.repositoryUrl ?? '',
  });
  await api(`/Packages/Installed/${encodeURIComponent(wanted)}?${query}`, { method: 'POST', raw: true });
  console.log(`  installed "${wanted}" ${latest.version}`);
}

/* -------------------------------------------------------------- libraries */

const folders = await api('/Library/VirtualFolders');
for (const folder of folders) {
  const options = {
    ...folder.LibraryOptions,
    PreferredMetadataLanguage: METADATA_LANGUAGE,
    MetadataCountryCode: COUNTRY,
    SubtitleDownloadLanguages: SUBTITLE_LANGUAGES,
    // Keep artwork and NFOs beside the media so the library survives a rebuild.
    SaveLocalMetadata: true,
    SkipSubtitlesIfEmbeddedSubtitlesPresent: false,
    SkipSubtitlesIfAudioTrackMatches: false,
    RequirePerfectSubtitleMatch: false,
  };
  await api(`/Library/VirtualFolders/LibraryOptions`, {
    method: 'POST',
    body: { Id: folder.ItemId, LibraryOptions: options },
  });
  console.log(`  configured "${folder.Name}": metadata ${METADATA_LANGUAGE}/${COUNTRY}, subs ${SUBTITLE_LANGUAGES.join('+')}`);
}

/* ------------------------------------------------------------------- user */

const config = auth.User.Configuration ?? {};
await api(`/Users/${auth.User.Id}/Configuration`, {
  method: 'POST',
  body: {
    ...config,
    SubtitleLanguagePreference: SUBTITLE_LANGUAGES[0],
    SubtitleMode: 'Default',
    DisplayMissingEpisodes: false,
  },
});
console.log(`  user subtitle preference: ${SUBTITLE_LANGUAGES[0]}`);

console.log('\nRestart the Jellyfin service for newly installed plugins to load.');
console.log('Open Subtitles needs a free opensubtitles.com account:');
console.log('  Dashboard > Plugins > Open Subtitles > enter username and password.');
