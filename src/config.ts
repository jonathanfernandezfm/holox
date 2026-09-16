/**
 * Settings and the user-editable source registry.
 *
 * A "source" is anything the TV can hand its screen to. Today every source is
 * a web target: a URL plus an optional adapter name. Adding Netflix, a library
 * server, or any site is one JSON entry.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { logger } from './logger.js';

const log = logger('config');

/**
 * Where web/, config/ and .holox/ live. From source that is the repo; in the
 * packaged holox.exe, whose bundle has no module URL, it is the folder the exe
 * sits in.
 */
export const ROOT =
  process.env['HOLOX_ROOT'] ??
  (import.meta.url ? resolve(dirname(fileURLToPath(import.meta.url)), '..') : dirname(process.execPath));

const SourceSchema = z.object({
  /** Stable identifier used on the wire. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'id must be lowercase kebab-case'),
  name: z.string().min(1).max(40),
  url: z.string().url(),
  /** Name of an adapter in src/browser/adapters. Omit for generic handling. */
  adapter: z.string().optional(),
  /** Accent colour for the launcher tile. */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#6366f1'),
  /** Emoji/short glyph, or an http(s) URL to artwork. */
  icon: z.string().max(300).default('▶'),
  /**
   * Refuse to let the page itself navigate to another site. For ad-heavy
   * sources whose clicks hijack the tab; leave off for anything whose sign-in
   * crosses domains.
   */
  stayOnSite: z.boolean().default(false),
});

export type SourceConfig = z.infer<typeof SourceSchema>;

const ConfigSchema = z.object({
  sources: z.array(SourceSchema).max(50),
});

export interface Settings {
  /** Port for the HTTP + WebSocket server. */
  port: number;
  /** Interface to bind. 0.0.0.0 so the phone can reach it over the LAN. */
  host: string;
  /** DevTools Protocol port Edge is launched with. Loopback only. */
  cdpPort: number;
  /** Absolute path to msedge.exe. */
  edgePath: string;
  /** Dedicated browser profile, kept away from the user's normal Edge profile. */
  profileDir: string;
  /** Advertise holox.local over mDNS. */
  mdns: boolean;
  /** Require a paired token. Disable only for local development. */
  auth: boolean;
  /** Launch and supervise Edge. Disable to attach to a browser you started. */
  manageBrowser: boolean;
  /** Fullscreen kiosk. Turn off during development so the window is movable. */
  kiosk: boolean;
}

/**
 * Edge install locations, derived from the environment rather than hardcoded,
 * so a non-default drive or a user-scoped install still resolves.
 */
function edgeCandidates(): string[] {
  const roots = [
    process.env['ProgramFiles(x86)'],
    process.env['ProgramFiles'],
    process.env['LOCALAPPDATA'],
  ].filter((root): root is string => Boolean(root));
  return roots.map((root) => join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
}

function findEdge(): string {
  const override = process.env['HOLOX_EDGE'];
  if (override) return override;

  const candidates = edgeCandidates();
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  log.warn('Edge not found; set HOLOX_EDGE to the full path of msedge.exe');
  return candidates[0] ?? 'msedge.exe';
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  return raw !== '0' && raw.toLowerCase() !== 'false';
}

export function loadSettings(): Settings {
  return {
    port: envInt('HOLOX_PORT', 8722),
    host: process.env['HOLOX_HOST'] ?? '0.0.0.0',
    cdpPort: envInt('HOLOX_CDP_PORT', 9222),
    edgePath: findEdge(),
    profileDir: process.env['HOLOX_PROFILE'] ?? resolve(ROOT, '.holox', 'edge-profile'),
    mdns: envBool('HOLOX_MDNS', true),
    auth: envBool('HOLOX_AUTH', true),
    manageBrowser: envBool('HOLOX_MANAGE_BROWSER', true),
    kiosk: envBool('HOLOX_KIOSK', true),
  };
}

/** Shipped defaults, written on first run so the file is there to edit. */
const DEFAULT_SOURCES: unknown = {
  sources: [
    {
      id: 'jellyfin',
      name: 'Library',
      url: 'http://localhost:8096',
      adapter: 'jellyfin',
      color: '#00a4dc',
      icon: '🎬',
    },
    {
      id: 'youtube',
      name: 'YouTube',
      url: 'https://www.youtube.com',
      adapter: 'youtube',
      color: '#ff0033',
      icon: '📺',
    },
  ],
};

export const SOURCES_PATH = resolve(ROOT, 'config', 'sources.json');

export function loadSources(path: string = SOURCES_PATH): SourceConfig[] {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(DEFAULT_SOURCES, null, 2)}\n`, 'utf8');
    log.info(`wrote starter source list to ${path}`);
  }
  const parsed = ConfigSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `  sources${i.path.length ? `.${i.path.join('.')}` : ''}: ${i.message}`)
      .join('\n');
    throw new Error(`${path} is not valid:\n${detail}`);
  }
  const seen = new Set<string>();
  for (const source of parsed.data.sources) {
    if (seen.has(source.id)) throw new Error(`${path}: duplicate source id "${source.id}"`);
    seen.add(source.id);
  }
  return parsed.data.sources;
}
