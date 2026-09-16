/**
 * Package holox as a folder you can copy to any Windows machine and run:
 *
 *   release/holox/
 *     holox.exe            node, holox and every dependency in one file
 *     web/                 the TV and phone UIs, and skins
 *     config/sources.json  the tiles
 *
 * plus release/holox-<version>-win-x64.zip of the same.
 *
 * holox.exe is a Node single executable application: the bundled app is
 * injected into a copy of the node.exe running this script, so the target
 * machine needs neither Node nor npm install. web/ and config/ stay loose
 * files next to it, because both are meant to be edited.
 *
 * Nothing from .holox/ is included. That folder holds pairing tokens and the
 * browser profile with its signed-in cookies, and must not travel in a zip.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { inject } from 'postject';

const ROOT = resolve(import.meta.dirname, '..');
const BUILD = resolve(ROOT, 'build', 'sea');
const OUT = resolve(ROOT, 'release', 'holox');
const { version } = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
const ZIP = resolve(ROOT, 'release', `holox-${version}-win-x64.zip`);

if (process.platform !== 'win32') {
  console.error('holox.exe has to be built on Windows: it is made from the node.exe running this script.');
  process.exit(1);
}

const step = (text) => console.log(`- ${text}`);

rmSync(BUILD, { recursive: true, force: true });
rmSync(OUT, { recursive: true, force: true });
rmSync(ZIP, { force: true });
mkdirSync(BUILD, { recursive: true });
mkdirSync(OUT, { recursive: true });

step('bundling');
await build({
  entryPoints: [resolve(ROOT, 'src', 'exe.ts')],
  outfile: resolve(BUILD, 'holox.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: `node${process.versions.node.split('.')[0]}`,
  // ws tries these native speed-ups and carries on without them.
  external: ['bufferutil', 'utf-8-validate'],
  // config.ts falls back to the exe's folder when there is no module URL.
  logOverride: { 'empty-import-meta': 'silent' },
  logLevel: 'warning',
});

step('building the executable blob');
const seaConfig = resolve(BUILD, 'sea-config.json');
const blob = resolve(BUILD, 'holox.blob');
writeFileSync(
  seaConfig,
  JSON.stringify({ main: resolve(BUILD, 'holox.cjs'), output: blob, disableExperimentalSEAWarning: true }),
);
execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });

step(`injecting into node ${process.version}`);
const exe = resolve(OUT, 'holox.exe');
copyFileSync(process.execPath, exe);
await inject(exe, 'NODE_SEA_BLOB', readFileSync(blob), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
});

step('copying web/ and config/');
cpSync(resolve(ROOT, 'web'), resolve(OUT, 'web'), { recursive: true });
mkdirSync(resolve(OUT, 'config'), { recursive: true });
copyFileSync(resolve(ROOT, 'config', 'sources.json'), resolve(OUT, 'config', 'sources.json'));
writeFileSync(
  resolve(OUT, 'README.txt'),
  [
    `holox ${version}`,
    '',
    'Double-click holox.exe. It checks this machine (Edge, network, firewall,',
    'power settings, your local sources), offers to fix what it can, then starts',
    'holox fullscreen on the TV. Scan the QR code on the TV with your phone.',
    '',
    'Closing the holox window stops holox.',
    '',
    '  holox.exe --check    only check, do not start',
    '  holox.exe --fix      fix without asking',
    '  holox.exe --no-fix   never ask (use this to start holox at log on)',
    '',
    'Edit config/sources.json to change the tiles; restart holox afterwards.',
    'Pairings and browser sign-ins are kept in .holox/ next to holox.exe.',
    '',
  ].join('\r\n'),
);

step('zipping');
execFileSync(
  'powershell.exe',
  ['-NoProfile', '-Command', `Compress-Archive -Path '${OUT}' -DestinationPath '${ZIP}' -Force`],
  { stdio: 'inherit' },
);

console.log(`\nDone:\n  ${exe}\n  ${ZIP}`);
