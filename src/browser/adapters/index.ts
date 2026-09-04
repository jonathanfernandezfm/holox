/**
 * Adapters teach holox how to search a particular site. They are deliberately
 * tiny and data-shaped so adding one is a few lines rather than a module.
 *
 * Search is attempted in order of robustness:
 *   1. searchUrl  — navigate the source's tab to its own search URL. Nothing
 *                   about this breaks when the site redesigns its markup.
 *   2. searchScript — a site-specific expression, for sites with no search URL.
 *   3. generic    — best-effort: find the page's search box and type into it.
 *   4. give up    — the remote reports search as unavailable and says why.
 *
 * Transport (play/pause/seek) is NOT handled here; the generic <video> probe
 * covers it everywhere, so an adapter is never required to watch something.
 */
import type { BrowserBridge } from '../cdp.js';
import { logger } from '../../logger.js';

const log = logger('adapter');

export interface Adapter {
  id: string;
  /** URL template containing {q}, which is replaced with the encoded query. */
  searchUrl?: string;
  /** Expression returning true on success, used when there is no search URL. */
  searchScript?: (query: string) => string;
}

export const ADAPTERS: Record<string, Adapter> = {
  jellyfin: {
    id: 'jellyfin',
    // Jellyfin's web client is a hash router, so search is pure URL state.
    searchUrl: '{base}/web/index.html#/search.html?query={q}',
  },
  youtube: {
    id: 'youtube',
    searchUrl: 'https://www.youtube.com/results?search_query={q}',
  },
  netflix: {
    id: 'netflix',
    searchUrl: 'https://www.netflix.com/search?q={q}',
  },
  primevideo: {
    id: 'primevideo',
    searchUrl: 'https://www.primevideo.com/search?phrase={q}',
  },
  rtve: {
    id: 'rtve',
    searchUrl: 'https://www.rtve.es/play/buscador/?q={q}',
  },
  archive: {
    id: 'archive',
    // Restricted to films, otherwise the results are mostly books and audio.
    searchUrl: 'https://archive.org/search?query={q}&and[]=mediatype%3A%22movies%22',
  },
  generic: {
    id: 'generic',
  },
};

/**
 * Best-effort in-page search. Uses the native value setter because React and
 * Vue inputs ignore a plain `input.value = x` assignment — they only react to
 * the setter plus a dispatched input event.
 */
export function genericSearchScript(query: string): string {
  const q = JSON.stringify(query);
  return `(() => {
  const selectors = [
    'input[type="search"]',
    'input[name="q"]', 'input[name="query"]', 'input[name="s"]',
    'input[placeholder*="search" i]', 'input[aria-label*="search" i]',
    'input[placeholder*="buscar" i]', 'input[aria-label*="buscar" i]',
    '[role="searchbox"]', '[role="combobox"] input',
  ];
  let input = null;
  for (const sel of selectors) {
    const found = Array.from(document.querySelectorAll(sel))
      .find((el) => el.offsetParent !== null || el.getClientRects().length);
    if (found) { input = found; break; }
  }
  if (!input) return false;

  const proto = Object.getPrototypeOf(input);
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  input.focus();
  if (setter) { setter.call(input, ${q}); } else { input.value = ${q}; }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));

  for (const type of ['keydown', 'keypress', 'keyup']) {
    input.dispatchEvent(new KeyboardEvent(type, {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
    }));
  }
  const form = input.closest('form');
  if (form && typeof form.requestSubmit === 'function') {
    try { form.requestSubmit(); } catch {}
  }
  return true;
})()`;
}

export type SearchOutcome = 'navigated' | 'typed' | 'failed';

export function resolveAdapter(name: string | undefined): Adapter {
  if (!name) return ADAPTERS['generic'] as Adapter;
  const found = ADAPTERS[name];
  if (found) return found;
  log.warn(`unknown adapter "${name}"; using generic`);
  return ADAPTERS['generic'] as Adapter;
}

/** Expand a search template. {base} is the source's origin, {q} the query. */
export function buildSearchUrl(template: string, sourceUrl: string, query: string): string {
  let base = sourceUrl.replace(/\/+$/, '');
  try {
    base = new URL(sourceUrl).origin;
  } catch {
    // Leave the trimmed string as-is; validation happens when we navigate.
  }
  return template.replace('{base}', base).replace('{q}', encodeURIComponent(query));
}

export async function performSearch(
  bridge: BrowserBridge,
  source: { id: string; url: string; adapter?: string },
  query: string,
): Promise<SearchOutcome> {
  const adapter = resolveAdapter(source.adapter);

  if (adapter.searchUrl) {
    const url = buildSearchUrl(adapter.searchUrl, source.url, query);
    // navigate: true, otherwise searching the source you are already on would
    // just re-activate the warm tab and drop the query.
    await bridge.openSource(source.id, url, true);
    return 'navigated';
  }

  if (adapter.searchScript) {
    const ok = await bridge.evaluateInFrames<boolean>(adapter.searchScript(query));
    if (ok === true) return 'typed';
  }

  const ok = await bridge.evaluateInFrames<boolean>(genericSearchScript(query));
  return ok === true ? 'typed' : 'failed';
}

/** Whether the remote should offer a search box for this source. */
export function canSearch(source: { adapter?: string }): boolean {
  const adapter = resolveAdapter(source.adapter);
  return Boolean(adapter.searchUrl || adapter.searchScript);
}
