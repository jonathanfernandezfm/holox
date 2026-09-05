/**
 * A skin is a stylesheet holox injects into a source's tab, so a site can be
 * dressed in the shell's own palette without the site being modified.
 *
 * Drop `web/skins/<sourceId>.css` in and that source gets skinned. There is no
 * registry to update and nothing to add to sources.json, which is how adapters
 * work too: the file being there is the configuration.
 *
 * The palette is not copied into the skin. The font import and the `:root`
 * block are lifted out of the shared token sheet at load time, so a colour
 * changed in tokens.css moves the skins with it. The rest of that sheet — page
 * background, grain, vignette, the `[hidden]` override — is deliberately left
 * behind: those are rules for holox's own pages and would fight the site.
 *
 * Skins are cosmetic only. Nothing here reads or reshapes a site's content, so
 * a skin that goes stale after the site redesigns costs you a repaint, never a
 * broken source.
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ROOT } from '../config.js';
import { logger } from '../logger.js';

const log = logger('skin');

const SKIN_DIR = resolve(ROOT, 'web', 'skins');
const TOKENS_FILE = resolve(ROOT, 'web', 'shared', 'tokens.css');

/**
 * Marker set on <html> once a skin is in. Not an element id, because the skin
 * is normally adopted rather than appended and so has no node to look for.
 */
export const SKIN_MARKER = 'holoxSkin';

/** Id of the <style> used only by the fallback path below. */
export const SKIN_ELEMENT_ID = 'holox-skin';

/** Same shape as a source id in config.ts, which also excludes `__home`. */
const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * Pull the reusable part out of the shared token sheet: the font import and the
 * custom properties. `@import` has to lead, because a stylesheet ignores one
 * that appears after any other rule.
 */
export function paletteFrom(tokensCss: string): string {
  const imports = tokensCss.match(/@import\s+url\([^)]*\)\s*;/g) ?? [];
  const root = tokensCss.match(/:root\s*\{[^}]*\}/)?.[0] ?? '';
  return [...imports, root].filter(Boolean).join('\n\n');
}

/**
 * The skin for a source, with the shared palette in front of it, or null when
 * the source has no skin file. A missing skin is the normal case, not an error.
 */
export async function loadSkin(sourceId: string): Promise<string | null> {
  if (!SAFE_ID.test(sourceId)) return null;

  let skin: string;
  try {
    skin = await readFile(resolve(SKIN_DIR, `${sourceId}.css`), 'utf8');
  } catch {
    return null;
  }

  let palette = '';
  try {
    palette = paletteFrom(await readFile(TOKENS_FILE, 'utf8'));
  } catch (err) {
    // Worth saying out loud: without the palette every var() falls back to the
    // site's own colours and the skin looks broken rather than absent.
    log.warn('skin loaded without the shared palette', err);
  }

  return `${palette}\n\n${skin}`;
}

/**
 * Split `@import url(...)` statements off the front of a stylesheet.
 *
 * They have to travel separately because a constructed stylesheet drops
 * `@import` outright, and the skin is installed as one — see below.
 */
export function splitImports(css: string): { fonts: string[]; rules: string } {
  const fonts: string[] = [];
  const rules = css.replace(/@import\s+url\(\s*(['"]?)([^'")]+)\1\s*\)\s*;/g, (_, __, href) => {
    fonts.push(href);
    return '';
  });
  return { fonts, rules: rules.trim() };
}

/**
 * Page script that installs the skin. Run at document-start, before the site's
 * own scripts, so there is no flash of the unskinned site.
 *
 * The rules go in as an *adopted* stylesheet rather than a <style> element,
 * which is the only placement that reliably wins. Jellyfin hangs its theme
 * sheet off a <link> inside a <div> in the body, so it sits later in document
 * order than anything appended to <head> — and two rules of equal specificity
 * are settled by document order. Adopted sheets are ordered after every <style>
 * and <link> in the document, whatever the site does afterwards, so this needs
 * no observer chasing the DOM and no wall of !important.
 *
 * Fonts cannot ride along, because a constructed stylesheet discards @import.
 * They go in as ordinary <link>s, where they compete with nothing.
 */
export function skinInjectionScript(css: string): string {
  const { fonts, rules } = splitImports(css);

  return `(() => {
  const MARKER = ${JSON.stringify(SKIN_MARKER)};
  const FONTS = ${JSON.stringify(fonts)};
  const CSS = ${JSON.stringify(rules)};

  const install = () => {
    const root = document.documentElement;
    if (!root) { setTimeout(install, 0); return; }
    if (root.dataset[MARKER]) return;
    root.dataset[MARKER] = '1';

    const addFonts = () => {
      if (!document.head) return false;
      for (const href of FONTS) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        document.head.appendChild(link);
      }
      return true;
    };
    if (!addFonts()) document.addEventListener('DOMContentLoaded', addFonts, { once: true });

    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      return;
    } catch (err) {
      // Constructed stylesheets have been in Edge since 79, so this is close to
      // unreachable. Falling back to a plain <style> kept as the last child of
      // <html> loses to nothing the site appends to <head> or <body>.
      const style = document.createElement('style');
      style.id = ${JSON.stringify(SKIN_ELEMENT_ID)};
      style.textContent = CSS;
      const keepLast = () => {
        if (root.lastElementChild !== style) root.appendChild(style);
      };
      keepLast();
      new MutationObserver(keepLast).observe(root, { childList: true });
    }
  };

  install();
})()`;
}
